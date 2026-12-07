-- rejections — a sample of rejected, unreachable or inconclusive candidates with the reasons recorded, for
-- tuning verification. Params: ?1 = source ('' for all), ?2 = limit (e.g. '20').
SELECT g.name, g.state, c.source, c.verdict, c.url, c.final_url, c.http_status, c.score,
       substr(c.reasons, 1, 200) reasons
FROM website_candidates c JOIN governments g ON g.id = c.government_id
WHERE c.verdict IN ('rejected', 'unreachable', 'inconclusive') AND (?1 = '' OR c.source = ?1)
ORDER BY c.verified_at DESC LIMIT CAST(?2 AS INTEGER);
