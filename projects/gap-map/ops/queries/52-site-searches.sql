-- site-searches — what visitors searched for, most common first, with how often nothing was found.
-- Params: ?1 = days back (e.g. '7'), ?2 = limit (e.g. '30'), ?3 = '1' for only zero-result searches, '0' for all.
SELECT lower(text) search, COUNT(*) times, SUM(n = 0) zero_result, MAX(n) most_results,
       COUNT(DISTINCT tab) tabs
FROM site_events
WHERE type = 'search'
  AND day >= date('now', '-' || CAST(?1 AS INTEGER) || ' days')
  AND (?3 <> '1' OR n = 0)
GROUP BY 1 ORDER BY times DESC, search LIMIT CAST(?2 AS INTEGER);
