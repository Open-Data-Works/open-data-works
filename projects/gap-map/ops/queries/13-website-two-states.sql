-- website-two-states — one website address found for governments of two or more states: "which
-- websites belong to a same-named place elsewhere?" On 2026-12-22, 28 of 29 were a mistake for
-- one of the governments (Delmar DE and MD really share theirs). Read each page, then audit the
-- wrong government's candidate_id (scripts/reject.mjs). Params: none.
-- Cost: one pass of the found websites, 75,600 rows read (measured). Run it after a bulk load or monthly.
WITH found AS (
  SELECT w.government_id, w.candidate_id, g.name, g.state,
         rtrim(replace(replace(replace(lower(w.website_url), 'https://', ''), 'http://', ''),
                       'www.', ''), '/') site
  FROM government_websites w JOIN governments g ON g.id = w.government_id
  WHERE w.status = 'found' AND w.website_url IS NOT NULL
)
SELECT site, COUNT(DISTINCT state) states,
       group_concat(name || ', ' || state || ' (government ' || government_id || ', candidate '
                    || COALESCE(candidate_id, '') || ')', '; ') governments
FROM found GROUP BY site HAVING COUNT(DISTINCT state) > 1 ORDER BY site LIMIT 200;
