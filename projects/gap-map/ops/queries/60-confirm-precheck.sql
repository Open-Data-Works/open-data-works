-- confirm-precheck — how the confirming pass's queue splits before any model runs: active
-- governments with status none_found, a not_found on record and no research none yet. Counts, by
-- the stored checks of core/src/confirm-precheck.ts (classifyStored). The wording tests (red-flag
-- words in the not_found note) are approximated with LIKE here; the api's confirm-queue route is
-- the authority and runs the exact word rules. Run scripts/confirm-precheck.mjs for the fresh
-- re-check and the files. Params: none.
WITH q AS (
  SELECT g.id,
    (SELECT count(DISTINCT a.publisher) FROM website_absences a
      WHERE a.government_id = g.id AND a.publisher <> 'research' AND a.publisher <> 'directory_pa_oor'
        AND a.publisher NOT LIKE 'withdrawn\_%' ESCAPE '\'
        AND (a.publisher LIKE 'directory\_%' ESCAPE '\' OR a.publisher = 'address_probe')) AS voices,
    (SELECT count(*) FROM website_candidates k WHERE k.government_id = g.id
      AND k.verdict IN ('pending', 'checking', 'inconclusive', 'accepted', 'unreachable')) AS open_leads,
    (SELECT json_extract(r.detail, '$.queries') FROM flow_runs r WHERE r.id = nf.id) AS queries,
    (SELECT json_extract(r.detail, '$.version') FROM flow_runs r WHERE r.id = nf.id) AS version,
    lower(COALESCE(nf.note, '')) AS note
  FROM governments g
  JOIN government_websites w ON w.government_id = g.id AND w.status = 'none_found'
  JOIN flow_runs nf ON nf.id = (SELECT MAX(r.id) FROM flow_runs r WHERE r.flow = 'website_research'
                                AND r.status = 'not_found' AND r.subject_id = g.id)
  WHERE g.is_active = 1
    AND NOT EXISTS (SELECT 1 FROM website_absences a WHERE a.government_id = g.id AND a.publisher = 'research')
)
SELECT count(*) AS queue,
  sum(voices = 0) AS no_independent_voice,
  sum(open_leads > 0) AS open_or_unreachable_candidate,
  sum(COALESCE(queries, 0) < 4 OR COALESCE(version, '') < 'standard-search-v2') AS short_or_old_search,
  sum(note = '' OR note LIKE '%lapsed%' OR note LIKE '% 403%' OR note LIKE '% 406%' OR note LIKE '% 503%'
      OR note LIKE '% wall%' OR note LIKE '%hack%' OR note LIKE '%dissol%' OR note LIKE '%near miss%'
      OR note LIKE '%unloadable%' OR note LIKE '%two-query%' OR note LIKE '%chamber of commerce%') AS red_flag_note,
  sum(voices > 0 AND open_leads = 0 AND COALESCE(queries, 0) >= 4 AND COALESCE(version, '') >= 'standard-search-v2'
      AND NOT (note = '' OR note LIKE '%lapsed%' OR note LIKE '% 403%' OR note LIKE '% 406%' OR note LIKE '% 503%'
      OR note LIKE '% wall%' OR note LIKE '%hack%' OR note LIKE '%dissol%' OR note LIKE '%near miss%'
      OR note LIKE '%unloadable%' OR note LIKE '%two-query%' OR note LIKE '%chamber of commerce%')) AS stored_clearly_none
FROM q
