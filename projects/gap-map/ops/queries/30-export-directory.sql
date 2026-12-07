-- export-directory — one page of the public website directory: every government with its
-- website, status and provenance (which candidate source it came from, when it was verified,
-- which Census snapshot the record came from). Read-only. Keyset-paged by government id: start
-- with ?1 = '' and pass the last row's government_id as ?1 for the next page.
-- Params: ?1 = after government id ('' for the first page), ?2 = page size (capped at 1000).
-- The column list must equal EXPORT_COLUMNS in core/src/directory-export.ts (a test checks it).
-- Candidate source_ref and evidence keys are left out on purpose: an `ai` candidate's source_ref
-- is a private session link, and evidence lives in a private bucket.
-- candidate_verdict is exported so a found website whose candidate is not `accepted` (2 rows on
-- 2026-11-25, both `inconclusive`) is visible to readers instead of passing as verified.
SELECT g.id government_id, g.name, g.gov_type, g.state, g.county_name,
       g.fips_state, g.fips_county, g.fips_place, g.population, g.is_active,
       COALESCE(w.status, 'unresolved') website_status,
       CASE WHEN w.status = 'found' THEN w.website_url END website_url,
       CASE WHEN w.status = 'found' THEN w.candidate_id END candidate_id,
       CASE WHEN w.status = 'found' THEN c.source END candidate_source,
       CASE WHEN w.status = 'found' THEN c.verdict END candidate_verdict,
       CASE WHEN w.status = 'found' THEN c.verified_at END verified_at,
       w.checked_at, g.snapshot_id registry_snapshot_id
FROM governments g
LEFT JOIN government_websites w ON w.government_id = g.id
LEFT JOIN website_candidates c ON c.id = w.candidate_id
WHERE g.id > ?1
ORDER BY g.id
LIMIT MIN(MAX(CAST(?2 AS INTEGER), 1), 1000);
