-- essentials-strict-requeue — confirmed locations the 2026-12-15 strict guards may now reject.
-- Verification used to confirm any page that named elections, meetings, ordinances or public
-- records. Now (categoryGuard, essentials-verify.ts) a state's election portal on another site
-- (`elections_state_portal`), one election or post (`elections_single_item`), one meeting
-- (`meetings_single_item`), one board (`meetings_one_board`), a meetings hub with no documents
-- (`meetings_no_documents`), a page confirmed by mentions alone (`body_match_only`), a narrow
-- office's records (`records_narrow`) or a placeholder (`placeholder_page`) is rejected. SQL
-- cannot run those checks without the stored pages, so this lists confirmed non-vendor locations
-- of those four categories, other sites first (where a state host lives), then oldest verdict
-- first, at most 1,000 a call. Feed the ids to `scripts/essentials-requeue.mjs IDS_FILE --reason
-- strict-guards-2026-12` and let the cron verify (or run essentials-verify.mjs); requeued
-- locations leave the list, so repeat until it is empty (keep the pending queue small).
-- A location already requeued with that reason is left out. Only websites lane A still stands
-- behind, active governments, verdicts given before the guards shipped (2026-12-16). Since
-- 2026-12-20 the api cron drains this list by itself (essentials-auto-requeue.ts, cohort
-- `strict`): the 2026-12-20 re-check found every published location of these four categories
-- still carried a pre-guard verdict. Params: none.
SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category IN ('elections', 'meetings', 'ordinances_code', 'public_records')
  AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
  AND coalesce(l.verified_at, '') < '2026-12-16'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'strict-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY CASE l.host_kind WHEN 'other_site' THEN 0 ELSE 1 END, l.verified_at, l.id
LIMIT 1000;
