-- essentials-permits-requeue — confirmed permits locations the 2026-12-09 permits guards may now reject.
-- Verification used to confirm any page with a heading naming a permit. Now (permitsGuard,
-- essentials-verify.ts) a page about one kind of permit (`single_permit`), permit statistics
-- (`permit_reports`) or a zoning page that never mentions a permit (`permits_no_permit_content`) is
-- rejected. Without the stored pages SQL cannot run that check, so this lists the confirmed own-site
-- and other-site permits locations whose label suggests one (an approximation of NARROW_PERMIT_RE
-- with LIKE; `why`): `narrow` (the label names a permit and one kind of it), `reports` (permit
-- reports or statistics), `zoning` (a zoning or planning label naming no permit, building, code,
-- license or inspection). Vendor portals are left out (the vendor rule confirms them first).
-- Feed the ids to `scripts/essentials-requeue.mjs IDS_FILE --reason permits-guards-2026-12` (narrow
-- and reports first; zoning after a first batch shows how many flip), then run essentials-verify.mjs.
-- Label only: a general label ("Permits") on a narrow page is not listed, nor a "Building and
-- Zoning" label on a zoning-only page; verify catches those when it next judges them.
-- A location verified on or after 2026-12-10 (already under the guards), one already requeued with
-- that reason and one of an inactive government are left out. Only websites lane A still stands
-- behind. Params: none.
WITH c AS (
  SELECT l.id, l.government_id,
         -- Punctuation to spaces, so "Burn/Open Fire Permits" and "Parking, Loading" match words.
         ' ' || lower(replace(replace(replace(replace(replace(replace(replace(replace(replace(
           coalesce(l.label, ''), '-', ' '), '_', ' '), '/', ' '), ',', ' '), '&', ' '), '(', ' '),
           ')', ' '), ':', ' '), '.', ' ')) || ' ' AS w
  FROM essential_locations l
  JOIN government_websites gw ON gw.government_id = l.government_id
    AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
  JOIN governments g ON g.id = l.government_id AND g.is_active = 1
  WHERE l.category = 'permits_licensing' AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
    AND coalesce(l.verified_at, '') < '2026-12-10'
),
k AS (
  SELECT id, government_id, w,
    CASE
      WHEN (w LIKE '%permit%' OR w LIKE '%licen%') AND (
        w LIKE '% burn %' OR w LIKE '% burning %' OR w LIKE '% parking %' OR w LIKE '% vehicle%' OR w LIKE '% manure %'
        OR w LIKE '% heavy load %' OR w LIKE '% oversize%' OR w LIKE '% overweight %'
        OR w LIKE '% dumpster%' OR w LIKE '% roll off %' OR w LIKE '% rolloff%' OR w LIKE '% raffle%' OR w LIKE '% bingo %'
        OR w LIKE '% taxi%' OR w LIKE '% food truck%' OR w LIKE '% block party %'
        OR w LIKE '% golf cart%' OR w LIKE '% alarm%' OR w LIKE '% noise %'
        OR w LIKE '% driveway%' OR w LIKE '% culvert%' OR w LIKE '% street opening %'
        OR w LIKE '% street cut %' OR w LIKE '% curb cut %' OR w LIKE '% road cut %'
        OR w LIKE '% dock %' OR w LIKE '% mooring %' OR w LIKE '% shellfish %'
        OR w LIKE '% hawker%' OR w LIKE '% door to door %' OR w LIKE '% kennel%'
        OR w LIKE '% chicken%' OR w LIKE '% livestock %' OR w LIKE '% blasting %'
        OR w LIKE '% open fire%' OR w LIKE '% recreational fire%' OR w LIKE '% hvac %'
        OR w LIKE '% dog %' OR w LIKE '% firework%' OR w LIKE '% sign permit%' OR w LIKE '% tent %'
        OR w LIKE '% parade %' OR w LIKE '% special event %' OR w LIKE '% liquor %'
        OR w LIKE '% alcohol%' OR w LIKE '% well permit%' OR w LIKE '% septic %'
        OR w LIKE '% fence %' OR w LIKE '% pool %' OR w LIKE '% solicit%' OR w LIKE '% peddler%'
        OR w LIKE '% garage sale %' OR w LIKE '% yard sale %' OR w LIKE '% film%'
        OR w LIKE '% encroachment %' OR w LIKE '% excavation %' OR w LIKE '% water meter %'
        OR w LIKE '% firearm%' OR w LIKE '% concealed %' OR w LIKE '% cemetery %')
        THEN 'narrow'
      WHEN w LIKE '%permit%report%' OR w LIKE '%permit%activity%' OR w LIKE '%permit%statistic%'
        OR w LIKE '%permits issued%' OR w LIKE '% monthly %permit%' OR w LIKE '% annual %permit%'
        THEN 'reports'
      WHEN (w LIKE '%zoning%' OR w LIKE '%planning%') AND w NOT LIKE '%permit%'
        AND w NOT LIKE '%licen%' AND w NOT LIKE '%inspect%' AND w NOT LIKE '%building%'
        AND w NOT LIKE '%code%'
        THEN 'zoning'
    END AS why
  FROM c
)
SELECT k.id AS location_id, k.why
FROM k
WHERE k.why IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = k.government_id
                    AND q.method = 'permits-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = k.id)
ORDER BY CASE k.why WHEN 'narrow' THEN 0 WHEN 'reports' THEN 1 ELSE 2 END, k.id;
