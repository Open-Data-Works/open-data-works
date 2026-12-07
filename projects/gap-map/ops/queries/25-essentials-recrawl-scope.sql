-- essentials-recrawl-scope — crawled websites whose crawl scope a fix changed: a SharePoint homepage in its Pages library (#183) or a URL with repeated slashes (#181). Params: none.
-- Feed the government ids to `scripts/essentials-recrawl.mjs IDS_FILE --reason <slug>`, then run
-- `essentials-crawl.mjs --recrawl` and verify. A SharePoint site is one whose website ends in
-- /Pages/<home file> (crawlScope's HOME_FILE_RE). A repeated slash is in the accepted candidate's
-- URL or in the address its verification landed on (website_verify detail.final_url: rogersar.gov
-- redirects to `https://www.rogersar.gov//`); the stored website_url has since been collapsed
-- (#182). Only websites with a crawl of the current candidate are listed (the others are first
-- crawls). A website already requested once for its current candidate (open or done) is left out,
-- so re-running the query after a batch never sends the same sites again (a second request would
-- supersede the re-crawl's own, correctly scoped absences).
WITH sites AS (
  SELECT g.id, w.candidate_id cid, w.website_url, wc.url cand_url,
         lower(substr(w.website_url, instr(w.website_url, '://') + 3)) rest
  FROM governments g
  JOIN government_websites w ON w.government_id = g.id
  JOIN website_candidates wc ON wc.id = w.candidate_id
  WHERE g.is_active = 1 AND w.status = 'found' AND w.website_url IS NOT NULL
    AND EXISTS (SELECT 1 FROM essential_crawls c
                WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id)
),
picked AS (
  SELECT id, cid, website_url,
         CASE
           WHEN rest GLOB '*/pages/default' OR rest GLOB '*/pages/default.*'
             OR rest GLOB '*/pages/home' OR rest GLOB '*/pages/home.*'
             OR rest GLOB '*/pages/index' OR rest GLOB '*/pages/index.*'
             OR rest GLOB '*/pages/main' OR rest GLOB '*/pages/main.*' THEN 'sharepoint_pages'
           WHEN substr(cand_url, instr(cand_url, '://') + 3) LIKE '%//%'
             OR EXISTS (SELECT 1 FROM flow_runs f
                        WHERE f.flow = 'website_verify' AND f.subject_id = sites.id
                          AND json_extract(f.detail, '$.candidate_id') = sites.cid
                          AND substr(json_extract(f.detail, '$.final_url'),
                                     instr(json_extract(f.detail, '$.final_url'), '://') + 3)
                              LIKE '%//%') THEN 'double_slash'
         END AS fix
  FROM sites
)
SELECT p.id AS government_id, p.fix, p.website_url
FROM picked p
WHERE p.fix IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM flow_runs f
                  WHERE f.flow = 'essentials_recrawl' AND f.subject_id = p.id
                    AND f.status = 'requested'
                    AND json_extract(f.detail, '$.website_candidate_id') = p.cid)
ORDER BY p.fix, p.id;
