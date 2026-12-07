-- coverage-by-band — layer-1 resolution by gov_type x population band: where the long tail
-- sits. Params: none.
SELECT CASE WHEN g.population >= 100000 THEN '1: 100k+' WHEN g.population >= 25000 THEN '2: 25k-100k'
            WHEN g.population >= 5000 THEN '3: 5k-25k' WHEN g.population >= 1000 THEN '4: 1k-5k'
            ELSE '5: <1k' END band,
       g.gov_type, COUNT(*) units,
       SUM(CASE WHEN COALESCE(w.status, 'unresolved') = 'found' THEN 1 ELSE 0 END) found,
       SUM(CASE WHEN COALESCE(w.status, 'unresolved') IN ('found', 'confirmed_none') THEN 1 ELSE 0 END) resolved
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id GROUP BY band, g.gov_type ORDER BY band, g.gov_type;
