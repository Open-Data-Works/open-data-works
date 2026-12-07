-- find-unit — look up governments by name fragment, optional state.
-- instr(), not LIKE: D1 refuses LIKE patterns over 50 bytes, which a long name fragment exceeds.
-- Params: ?1 = name fragment (e.g. 'barre'), ?2 = state ('' for all).
SELECT g.id, g.name, g.state, g.gov_type, g.population, COALESCE(w.status, 'unresolved') website_status, w.website_url
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id WHERE instr(lower(g.name), lower(?1)) > 0 AND (?2 = '' OR g.state = ?2)
ORDER BY g.population DESC LIMIT 20;
