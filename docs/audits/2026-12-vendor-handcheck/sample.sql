-- Vendor hand check, 2026-12-03: the three seeded draws (read-only; civic-directory D1).
-- Order key: a seeded hash of the row id, so anyone can re-run the draw. Rows change as loads
-- continue (new rows, superseded items, withdrawn meetings), so a re-run today returns the same
-- rows only where the frame is unchanged; the ids drawn are in checks.csv (row_id).
--   k = ((id*48271 + 20261203) mod 2147483647) * ((id*16807 + 20261204) mod 2147483647) mod 2147483647
-- Take the first N rows per platform in (k, id) order.

-- Meetings: every vendor meeting not withdrawn; 50 per platform.
WITH f AS (
  SELECT m.id, m.platform,
         ((((m.id*48271 + 20261203) % 2147483647) * ((m.id*16807 + 20261204) % 2147483647)) % 2147483647) k
  FROM meetings m LEFT JOIN meeting_details d ON d.meeting_id = m.id
  WHERE d.withdrawn_at IS NULL),
r AS (SELECT id, platform, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) rn FROM f)
SELECT platform, rn, id FROM r WHERE rn <= 50 ORDER BY platform, rn;

-- Agenda items: live rows only; CivicClerk 100, Legistar 50, eScribe 50.
WITH f AS (
  SELECT i.id, i.platform,
         ((((i.id*48271 + 20261203) % 2147483647) * ((i.id*16807 + 20261204) % 2147483647)) % 2147483647) k
  FROM agenda_items i WHERE i.superseded_at IS NULL),
r AS (SELECT id, platform, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) rn FROM f)
SELECT platform, rn, id FROM r
WHERE (platform = 'civicclerk' AND rn <= 100) OR (platform IN ('legistar', 'escribe') AND rn <= 50)
ORDER BY platform, rn;

-- Votes: live votes (LIVE_VOTE_SQL) on live items; CivicClerk 150, Legistar 50.
WITH f AS (
  SELECT v.id, i.platform,
         ((((v.id*48271 + 20261203) % 2147483647) * ((v.id*16807 + 20261204) % 2147483647)) % 2147483647) k
  FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
  WHERE i.superseded_at IS NULL AND (v.attribution IS NULL OR v.attribution != 'misattributed')),
r AS (SELECT id, platform, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) rn FROM f)
SELECT platform, rn, id FROM r
WHERE (platform = 'civicclerk' AND rn <= 150) OR (platform = 'legistar' AND rn <= 50)
ORDER BY platform, rn;
