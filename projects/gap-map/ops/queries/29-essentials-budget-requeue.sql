-- essentials-budget-requeue — confirmed budget locations judged before the 2026-12-02 budget guards.
-- Budget guards (budget_office_no_documents, budget_no_documents, gworks, vendor_not_portal) landed
-- 2026-12-02; every budget location confirmed before then may now be rejected. SQL cannot run the
-- guards without the stored pages, so this lists confirmed non-vendor budget locations verified
-- before that date, those whose label does not name a budget first (an office or finance page is
-- the likeliest to flip), then oldest verdict first. The api cron feeds the same list to the verify
-- queue (core/src/essentials-auto-requeue.ts, reason budget-guards-2026-12); by hand, feed the ids
-- to `scripts/essentials-requeue.mjs IDS_FILE --reason budget-guards-2026-12`. A location already
-- requeued with that reason or of an inactive government is left out. Only websites lane A still stands behind. Params: none.
SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category = 'budget_finance' AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
  AND coalesce(l.verified_at, '') < '2026-12-02'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'budget-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY CASE WHEN lower(coalesce(l.label, '')) LIKE '%budget%' THEN 1 ELSE 0 END,
         l.verified_at, l.id
LIMIT 1000;
