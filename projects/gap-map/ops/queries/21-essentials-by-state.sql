-- essentials-by-state — layer 2 progress per state: websites found, crawled, and how many categories
-- (of 7) have a confirmed location on average. Params: none.
WITH sites AS (
  SELECT g.id, g.state, w.candidate_id
  FROM governments g JOIN government_websites w ON w.government_id = g.id
  WHERE g.is_active = 1 AND w.status = 'found'
)
SELECT s.state,
       COUNT(*) sites,
       SUM(EXISTS (SELECT 1 FROM essential_crawls c
                   WHERE c.government_id = s.id AND c.website_candidate_id = s.candidate_id)) crawled,
       ROUND(1.0 * SUM((SELECT COUNT(*) FROM government_essentials e
                        WHERE e.government_id = s.id AND e.website_candidate_id = s.candidate_id
                          AND e.status = 'found')) / COUNT(*), 2) avg_categories_found
FROM sites s
GROUP BY s.state
ORDER BY sites DESC;
