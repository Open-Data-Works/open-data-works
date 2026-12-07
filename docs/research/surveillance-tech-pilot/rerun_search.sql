-- Re-run after the 2026 backfill (2026-12-03): search.sql's two queries as one, over the whole
-- live index, tagged q = 1 (ALPR, facial recognition, gunshot, real-time centers, named vendors)
-- or 2 (drones, UAS, DFR and "surveillance" outside public health, not already in 1).
-- t = lower(title), matched as in search.sql. Old hit set = hits first seen at or before
-- 2026-12-03T07:17:37.862Z (the last kept item's first_seen_at); new = the rest (see README).
-- civic-directory, read-only.
WITH b AS (SELECT a.id, a.first_seen_at fs, a.platform p, a.snapshot_id sid, a.government_id gid,
 g.state||'|'||g.name gov, m.meeting_date d, a.title, lower(a.title) t
 FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
 WHERE a.superseded_at IS NULL),
c AS (SELECT b.*, (t GLOB '*flock*' OR t LIKE '%license plate%' OR t GLOB '*[^a-z]lpr*' OR t GLOB '*alpr*'
 OR t LIKE '%shotspotter%' OR t LIKE '%soundthinking%' OR t LIKE '%gunshot%' OR t LIKE '%facial recognition%'
 OR t LIKE '%face recognition%' OR t LIKE '%crime center%' OR t LIKE '%rtcc%' OR t LIKE '%fusus%'
 OR t LIKE '%cell site%' OR t LIKE '%cell-site%' OR t LIKE '%stingray%' OR t LIKE '%vigilant solutions%'
 OR t LIKE '%rekor%' OR t LIKE '%genetec%' OR t LIKE '%clearview%' OR t LIKE '%peregrine%') t1,
 (t LIKE '%drone%' OR t LIKE '%unmanned a%' OR t GLOB '*[^a-z]uas[^a-z]*' OR t GLOB '*[^a-z]dfr[^a-z]*'
 OR t LIKE '%rtcc%' OR t LIKE '%fusus%' OR t LIKE '%skydio%' OR t LIKE '%brinc%' OR t LIKE '%stingray%'
 OR t LIKE '%cell site simulator%' OR t LIKE '%face recognition%'
 OR (t LIKE '%surveillance%' AND NOT (t LIKE '%mosquito%' OR t LIKE '%disease%' OR t LIKE '%west nile%'
  OR t LIKE '%wastewater%' OR t LIKE '%vector%' OR t LIKE '%epidemiolog%' OR t LIKE '%public health surveillance%'))) t2
 FROM b),
h AS (SELECT c.*, CASE WHEN t1 AND t NOT LIKE '%flocking%' THEN 1 WHEN NOT t1 AND t2 THEN 2 END q FROM c)
SELECT id, q, fs, p, sid, gid, gov, d, replace(replace(title,char(10),' '),char(13),' ') title FROM h
WHERE q IS NOT NULL
ORDER BY gov, d, id;
