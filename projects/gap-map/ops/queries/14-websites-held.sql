-- websites-held — websites a scheduled check would have withdrawn, held back because the day's cap was
-- spent (WITHDRAWALS_PER_DAY, core/src/website-verify.ts), until a check decides each. Many with one
-- reason is a rule's mistake: fix the rule. Read each page. Wrong site: scripts/reject.mjs.
-- Right site (after the rule is fixed): POST /admin/websites/verify {candidate_ids} takes it off the
-- list; with method container it needs nothing and stays listed until its next 90-day re-check.
-- Reason peer_government_site:<id>: it now forwards to that government's website; held whatever the cap.
-- Params: ?1 limit. Cost: this flow's own rows only (idx_flow_runs_subject) and two lookups each.
WITH held AS (
  SELECT subject_id AS day, failure_reason AS reason, method,
         json_extract(detail, '$.candidate_id') AS candidate_id, MAX(id)
  FROM flow_runs WHERE flow = 'website_withdrawal' AND status = 'held' GROUP BY 4
)
SELECT h.day, h.reason, h.method, g.name, g.state, w.website_url, c.id AS candidate_id,
       g.id AS government_id
FROM held h
CROSS JOIN website_candidates c ON c.id = h.candidate_id -- CROSS: from the ledger, never from c
  AND c.reasons LIKE '%"held:withdrawal_cap"%'
JOIN government_websites w ON w.government_id = c.government_id AND w.candidate_id = c.id
JOIN governments g ON g.id = c.government_id
ORDER BY h.reason, g.state, g.name
LIMIT CAST(?1 AS INTEGER);
