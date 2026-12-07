-- Re-run after the 2026 backfill (2026-12-03): search.sql's two queries as one, over the whole
-- live index, tagged q = 1 (named programs and agencies) or 2 (broader terms, not in 1).
-- Old hit set = hits first seen at or before 2026-12-03T08:15:35.678Z (the last kept item's
-- first_seen_at): that reproduces the first pass's 349 (118 + 231) exactly. New = the rest.
-- civic-directory, read-only.
WITH h AS (SELECT a.id, a.first_seen_at fs, a.platform p, a.snapshot_id sid, a.government_id gid,
 g.state||'|'||g.name gov, m.meeting_date d, substr(replace(a.title,char(10),' '),1,400) t,
 CASE WHEN (lower(a.title) LIKE '%287(g)%' OR lower(a.title) LIKE '%287 (g)%' OR lower(a.title) GLOB '*287g*' OR lower(a.title) LIKE '%section 287%'
 OR lower(a.title) LIKE '%customs enforcement%' OR a.title GLOB '*[^A-Za-z]ICE[^A-Za-z]*' OR a.title GLOB 'ICE[^A-Za-z]*'
 OR lower(a.title) LIKE '%detainer%' OR lower(a.title) LIKE '%sanctuary%' OR lower(a.title) LIKE '%welcoming%'
 OR lower(a.title) LIKE '%intergovernmental service agreement%' OR lower(a.title) GLOB '*igsa*' OR lower(a.title) LIKE '%deport%'
 OR lower(a.title) LIKE '%trust act%' OR lower(a.title) LIKE '%enforcement and removal%') THEN 1
 WHEN (lower(a.title) LIKE '%immigra%' OR lower(a.title) LIKE '%truth act%' OR lower(a.title) LIKE '%federal detain%'
 OR (lower(a.title) LIKE '%homeland security%' AND (lower(a.title) LIKE '%detention%' OR lower(a.title) LIKE '%jail%' OR lower(a.title) LIKE '%inmate%' OR lower(a.title) LIKE '%prisoner%' OR lower(a.title) LIKE '%bed%' OR lower(a.title) LIKE '%sheriff%'))
 OR (lower(a.title) LIKE '%detention%' AND (lower(a.title) LIKE '%federal%' OR lower(a.title) LIKE '%migrant%' OR lower(a.title) LIKE '%processing center%' OR lower(a.title) LIKE '%corecivic%' OR lower(a.title) LIKE '%geo group%' OR lower(a.title) LIKE '%warehouse%'))
 OR lower(a.title) LIKE '%corecivic%' OR lower(a.title) LIKE '%geo group%' OR lower(a.title) LIKE '%migrant%' OR lower(a.title) LIKE '%non-citizen%' OR lower(a.title) LIKE '%noncitizen%') THEN 2 END q
FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
WHERE a.superseded_at IS NULL)
SELECT id, q, p, sid, gid, gov, d, t FROM h
WHERE q IS NOT NULL AND fs > '2026-12-03T08:15:35.678Z'
ORDER BY gov, d, id;
