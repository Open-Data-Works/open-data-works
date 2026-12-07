-- Re-run after the 2026 backfill (2026-12-03): search.sql's five queries, unchanged, as one query
-- over the whole live index. q lists the queries an item matches (1 ADU / middle housing,
-- 2 short-term rentals, 3 inclusionary + camping, 4 lot size / parking, 5 rezoning candidates).
-- t = lower(title). Old hit set = hits first seen at or before the first pass's read (see README);
-- new = the rest. civic-directory, read-only.
WITH b AS (SELECT a.id, a.first_seen_at fs, a.platform p, a.snapshot_id sid, a.vendor_item_id vi,
 a.government_id gid, m.meeting_date d, lower(a.title) t
 FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id WHERE a.superseded_at IS NULL),
h AS (SELECT b.*,
 CASE WHEN t LIKE '%accessory dwelling%' OR t GLOB '*[^a-z]adu[^a-z]*' OR t GLOB '*[^a-z]adus[^a-z]*'
  OR t GLOB '*[^a-z]adu' OR t GLOB '*[^a-z]adus' OR t LIKE '%missing middle%'
  OR t LIKE '%middle housing%' OR t LIKE '%upzon%' THEN '1' ELSE '' END ||
 CASE WHEN t LIKE '%short-term rental%' OR t LIKE '%short term rental%' OR t LIKE '%vacation rental%'
  THEN '2' ELSE '' END ||
 CASE WHEN t LIKE '%inclusionary%' OR t LIKE '%camping%' OR t LIKE '%encampment%' THEN '3' ELSE '' END ||
 CASE WHEN (t LIKE '%minimum lot%' OR t LIKE '%lot size%' OR t LIKE '%parking minimum%'
   OR t LIKE '%parking requirement%' OR t LIKE '%off-street parking%')
  AND t NOT LIKE '%variance%' AND t NOT LIKE '%special exception%'
  AND t NOT LIKE '%accessory dwelling%' AND t NOT LIKE '%short-term rental%' THEN '4' ELSE '' END ||
 CASE WHEN (t LIKE '%rezon%' OR t LIKE '%zoning map amendment%' OR t LIKE '%change of zoning%'
   OR t LIKE '%zone change%')
  AND (t LIKE '%residential%' OR t LIKE '%housing%' OR t LIKE '%dwelling%'
   OR t LIKE '%multi-family%' OR t LIKE '%multifamily%' OR t LIKE '%apartment%'
   OR t LIKE '%townho%' OR t LIKE '% units%') THEN '5' ELSE '' END q
 FROM b)
SELECT id, q, fs, p, sid, vi, gid, d FROM h WHERE q <> '' ORDER BY gid, d, id;
