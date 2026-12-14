-- essentials-research — what research can settle, per category: pairs whose crawl found nothing and nobody has researched yet (count, population), research absences on record, proven absences. Params: none.
-- "queued" matches GET /admin/essentials/research-queue (core/src/essentials-research.ts): the
-- current website's crawl recorded an absence, no research "none" yet, no proposed page still
-- open (pending or unreadable); a pair the standard check left not_found stays queued. A research
-- "none" on a queued pair makes it confirmed_none.
WITH sites AS (
  SELECT g.id, COALESCE(g.population, 0) pop, w.candidate_id cid
  FROM governments g JOIN government_websites w ON w.government_id = g.id
  WHERE g.is_active = 1 AND w.status = 'found' AND w.candidate_id IS NOT NULL
),
pairs AS (
  SELECT e.category, s.pop,
         e.status IN ('none_found', 'not_found')
         AND EXISTS (SELECT 1 FROM essential_absences a
                     WHERE a.government_id = s.id AND a.website_candidate_id = s.cid
                       AND a.category = e.category AND a.publisher = 'crawl')
         AND NOT EXISTS (SELECT 1 FROM essential_absences a
                         WHERE a.government_id = s.id AND a.website_candidate_id = s.cid
                           AND a.category = e.category AND a.publisher = 'research')
         AND NOT EXISTS (SELECT 1 FROM essential_locations l
                         WHERE l.government_id = s.id AND l.website_candidate_id = s.cid
                           AND l.category = e.category
                           AND l.verdict IN ('pending', 'unreadable')) queued,
         EXISTS (SELECT 1 FROM essential_absences a
                 WHERE a.government_id = s.id AND a.website_candidate_id = s.cid
                   AND a.category = e.category AND a.publisher = 'research') researched,
         e.status = 'confirmed_none' proven
  FROM sites s JOIN government_essentials e
    ON e.government_id = s.id AND e.website_candidate_id = s.cid
)
SELECT category, SUM(queued) queued, SUM(CASE WHEN queued THEN pop ELSE 0 END) queued_pop,
       SUM(researched) research_none, SUM(proven) confirmed_none,
       SUM(CASE WHEN proven THEN pop ELSE 0 END) confirmed_none_pop
FROM pairs GROUP BY category ORDER BY queued DESC;
