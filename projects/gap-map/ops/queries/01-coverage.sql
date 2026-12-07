-- coverage — the national scoreboard for Goal 1, layer 1 (websites). Counts and
-- population-weighted percentages per website_status. Params: none.
SELECT COALESCE(w.status, 'unresolved') website_status, COUNT(*) units, SUM(COALESCE(g.population, 0)) pop,
       ROUND(100.0 * COUNT(*) / (SELECT COUNT(*) FROM governments), 1) pct,
       ROUND(100.0 * SUM(COALESCE(g.population, 0)) / (SELECT SUM(COALESCE(population, 0)) FROM governments), 1) pop_pct
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id GROUP BY 1
UNION ALL
SELECT 'resolved (found + confirmed_none)', COUNT(*), SUM(COALESCE(g.population, 0)),
       ROUND(100.0 * COUNT(*) / (SELECT COUNT(*) FROM governments), 1),
       ROUND(100.0 * SUM(COALESCE(g.population, 0)) / (SELECT SUM(COALESCE(population, 0)) FROM governments), 1)
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id WHERE COALESCE(w.status, 'unresolved') IN ('found', 'confirmed_none');
