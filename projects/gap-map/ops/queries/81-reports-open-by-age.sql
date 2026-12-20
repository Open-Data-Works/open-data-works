-- reports-open-by-age — open reports (new, triaged, fixing) by status and age band: "what is waiting, and for how long?"
-- No params. Age is days since filing.
SELECT r.status,
       CASE
         WHEN julianday('now') - julianday(r.created_at) < 2 THEN '0-1 days'
         WHEN julianday('now') - julianday(r.created_at) < 8 THEN '2-7 days'
         WHEN julianday('now') - julianday(r.created_at) < 31 THEN '8-30 days'
         ELSE '31+ days'
       END age_band,
       COUNT(*) reports,
       MIN(substr(r.created_at, 1, 10)) oldest
FROM reports r
WHERE r.status IN ('new', 'triaged', 'fixing')
GROUP BY r.status, age_band
ORDER BY CASE r.status WHEN 'new' THEN 0 WHEN 'triaged' THEN 1 ELSE 2 END, MIN(r.created_at) DESC;
