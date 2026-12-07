-- candidates — verdict mix per candidate source. Shows which source is worth running and
-- which produces junk. Params: none.
SELECT source, verdict, COUNT(*) candidates, COUNT(DISTINCT government_id) governments,
       ROUND(AVG(score), 2) avg_score
FROM website_candidates GROUP BY source, verdict ORDER BY source, candidates DESC;
