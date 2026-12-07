-- coverage-by-state — layer-1 resolution per state, weakest (by population) first. Params: none.
SELECT g.state, COUNT(*) units,
       SUM(CASE WHEN COALESCE(w.status, 'unresolved') = 'found' THEN 1 ELSE 0 END) found,
       SUM(CASE WHEN COALESCE(w.status, 'unresolved') IN ('found', 'confirmed_none') THEN 1 ELSE 0 END) resolved,
       ROUND(100.0 * SUM(CASE WHEN COALESCE(w.status, 'unresolved') IN ('found', 'confirmed_none') THEN COALESCE(g.population, 0) ELSE 0 END)
             / NULLIF(SUM(COALESCE(g.population, 0)), 0), 1) resolved_pop_pct
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id GROUP BY g.state ORDER BY resolved_pop_pct ASC;
