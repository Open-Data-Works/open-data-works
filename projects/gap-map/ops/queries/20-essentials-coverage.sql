-- essentials-coverage — the scoreboard for Goal 1, layer 2 (civic essentials): per category, how many
-- governments with a found website have a confirmed location, by count and by population.
-- The category list must equal ESSENTIAL_CATEGORIES (a test checks it). Params: none.
WITH cats(category) AS (
  VALUES ('meetings'), ('budget_finance'), ('ordinances_code'), ('elections'),
         ('permits_licensing'), ('public_records'), ('notices_news')
),
sites AS (
  SELECT g.id, COALESCE(g.population, 0) pop, w.candidate_id
  FROM governments g JOIN government_websites w ON w.government_id = g.id
  WHERE g.is_active = 1 AND w.status = 'found'
),
cur AS (
  -- A row keyed to a candidate the government no longer has is stale: it counts as unresolved.
  SELECT c.category, s.pop, COALESCE(e.status, 'unresolved') status
  FROM cats c CROSS JOIN sites s
  LEFT JOIN government_essentials e
    ON e.government_id = s.id AND e.category = c.category AND e.website_candidate_id = s.candidate_id
)
SELECT category,
       COUNT(*) sites,
       SUM(status = 'found') found,
       ROUND(100.0 * SUM(status = 'found') / COUNT(*), 1) found_pct,
       ROUND(100.0 * SUM(CASE WHEN status = 'found' THEN pop ELSE 0 END) / SUM(pop), 1) found_pop_pct,
       SUM(status = 'confirmed_none') confirmed_none,
       SUM(status = 'not_found') not_found,
       SUM(status = 'none_found') none_found,
       SUM(status = 'unresolved') unresolved
FROM cur
GROUP BY category
ORDER BY found DESC;
