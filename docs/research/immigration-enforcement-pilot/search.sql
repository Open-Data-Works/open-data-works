-- The two read-only D1 queries behind the raw hits (civic-directory, 2026-12-03).
-- 1) Named programs and agencies (118 rows).
SELECT a.id, g.state||'|'||g.name gov, m.meeting_date d, a.platform p, a.outcome o,
 substr(replace(a.title,char(10),' '),1,170) t
FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
WHERE a.superseded_at IS NULL AND (lower(a.title) LIKE '%287(g)%' OR lower(a.title) LIKE '%287 (g)%' OR lower(a.title) GLOB '*287g*' OR lower(a.title) LIKE '%section 287%'
 OR lower(a.title) LIKE '%customs enforcement%' OR a.title GLOB '*[^A-Za-z]ICE[^A-Za-z]*' OR a.title GLOB 'ICE[^A-Za-z]*'
 OR lower(a.title) LIKE '%detainer%' OR lower(a.title) LIKE '%sanctuary%' OR lower(a.title) LIKE '%welcoming%'
 OR lower(a.title) LIKE '%intergovernmental service agreement%' OR lower(a.title) GLOB '*igsa*' OR lower(a.title) LIKE '%deport%'
 OR lower(a.title) LIKE '%trust act%' OR lower(a.title) LIKE '%enforcement and removal%')
ORDER BY gov, d;
-- 2) Broader terms, not already in 1) (231 rows). Same SELECT; WHERE adds NOT (<1's terms>) AND
--    (lower(a.title) LIKE '%immigra%' OR '%truth act%' OR '%federal detain%'
--     OR ('%homeland security%' AND ('%detention%' OR '%jail%' OR '%inmate%' OR '%prisoner%' OR '%bed%' OR '%sheriff%'))
--     OR ('%detention%' AND ('%federal%' OR '%migrant%' OR '%processing center%' OR '%corecivic%' OR '%geo group%' OR '%warehouse%'))
--     OR '%corecivic%' OR '%geo group%' OR '%migrant%' OR '%non-citizen%' OR '%noncitizen%').
