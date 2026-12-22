-- websites-held — websites a scheduled check would have withdrawn, held back because the day's cap was
-- spent (WITHDRAWALS_PER_DAY, core/src/website-verify.ts) and not looked at since. Many with one
-- reason is a rule's mistake: fix the rule. Read each page. Wrong site: scripts/reject.mjs, or
-- POST /admin/websites/verify {candidate_ids}, which is not capped and withdraws it. Right site:
-- after the rule is fixed, the same call accepts it again and it leaves this list.
-- Params: ?1 limit. Cost: this flow's own rows only (idx_flow_runs_subject) and one lookup each.
SELECT f.subject_id AS day, f.failure_reason AS reason, g.name, g.state, w.website_url,
       c.id AS candidate_id, g.id AS government_id
FROM flow_runs f
JOIN website_candidates c ON c.id = json_extract(f.detail, '$.candidate_id')
JOIN governments g ON g.id = c.government_id
LEFT JOIN government_websites w ON w.government_id = g.id
WHERE f.flow = 'website_withdrawal' AND f.status = 'held'
  AND c.verdict = 'accepted' AND c.verified_at = f.ran_at
ORDER BY reason, g.state, g.name
LIMIT CAST(?1 AS INTEGER);
