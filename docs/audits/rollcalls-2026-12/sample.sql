-- Roll-call audit, 2026-12-06: the seeded draw (read-only; civic-directory D1). Seed 20261206.
-- Frame: the 2026 Legistar roll-call import = votes whose snapshot is source 'agenda_votes_legistar'
-- fetched on or after 2026-12-03T15:30Z (494,351 votes; 371,735 direct, 122,616 inherited).
-- Order key (same family as the 2026-12-05 audit): k = ((id*48271 + S) % 2147483647) *
--   ((id*16807 + S+1) % 2147483647) % 2147483647, S = 20261206.
-- Step 1: per government and attribution, that government's first vote in (k, id) order.
-- Step 2: per attribution, order those by k and keep the first 60 governments.
-- One vote per government, so the sample spans governments and weights each government equally.
-- Run once per :attr ('direct' | 'inherited').
WITH f AS (
  SELECT v.id vote_id, v.agenda_item_id, v.motion_seq, v.person_name, v.vote, v.vote_raw,
         v.attribution, v.source_vendor_item_id, i.government_id, i.vendor_item_id, ms.tenant,
         ((((v.id*48271 + 20261206) % 2147483647) * ((v.id*16807 + 20261207) % 2147483647)) % 2147483647) k
  FROM agenda_item_votes v
  JOIN source_snapshots s ON s.id = v.snapshot_id
  JOIN agenda_items i ON i.id = v.agenda_item_id
  JOIN meetings m ON m.id = i.meeting_id
  JOIN meeting_sources ms ON ms.id = m.meeting_source_id
  WHERE s.source = 'agenda_votes_legistar' AND s.fetched_at >= '2026-12-03T15:30:00Z'
    AND v.attribution = :attr),
g AS (SELECT f.*, ROW_NUMBER() OVER (PARTITION BY government_id ORDER BY k, vote_id) grn FROM f),
h AS (SELECT g.*, ROW_NUMBER() OVER (ORDER BY k, vote_id) rn FROM g WHERE grn = 1)
SELECT * FROM h WHERE rn <= 60 ORDER BY rn;
