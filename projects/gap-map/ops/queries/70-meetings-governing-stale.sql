-- meetings-governing-stale — governments whose source answers but we hold no meeting from it, or whose governing body's latest meeting is over 90 days old while another body is current or a source still loads, or that have no governing body while another body is current: the sign of a platform move (Rockport TX). Flagged only, most populous first.
-- GENERATED from core/src/meetings-stale.ts governingStaleOpsSql() (the body names from
-- core/src/governing-body-names.ts): do not edit the SQL by hand; change the registry and paste
-- the new output (core/src/__tests__/meetings-stale.test.ts fails until this file matches). The api's
-- GET /admin/meetings/stale applies the same rule and also counts the governments not flagged.
-- reason: others_fresh (another body met in the last 90 days), governing_missing (no governing
-- body at all, another body current), source_empty (a source loads but we hold no meeting from
-- it: only the loaded window is read) or source_answers (no body is current, but a source still loads). Next step:
-- scripts/meetings-rediscover.mjs. Params: none.
WITH a AS (
WITH src AS MATERIALIZED (
  SELECT ms.id, ms.government_id, ms.platform || ':' || ms.tenant AS label,
         CASE WHEN ms.status = 'active' AND ms.last_outcome = 'loaded' THEN 1 ELSE 0 END AS ok,
         EXISTS (SELECT 1 FROM meetings h
                 LEFT JOIN meeting_details hd ON hd.meeting_id = h.id
                 WHERE h.meeting_source_id = ms.id AND hd.withdrawn_at IS NULL) AS holds,
         ms.id IN (SELECT w.meeting_source_id FROM meeting_details wd
                   JOIN meetings w ON w.id = wd.meeting_id
                   WHERE wd.withdrawn_at IS NOT NULL) AS has_withdrawn
  FROM meeting_sources ms
  JOIN governments g ON g.id = ms.government_id AND g.is_active = 1
  JOIN government_websites gw
    ON gw.government_id = ms.government_id AND gw.status = 'found'
   AND gw.candidate_id = ms.website_candidate_id
  JOIN essential_locations el ON el.id = ms.essential_location_id AND el.verdict = 'confirmed'
  WHERE ms.status <> 'shared'
), raw AS (
  SELECT m.government_id, m.body, max(m.meeting_date) AS latest
  FROM src CROSS JOIN meetings m ON m.meeting_source_id = src.id
  WHERE m.cancelled = 0 AND m.meeting_date <= date('now')
    AND CASE WHEN src.has_withdrawn
             THEN m.id NOT IN (SELECT meeting_id FROM meeting_details
                               WHERE withdrawn_at IS NOT NULL)
             ELSE 1 END
    AND NOT (COALESCE(m.title, '') LIKE '%notice of quorum%' OR COALESCE(m.title, '') LIKE '%quorum notice%' OR COALESCE(m.title, '') LIKE '%possible quorum%' OR COALESCE(m.title, '') LIKE '%potential quorum%')
  GROUP BY 1, 2
), b AS (
  SELECT government_id, CASE WHEN trim(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(raw.body, char(9), ' '), char(10), ' '), char(13), ' '), char(160), ' '), char(45), ' '), char(47), ' '), char(44), ' '), char(46), ' '), char(58), ' '), char(59), ' '), char(40), ' '), char(41), ' '), char(38), ' '), char(39), ' '), char(34), ' '), char(124), ' '), char(95), ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' '), ' ') = '' THEN '' ELSE ' ' || trim(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(raw.body, char(9), ' '), char(10), ' '), char(13), ' '), char(160), ' '), char(45), ' '), char(47), ' '), char(44), ' '), char(46), ' '), char(58), ' '), char(59), ' '), char(40), ' '), char(41), ' '), char(38), ' '), char(39), ' '), char(34), ' '), char(124), ' '), char(95), ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' '), '  ', ' '), ' ') || ' ' END AS nb, max(latest) AS latest
  FROM raw
  WHERE NOT (COALESCE(raw.body, '') LIKE '%notice of quorum%' OR COALESCE(raw.body, '') LIKE '%quorum notice%' OR COALESCE(raw.body, '') LIKE '%possible quorum%' OR COALESCE(raw.body, '') LIKE '%potential quorum%')
  GROUP BY 1, 2
), bg AS (
  SELECT b.government_id, b.latest, CASE WHEN (b.nb <> '' AND (((((b.nb LIKE ' council ' OR b.nb LIKE ' council %' OR b.nb LIKE '% city council %' OR b.nb LIKE '% town council %' OR b.nb LIKE '% village council %' OR b.nb LIKE '% borough council %' OR b.nb LIKE '% township council %' OR b.nb LIKE '% county council %') OR (b.nb LIKE '% common council %' OR b.nb LIKE '% municipal council %' OR b.nb LIKE '% metro council %' OR b.nb LIKE '% metropolitan council %' OR b.nb LIKE '% parish council %' OR b.nb LIKE '% mayor council %' OR b.nb LIKE '% mayor and council %')) OR ((b.nb LIKE '% council meeting%' OR b.nb LIKE '% council work%' OR b.nb LIKE '% council of the county %' OR b.nb LIKE '% council of the city %' OR b.nb LIKE '% council of the town %' OR b.nb LIKE '% council of the village %' OR b.nb LIKE '% council of the borough %') OR (b.nb LIKE '% council of the municipality %' OR b.nb LIKE '% council of the whole %' OR b.nb LIKE '% board of supervisors %' OR b.nb LIKE '% board of commissioners %' OR b.nb LIKE '% county commission %' OR b.nb LIKE '% county commissioners %' OR b.nb LIKE '% city commission %'))) OR (((b.nb LIKE '% town commission %' OR b.nb LIKE '% village commission %' OR b.nb LIKE '% borough commission %' OR b.nb LIKE ' commission ' OR b.nb LIKE ' commissioners ' OR b.nb LIKE '% commissioners court %' OR b.nb LIKE '% commissioner s court %') OR (b.nb LIKE '% board of trustee %' OR b.nb LIKE '% board of trustees %' OR b.nb LIKE '% village trustees %' OR b.nb LIKE '% township trustees %' OR b.nb LIKE ' trustees ' OR b.nb LIKE '% village board %' OR b.nb LIKE '% town board %')) OR ((b.nb LIKE '% township board %' OR b.nb LIKE '% county board %' OR b.nb LIKE '% board of selectmen %' OR b.nb LIKE '% board of selectman %' OR b.nb LIKE '% selectmen%' OR b.nb LIKE '% selectboard %' OR b.nb LIKE '% select board %') OR (b.nb LIKE '% aldermen %' OR b.nb LIKE '% alderman %' OR b.nb LIKE '% alderpersons %' OR b.nb LIKE '% fiscal court %' OR b.nb LIKE '% quorum court %' OR b.nb LIKE '% police jury %' OR b.nb LIKE '% legislature %')))) OR ((((b.nb LIKE '% board of legislators %' OR b.nb LIKE '% freeholders %' OR b.nb LIKE '% township committee %' OR b.nb LIKE '% committee of the whole %' OR b.nb LIKE '% committee of whole %' OR b.nb LIKE '% borough assembly %' OR b.nb LIKE ' assembly ' OR b.nb LIKE '% mayor and board %') OR (b.nb LIKE '% mayor board %' OR b.nb LIKE '% mayor and commissioners %' OR b.nb LIKE '% mayor commissioners %' OR b.nb LIKE '% board of directors of the city %' OR b.nb LIKE ' city board of directors %' OR b.nb LIKE ' assembly meeting%' OR b.nb LIKE ' assembly regular%')) OR ((b.nb LIKE ' assembly special%' OR b.nb LIKE ' assembly work%' OR b.nb LIKE '% burgess commissioners %' OR b.nb LIKE '% burgess and commissioners %' OR b.nb LIKE '% warden and burgesses %' OR b.nb LIKE '% wardens and burgesses %' OR b.nb LIKE '% board of town commissioners %') OR (b.nb LIKE '% legislative council %' OR b.nb LIKE '% commissioner court %' OR b.nb LIKE '% county commissioner %' OR b.nb LIKE ' commissioners regular%' OR b.nb LIKE ' commissioners special%' OR b.nb LIKE ' commissioners meeting%' OR b.nb LIKE ' commissioner meeting%'))) OR (((b.nb LIKE ' commissioner board %' OR b.nb LIKE ' bcc %' OR b.nb LIKE ' bocc %' OR b.nb LIKE ' board ' OR b.nb LIKE ' full board ' OR b.nb LIKE ' regular board%' OR b.nb LIKE ' special board%') OR (b.nb LIKE ' regular session board%' OR b.nb LIKE ' special session board%' OR b.nb LIKE ' board meeting%' OR b.nb LIKE ' board of a whole ' OR b.nb LIKE ' board of the whole ' OR b.nb LIKE ' board of directors ' OR b.nb LIKE ' governing board ')) OR ((b.nb LIKE ' governing body ' OR b.nb LIKE ' board of managers %' OR b.nb LIKE ' city of % commission meeting%' OR b.nb LIKE ' commission agenda%' OR b.nb LIKE '% county court ' OR b.nb LIKE ' trustees planning%' OR b.nb LIKE ' voting session%') OR (b.nb LIKE ' business meeting%' OR b.nb LIKE ' city council %' OR b.nb LIKE ' town council %' OR b.nb LIKE ' village council %' OR b.nb LIKE ' board of trustees and %' OR b.nb LIKE ' selectboard %' OR b.nb LIKE ' county commissioner %'))))) AND NOT ((((((b.nb LIKE '%committee%' AND NOT (b.nb LIKE '% township committee %' OR b.nb LIKE '% committee of the whole %' OR b.nb LIKE '% committee of whole %')) OR b.nb LIKE '%subcommittee%' OR b.nb LIKE '%youth%' OR b.nb LIKE '% student%' OR b.nb LIKE '% aging %' OR b.nb LIKE '% senior%') OR (b.nb LIKE '%advisory%' OR b.nb LIKE '%cultural%' OR b.nb LIKE '% arts %' OR b.nb LIKE '%library%' OR b.nb LIKE '%cemetery%')) OR ((b.nb LIKE '%pension%' OR b.nb LIKE '%retirement%' OR b.nb LIKE '% relief %' OR b.nb LIKE '% trust fund%' OR (b.nb LIKE '% police %' AND NOT (b.nb LIKE '% police jury %')) OR b.nb LIKE '% fire %') OR (b.nb LIKE '% firemen%' OR (b.nb LIKE '%housing%' AND NOT (b.nb LIKE ' city council %' OR b.nb LIKE ' town council %' OR b.nb LIKE ' village council %' OR b.nb LIKE ' council %' OR b.nb LIKE ' board of trustees and %' OR b.nb LIKE ' trustees planning%')) OR (b.nb LIKE '%redevelopment%' AND NOT (b.nb LIKE ' city council %' OR b.nb LIKE ' town council %' OR b.nb LIKE ' village council %' OR b.nb LIKE ' council %' OR b.nb LIKE ' board of trustees and %' OR b.nb LIKE ' trustees planning%')) OR (b.nb LIKE '%development%' AND NOT (b.nb LIKE ' city council %' OR b.nb LIKE ' town council %' OR b.nb LIKE ' village council %' OR b.nb LIKE ' council %' OR b.nb LIKE ' board of trustees and %' OR b.nb LIKE ' trustees planning%')) OR b.nb LIKE '%economic%'))) OR (((b.nb LIKE '% port commission%' OR b.nb LIKE '% of the port %' OR b.nb LIKE '% park district %' OR b.nb LIKE ' park board %' OR b.nb LIKE ' park commission%' OR b.nb LIKE '% of park commissioners %') OR (b.nb LIKE '% parks %' OR b.nb LIKE '%recreation%' OR b.nb LIKE '%airport%' OR b.nb LIKE '% water board %' OR b.nb LIKE '% of water %')) OR ((b.nb LIKE '% water commission%' OR b.nb LIKE '%waterworks%' OR b.nb LIKE '%wastewater%' OR b.nb LIKE '% sewer %' OR b.nb LIKE '%drainage%') OR (b.nb LIKE '%utilit%' OR (b.nb LIKE '% health %' AND NOT (b.nb LIKE ' selectboard %')) OR b.nb LIKE '%hospital%' OR b.nb LIKE '% school %' OR b.nb LIKE '% schools %')))) OR ((((b.nb LIKE '%education%' OR b.nb LIKE '%election%' OR b.nb LIKE '%canvass%' OR b.nb LIKE '% review %' OR b.nb LIKE '%equalization%' OR b.nb LIKE '% assess%') OR (b.nb LIKE '%disabilit%' OR b.nb LIKE '%conservation%' OR b.nb LIKE '%historic%' OR (b.nb LIKE '%planning%' AND NOT (b.nb LIKE ' city council %' OR b.nb LIKE ' town council %' OR b.nb LIKE ' village council %' OR b.nb LIKE ' council %' OR b.nb LIKE ' board of trustees and %' OR b.nb LIKE ' trustees planning%')) OR b.nb LIKE '%zoning%')) OR ((b.nb LIKE '% appeals %' OR (b.nb LIKE '%adjustment%' AND NOT (b.nb LIKE ' county commissioner %')) OR b.nb LIKE '% ethics %' OR b.nb LIKE '% civil service %' OR b.nb LIKE '%personnel%') OR (b.nb LIKE '%tourism%' OR b.nb LIKE '% visitor%' OR b.nb LIKE '% council of governments %' OR b.nb LIKE '% council of government %' OR b.nb LIKE '% council on %'))) OR (((b.nb LIKE '% council for %' OR b.nb LIKE '% commission on %' OR (b.nb LIKE '%authority%' AND NOT (b.nb LIKE ' city council %' OR b.nb LIKE ' town council %' OR b.nb LIKE ' village council %' OR b.nb LIKE ' council %' OR b.nb LIKE ' board of trustees and %' OR b.nb LIKE ' trustees planning%')) OR b.nb LIKE '% district %' OR b.nb LIKE '%neighborhood%' OR b.nb LIKE '% business council %') OR (b.nb LIKE '% business improvement %' OR b.nb LIKE '%sustainab%' OR b.nb LIKE '%environment%' OR b.nb LIKE '% human %' OR b.nb LIKE '% veteran%')) OR ((b.nb LIKE '% safety %' OR b.nb LIKE '% transit %' OR b.nb LIKE '%workforce%' OR b.nb LIKE '% parish council of %' OR b.nb LIKE ' tree %') OR (b.nb LIKE '% council chamber%' OR b.nb LIKE '% finance %' OR b.nb LIKE '% fair board %' OR b.nb LIKE '%calendar%' OR b.nb LIKE '%docket%')))))) THEN 1 ELSE 0 END AS governing FROM b
), k AS (
  SELECT government_id,
         max(CASE WHEN governing = 1 THEN latest END) AS governing_latest,
         max(CASE WHEN governing = 0 THEN latest END) AS other_latest
  FROM bg GROUP BY 1
), r AS (
  SELECT government_id, max(ok) AS reachable, max(holds) AS holds,
         group_concat(label, ', ') AS sources
  FROM src GROUP BY 1
)
SELECT g.id AS government_id, g.name, g.state, g.population,
       k.governing_latest, k.other_latest, r.reachable, r.holds, r.sources
FROM r JOIN governments g ON g.id = r.government_id
LEFT JOIN k ON k.government_id = r.government_id
)
SELECT government_id, name, state, population, governing_latest, other_latest, reachable, sources,
       CASE WHEN governing_latest IS NULL AND other_latest IS NULL THEN 'source_empty'
            WHEN governing_latest IS NULL THEN 'governing_missing'
            WHEN other_latest >= date('now', '-90 days') THEN 'others_fresh'
            ELSE 'source_answers' END AS reason,
       CAST(julianday('now', 'start of day') - julianday(governing_latest) AS INTEGER)
         AS governing_age_days
FROM a
WHERE (governing_latest < date('now', '-90 days') AND (other_latest >= date('now', '-90 days') OR reachable = 1))
   OR (governing_latest IS NULL AND other_latest >= date('now', '-90 days'))
   OR (governing_latest IS NULL AND other_latest IS NULL AND reachable = 1 AND holds = 0)
ORDER BY population DESC, government_id
