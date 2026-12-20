-- reports-response-times — median days to first response (triage) and to resolution, reports filed in the last N days.
-- Params: ?1 = days back (e.g. '90'). The same window and medians as the public /reports page (core reports.ts).
WITH win AS (
  SELECT julianday(triaged_at) - julianday(created_at) to_triage,
         julianday(resolved_at) - julianday(created_at) to_resolve
  FROM reports
  WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || CAST(?1 AS INTEGER) || ' days')
),
t AS (SELECT to_triage v, ROW_NUMBER() OVER (ORDER BY to_triage) rn, COUNT(*) OVER () n
      FROM win WHERE to_triage IS NOT NULL),
r AS (SELECT to_resolve v, ROW_NUMBER() OVER (ORDER BY to_resolve) rn, COUNT(*) OVER () n
      FROM win WHERE to_resolve IS NOT NULL)
SELECT (SELECT COUNT(*) FROM win) filed,
       (SELECT COUNT(*) FROM win WHERE to_triage IS NULL) waiting,
       (SELECT ROUND(AVG(v), 1) FROM t WHERE rn IN ((n + 1) / 2, (n + 2) / 2)) median_days_to_first_response,
       (SELECT ROUND(AVG(v), 1) FROM r WHERE rn IN ((n + 1) / 2, (n + 2) / 2)) median_days_to_resolution;
