-- worklist — the largest governments without a resolved website, with how many candidates
-- each has and their verdicts. The queue for scripts first and AI second.
-- Params: ?1 = limit (e.g. '25'), ?2 = state ('' for all).
SELECT g.id, g.name, g.state, g.gov_type, g.population, g.census_website,
       (SELECT COUNT(*) FROM website_candidates c WHERE c.government_id = g.id) candidates,
       (SELECT GROUP_CONCAT(c.source || ':' || c.verdict, ' ') FROM website_candidates c
         WHERE c.government_id = g.id) tried
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id
WHERE COALESCE(w.status, 'unresolved') IN ('unresolved', 'none_found') AND (?2 = '' OR g.state = ?2)
ORDER BY g.population DESC LIMIT CAST(?1 AS INTEGER);
