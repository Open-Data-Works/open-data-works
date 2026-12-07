-- The two read-only D1 queries behind the raw hits (civic-directory, 2026-12-03).
-- 1) ALPR, facial recognition, gunshot detection, real-time centers, named vendors (295 rows).
SELECT a.id, g.state||'|'||g.name gov, m.meeting_date d, a.platform p, substr(m.body,1,30) b, a.outcome o,
       substr(replace(a.title,char(10),' '),1,190) t
FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
WHERE a.superseded_at IS NULL AND (lower(a.title) GLOB '*flock*' OR lower(a.title) LIKE '%license plate%'
  OR lower(a.title) GLOB '*[^a-z]lpr*' OR lower(a.title) GLOB '*alpr*' OR lower(a.title) LIKE '%shotspotter%'
  OR lower(a.title) LIKE '%soundthinking%' OR lower(a.title) LIKE '%gunshot%' OR lower(a.title) LIKE '%facial recognition%'
  OR lower(a.title) LIKE '%face recognition%' OR lower(a.title) LIKE '%crime center%' OR lower(a.title) LIKE '%rtcc%'
  OR lower(a.title) LIKE '%fusus%' OR lower(a.title) LIKE '%cell site%' OR lower(a.title) LIKE '%cell-site%'
  OR lower(a.title) LIKE '%stingray%' OR lower(a.title) LIKE '%vigilant solutions%' OR lower(a.title) LIKE '%rekor%'
  OR lower(a.title) LIKE '%genetec%' OR lower(a.title) LIKE '%clearview%' OR lower(a.title) LIKE '%peregrine%')
  AND lower(a.title) NOT LIKE '%flocking%'
ORDER BY gov, d;
-- 2) Drones, unmanned aircraft, DFR, and "surveillance" outside public health, not already in 1) (213 rows).
--    Same SELECT; WHERE adds NOT (<1's terms>) AND (lower(a.title) LIKE '%drone%' OR '%unmanned a%'
--    OR GLOB '*[^a-z]uas[^a-z]*' OR GLOB '*[^a-z]dfr[^a-z]*' OR '%rtcc%' OR '%fusus%' OR '%skydio%' OR '%brinc%'
--    OR '%stingray%' OR '%cell site simulator%' OR '%face recognition%' OR ('%surveillance%' AND NOT
--    mosquito/disease/west nile/wastewater/vector/epidemiolog/public health surveillance)).
