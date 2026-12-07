-- Agenda-items audit, 2026-12-05: the seeded draws (read-only; civic-directory D1).
-- Sample name agenda-items-2026-12-seed20261205.
-- Order key: a seeded hash of the row id, so anyone can re-run the draw:
--   k = ((id*48271 + 20261205) mod 2147483647) * ((id*16807 + 20261206) mod 2147483647) mod 2147483647
-- Take the first N rows per platform in (k, id) order among rows that pass the frame.
-- Rows change as loads continue, so a later re-run returns the same rows only where the frame is
-- unchanged; the ids drawn are in checks.csv (row_id).

-- Step 1. Candidates: the first 400 live items per platform in seeded order.
-- Step 2. Keep the publishable ones (agendaItemPublishableSql in core/src/agenda-crosscheck.ts,
-- written out below for alias i) and take the first 100 per platform.
-- Legistar and eScribe items are publishable when live; CivicClerk items also need their
-- meeting's latest cross-check verdict to be `match` for the tree as it is now and the agenda the
-- meeting links to now. 400 candidates gave at least 100 publishable rows on every platform
-- (Legistar and eScribe: all 400; CivicClerk: at least 100, count not recorded).
WITH f AS (
  SELECT i.id, i.platform, i.meeting_id,
         ((((i.id*48271 + 20261205) % 2147483647) * ((i.id*16807 + 20261206) % 2147483647)) % 2147483647) k
  FROM agenda_items i
  WHERE i.superseded_at IS NULL AND i.platform IN ('legistar', 'civicclerk', 'escribe')),
c AS (SELECT * FROM (SELECT f.*, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) crn FROM f)
      WHERE crn <= 400),
p AS (
  SELECT c.* FROM c JOIN agenda_items i ON i.id = c.id
  WHERE i.superseded_at IS NULL AND (i.platform <> 'civicclerk' OR EXISTS (
    SELECT 1 FROM flow_runs fr JOIN meetings gm ON gm.id = i.meeting_id
    WHERE fr.id = (SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = 'agenda_crosscheck'
                     AND f2.subject_id = 'meeting:' || CAST(i.meeting_id AS INTEGER)
                     AND f2.status IN ('match', 'mismatch', 'template', 'unreadable'))
      AND fr.status = 'match'
      AND json_extract(fr.detail, '$.treeKey') =
        ((SELECT COUNT(*) FROM agenda_items x
           WHERE x.meeting_id = i.meeting_id AND x.superseded_at IS NULL) || ':' ||
         COALESCE((SELECT MAX(r.id) FROM flow_runs r WHERE r.flow = 'agenda_items_load'
                     AND r.subject_id = 'meeting:' || CAST(i.meeting_id AS INTEGER)
                     AND r.status = 'loaded' AND r.method = 'items'), 0) || ':' ||
         COALESCE((SELECT MAX(u.updated_at) FROM agenda_items u
                    WHERE u.meeting_id = i.meeting_id AND u.superseded_at IS NULL), ''))
      AND json_extract(fr.detail, '$.url') = gm.agenda_url))),
r AS (SELECT id, platform, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) rn FROM p)
SELECT platform, rn, id FROM r WHERE rn <= 100 ORDER BY platform, rn;

-- Votes: 50 live votes (LIVE_VOTE_SQL) on publishable items, 25 per platform that records votes
-- (Legistar roll calls, CivicClerk minutes motions; eScribe records none). Same order key over the
-- vote id; the first 400 per platform are candidates, filtered with the same publishable test on
-- the vote's item. Of the 400 CivicClerk candidates, 190 were on publishable items; all 400
-- Legistar candidates were.
WITH f AS (
  SELECT v.id, i.platform, v.agenda_item_id,
         ((((v.id*48271 + 20261205) % 2147483647) * ((v.id*16807 + 20261206) % 2147483647)) % 2147483647) k
  FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
  WHERE i.superseded_at IS NULL AND (v.attribution IS NULL OR v.attribution != 'misattributed')
    AND i.platform IN ('legistar', 'civicclerk')),
c AS (SELECT * FROM (SELECT f.*, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) crn FROM f)
      WHERE crn <= 400),
p AS (SELECT c.* FROM c JOIN agenda_items i ON i.id = c.agenda_item_id
  WHERE i.superseded_at IS NULL AND (i.platform <> 'civicclerk' OR EXISTS (
    SELECT 1 FROM flow_runs fr JOIN meetings gm ON gm.id = i.meeting_id
    WHERE fr.id = (SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = 'agenda_crosscheck'
                     AND f2.subject_id = 'meeting:' || CAST(i.meeting_id AS INTEGER)
                     AND f2.status IN ('match', 'mismatch', 'template', 'unreadable'))
      AND fr.status = 'match'
      AND json_extract(fr.detail, '$.treeKey') =
        ((SELECT COUNT(*) FROM agenda_items x
           WHERE x.meeting_id = i.meeting_id AND x.superseded_at IS NULL) || ':' ||
         COALESCE((SELECT MAX(r.id) FROM flow_runs r WHERE r.flow = 'agenda_items_load'
                     AND r.subject_id = 'meeting:' || CAST(i.meeting_id AS INTEGER)
                     AND r.status = 'loaded' AND r.method = 'items'), 0) || ':' ||
         COALESCE((SELECT MAX(u.updated_at) FROM agenda_items u
                    WHERE u.meeting_id = i.meeting_id AND u.superseded_at IS NULL), ''))
      AND json_extract(fr.detail, '$.url') = gm.agenda_url))),
r AS (SELECT p.*, ROW_NUMBER() OVER (PARTITION BY platform ORDER BY k, id) rn FROM p)
SELECT platform, rn, id, agenda_item_id FROM r WHERE rn <= 25 ORDER BY platform, rn;
