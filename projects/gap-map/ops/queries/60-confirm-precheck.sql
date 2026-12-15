-- confirm-precheck — how the confirming pass's queue splits before any model runs: active
-- governments with status none_found, a not_found on record and no research none yet. Counts, by
-- the stored checks of core/src/confirm-precheck.ts (classifyStored). The word rules on the
-- not_found note and the version test are approximated with LIKE and a string compare here; the
-- api's confirm-queue route is the authority and runs the exact rules. Run
-- scripts/confirm-precheck.mjs for the fresh re-check and the files. Params: none.
WITH q AS (
  SELECT g.id,
    (SELECT count(DISTINCT a.publisher) FROM website_absences a
      WHERE a.government_id = g.id AND a.publisher <> 'research' AND a.publisher <> 'directory_pa_oor'
        AND a.publisher NOT LIKE 'withdrawn\_%' ESCAPE '\'
        AND (a.publisher LIKE 'directory\_%' ESCAPE '\' OR a.publisher = 'address_probe')) AS voices,
    (SELECT count(*) FROM website_candidates k WHERE k.government_id = g.id
      AND k.verdict IN ('pending', 'checking', 'inconclusive', 'accepted', 'unreachable')) AS open_leads,
    ((SELECT count(*) FROM flow_runs x WHERE x.flow = 'website_absence_withdraw'
        AND x.subject_id = g.id AND x.status = 'withdrawn')
     + (SELECT count(*) FROM website_absences a
        WHERE a.government_id = g.id AND a.publisher LIKE 'withdrawn\_%' ESCAPE '\')) AS withdrawn,
    json_extract(nf.detail, '$.queries') AS queries,
    json_extract(nf.detail, '$.version') AS version,
    lower(' ' || COALESCE(nf.note, '') || ' ') AS note,
    nf.ran_at AS ran_at
  FROM governments g
  JOIN government_websites w ON w.government_id = g.id AND w.status = 'none_found'
  JOIN flow_runs nf ON nf.id = (SELECT MAX(r.id) FROM flow_runs r WHERE r.flow = 'website_research'
                                AND r.status = 'not_found' AND r.subject_id = g.id)
  WHERE g.is_active = 1
    AND NOT EXISTS (SELECT 1 FROM website_absences a WHERE a.government_id = g.id AND a.publisher = 'research')
), r AS (
  SELECT *,
    (trim(note) = '' OR note LIKE '%lapsed%' OR note LIKE '%parked%' OR note LIKE '%expired%'
      OR note LIKE '%for sale%' OR note LIKE '%403%' OR note LIKE '%406%' OR note LIKE '%503%'
      OR note LIKE '% wall %' OR note LIKE '% wall.%' OR note LIKE '% wall,%' OR note LIKE '% walls%'
      OR note LIKE '%walled%' OR note LIKE '%firewall%' OR note LIKE '%blocked%' OR note LIKE '%robots%'
      OR note LIKE '%challenge%' OR note LIKE '%captcha%' OR note LIKE '%hack%' OR note LIKE '%dissol%'
      OR note LIKE '%merged into%' OR note LIKE '%consolidat%' OR note LIKE '%incorporated as%'
      OR note LIKE '%near miss%' OR note LIKE '%near-miss%' OR note LIKE '%unloadable%'
      OR note LIKE '%timed out%' OR note LIKE '%no dns%' OR note LIKE '%two-quer%'
      OR note LIKE '%department site%' OR note LIKE '%chamber of commerce%') AS red_flag
  FROM q
)
SELECT count(*) AS queue,
  sum(voices = 0) AS no_independent_voice,
  sum(open_leads > 0) AS open_or_unreachable_candidate,
  sum(withdrawn > 0) AS withdrawn_or_reopened,
  sum(COALESCE(queries, 0) < 4 OR COALESCE(version, '') < 'standard-search-v2') AS short_or_old_search,
  sum(red_flag) AS red_flag_note,
  sum(voices > 0 AND open_leads = 0 AND withdrawn = 0 AND COALESCE(queries, 0) >= 4
      AND COALESCE(version, '') >= 'standard-search-v2' AND NOT red_flag
      AND ran_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-365 days')) AS stored_clearly_none
FROM r
