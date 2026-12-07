-- essentials-documents — documents stuck unreadable (not_html) that the document_label rule may now confirm.
-- Public-records, ordinance, budget and permit locations on the government's own site, found by a
-- link label, whose last verification fetched a PDF or other non-HTML file. Feed the ids to
-- `scripts/essentials-requeue.mjs IDS_FILE --reason document-label`, then run essentials-verify.mjs:
-- checkPage confirms the ones whose label names a request form/policy, a whole code, the budget or
-- audit itself, or a building/zoning/business license application (DOCUMENT_LABELS), and the rest
-- end unreadable again. Each location is listed once: one already requeued with reason
-- `document-label` is left out. Only websites lane A still stands behind. Params: none.
SELECT l.id AS location_id, l.category, l.label
FROM essential_locations l
JOIN government_websites w ON w.government_id = l.government_id
  AND w.status = 'found' AND w.candidate_id = l.website_candidate_id
WHERE l.verdict = 'unreadable' AND l.host_kind = 'own_site'
  AND l.method IN ('strong_label', 'weak_label')
  AND l.category IN ('public_records', 'ordinances_code', 'budget_finance', 'permits_licensing')
  AND EXISTS (SELECT 1 FROM flow_runs f
              WHERE f.flow = 'essentials_verify' AND f.subject_id = l.government_id
                AND json_extract(f.detail, '$.location_id') = l.id
                AND json_extract(f.detail, '$.reason') = 'not_html')
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'document-label'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY l.id;
