-- site-events-daily — visits and events per day, raw days and rolled-up days together.
-- Params: ?1 = days back (e.g. '30'). `visits` = distinct tabs that opened a page; the other
-- columns count events (zero_results = searches with no result; whole_files = the exports that
-- were a whole file from the Data page; downloads that do not start on our pages are not counted).
SELECT day,
       SUM(CASE WHEN type = 'visit' THEN count ELSE 0 END) visits,
       SUM(CASE WHEN type = 'view' THEN count ELSE 0 END) page_views,
       SUM(CASE WHEN type = 'search' THEN count ELSE 0 END) searches,
       SUM(CASE WHEN type = 'search' AND name = 'zero_result' THEN count ELSE 0 END) zero_results,
       SUM(CASE WHEN type = 'export' THEN count ELSE 0 END) exports,
       SUM(CASE WHEN type = 'export' AND name = 'whole_file' THEN count ELSE 0 END) whole_files,
       SUM(CASE WHEN type = 'outbound' THEN count ELSE 0 END) outbound,
       SUM(CASE WHEN type = 'report' THEN count ELSE 0 END) reports,
       SUM(CASE WHEN type = 'error' THEN count ELSE 0 END) errors,
       SUM(CASE WHEN type = 'frustration' THEN count ELSE 0 END) frustration
FROM (
  SELECT day, 'visit' type, '' name, COUNT(DISTINCT tab) count FROM site_events WHERE type = 'view' GROUP BY day
  UNION ALL
  SELECT day, type, CASE WHEN type = 'search' AND n = 0 THEN 'zero_result' ELSE COALESCE(name, '') END, COUNT(*)
  FROM site_events GROUP BY day, type, 3
  UNION ALL
  SELECT day, type, name, SUM(count) FROM site_event_daily GROUP BY day, type, name
)
WHERE day >= date('now', '-' || CAST(?1 AS INTEGER) || ' days')
GROUP BY day ORDER BY day DESC;
