-- essentials-pipeline — where layer 2's work stands: sites awaiting a first crawl, crawls by site access,
-- locations by verdict, and why verification ruled as it did. Params: none.
SELECT 'awaiting crawl' section, 'found websites not yet crawled' item, COUNT(*) n
FROM governments g JOIN government_websites w ON w.government_id = g.id
WHERE g.is_active = 1 AND w.status = 'found' AND w.candidate_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM essential_crawls c
                  WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id)
UNION ALL
SELECT 'crawls', site_access, COUNT(*) FROM essential_crawls GROUP BY site_access
UNION ALL
SELECT 'locations', verdict, COUNT(*) FROM essential_locations GROUP BY verdict
UNION ALL
SELECT 'verify reasons', status || ': ' || COALESCE(json_extract(detail, '$.reason'), '?'), COUNT(*)
FROM flow_runs WHERE flow = 'essentials_verify' GROUP BY 1, 2
ORDER BY 1, 3 DESC;
