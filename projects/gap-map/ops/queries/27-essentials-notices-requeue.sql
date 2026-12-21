-- essentials-notices-requeue — confirmed notices locations the 2026-12-14 notices guards may now reject.
-- Verification used to confirm any page naming notices or news. Now (noticesGuard,
-- essentials-verify.ts) a state agency's page on another site (`notices_state_agency`), an empty
-- "no posts" template (`notices_no_posts`) or a bids/forms page (`notices_off_topic`) is rejected.
-- SQL cannot run those checks without the stored pages, so this lists confirmed non-vendor notices
-- locations, other-site first (where a state host lives), then oldest verdict first, at most 1,000
-- a call. Feed the ids to `scripts/essentials-requeue.mjs IDS_FILE --reason notices-guards-2026-12`
-- and run essentials-verify.mjs; requeued locations leave the list, so repeat until it is empty.
-- A location verified on or after 2026-12-15 (already under the guards), one already requeued with
-- that reason and one of an inactive government are left out. Only websites lane A still stands
-- behind. Params: none.
SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category = 'notices_news' AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
  AND coalesce(l.verified_at, '') < '2026-12-15'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'notices-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY CASE l.host_kind WHEN 'other_site' THEN 0 ELSE 1 END, l.verified_at, l.id
LIMIT 1000;
