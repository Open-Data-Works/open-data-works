-- Officials-roster pilot (2026-12-03): who the stored roll calls name, per government.
-- Read-only, against civic-directory, no request to any vendor. Votes marked misattributed are
-- skipped, as every reader does. Each query is standalone (the CTE is repeated) so it can be pasted
-- into d1_database_query as is.
--
-- body_kind is a first-pass name rule, not the design (README "Bodies"):
--   governing = the elected governing body (council, board of supervisors, commissioners court, ...)
--   committee = a committee (members usually the governing body's own)
--   appointed = a board or commission whose members are appointed (planning, zoning, appeals, ...)
--   unknown   = no body, or a generic one ("General")

-- Q1. Votes, governments and distinct (government, name) pairs by platform and body kind.
WITH v AS (
  SELECT ai.government_id g, ai.platform p, m.meeting_date d, v.person_name n,
    CASE
      WHEN m.body IS NULL OR lower(m.body) IN ('general','meeting','regular meeting','special meeting') THEN 'unknown'
      WHEN lower(m.body) GLOB '*committee*' THEN 'committee'
      WHEN lower(m.body) GLOB '*plan*' OR lower(m.body) GLOB '*zoning*' OR lower(m.body) GLOB '*appeal*'
        OR lower(m.body) GLOB '*public works*' OR lower(m.body) GLOB '*authority*' OR lower(m.body) GLOB '*district*'
        OR lower(m.body) GLOB '*advisory*' OR lower(m.body) GLOB '*historic*' OR lower(m.body) GLOB '*library*'
        OR lower(m.body) GLOB '*park*' OR lower(m.body) GLOB '*housing*' OR lower(m.body) GLOB '*review*'
        OR lower(m.body) GLOB '*acquisition*' OR lower(m.body) GLOB '*team*' OR lower(m.body) GLOB '*budget board*'
        OR lower(m.body) GLOB '*commission*' AND NOT (lower(m.body) GLOB '*county commission*'
          OR lower(m.body) GLOB '*city commission*' OR lower(m.body) GLOB '*town commission*'
          OR lower(m.body) GLOB '*village commission*' OR lower(m.body) GLOB '*commissioners*') THEN 'appointed'
      WHEN lower(m.body) GLOB '*council*' OR lower(m.body) GLOB '*supervisors*' OR lower(m.body) GLOB '*commissioners*'
        OR lower(m.body) GLOB '*county board*' OR lower(m.body) GLOB '*town board*' OR lower(m.body) GLOB '*village board*'
        OR lower(m.body) GLOB '*trustees*' OR lower(m.body) GLOB '*legislature*' OR lower(m.body) GLOB '*city commission*'
        OR lower(m.body) GLOB '*town commission*' OR lower(m.body) GLOB '*village commission*'
        OR lower(m.body) GLOB '*aldermen*' OR lower(m.body) GLOB '*alderman*' OR lower(m.body) GLOB '*assembly*'
        OR lower(m.body) GLOB '*county commission*' OR lower(m.body) GLOB '*board of selectmen*'
        OR lower(m.body) GLOB '*select board*' THEN 'governing'
      ELSE 'unknown' END k
  FROM agenda_item_votes v
  JOIN agenda_items ai ON ai.id = v.agenda_item_id
  JOIN meetings m ON m.id = ai.meeting_id
  WHERE COALESCE(v.attribution, '') <> 'misattributed'
)
SELECT p, k, COUNT(DISTINCT g) govs, COUNT(*) votes, COUNT(DISTINCT g || '|' || n) people
FROM v GROUP BY p, k ORDER BY p, k;

-- Q2. Per (platform, government, name): which body kinds the name voted in. Counts names that
-- voted only in appointed bodies, governing-body names not shaped like a person's, and the dates.
-- Use Q1's CTE v, then:
--   , per AS (SELECT p, g, n, MAX(k = 'governing') gov, MAX(k = 'committee') com,
--               MAX(k = 'appointed') app, MIN(d) first_d, MAX(d) last_d FROM v GROUP BY p, g, n)
--   SELECT p, COUNT(*) names, SUM(app AND NOT gov AND NOT com) appointed_only, SUM(gov) gov_names,
--          SUM(gov AND ((n GLOB '*[0-9]*' AND n NOT GLOB '*([A-Z]-[0-9]*)') OR lower(n) GLOB '*vacan*'
--              OR lower(n) GLOB '*seat*' OR lower(n) GLOB '*district *' OR lower(n) GLOB 'ward *'
--              OR n NOT GLOB '* *')) gov_not_person,
--          MIN(first_d) earliest, MAX(last_d) latest
--   FROM per GROUP BY p;

-- Q3. Same last word, different full name, in one government: the pairs a surname match would
-- wrongly merge (and the few true variants it would rightly catch). 2026-12-03: 102 pairs;
-- 12 match only on a Jr/Sr/II/III/IV/MD suffix, leaving 90 surname pairs in 54 governments.
WITH n AS (
  SELECT DISTINCT ai.government_id g, ai.platform p, v.person_name n
  FROM agenda_item_votes v JOIN agenda_items ai ON ai.id = v.agenda_item_id
  WHERE COALESCE(v.attribution, '') <> 'misattributed' AND v.person_name NOT GLOB '*(*'
), k AS (
  SELECT g, p, n, lower(trim(replace(replace(replace(n, '.', ''), ',', ''), '  ', ' '))) nn FROM n
), last AS (
  SELECT g, p, n, nn,
    -- the last word: rtrim by the set of every non-space character leaves the text up to the last
    -- space, so this works for any letters (ñ, í, ...)
    substr(nn, length(rtrim(nn, replace(nn, ' ', ''))) + 1) ln
  FROM k
)
SELECT a.p, a.g, a.n a, b.n b
FROM last a JOIN last b ON a.g = b.g AND a.p = b.p AND a.ln = b.ln AND a.n < b.n
ORDER BY a.p, a.g;

-- Q4. Do the person names in stored Legistar items answers (EventItemMover / EventItemSeconder,
-- with their person ids, read by person_ids.py) equal roll-call names of the same client?
-- Fill mv from person_ids.json "pairs" ([client, person id, name]), then:
--   WITH mv(t, n) AS (VALUES ('<client>', '<name>'), ...),
--   vn AS (SELECT DISTINCT ms.tenant t, v.person_name n FROM agenda_item_votes v
--          JOIN agenda_items ai ON ai.id = v.agenda_item_id JOIN meetings m ON m.id = ai.meeting_id
--          JOIN meeting_sources ms ON ms.id = m.meeting_source_id
--          WHERE ai.platform = 'legistar' AND ms.tenant IN (SELECT DISTINCT t FROM mv))
--   SELECT (SELECT COUNT(*) FROM mv) movers,
--          (SELECT COUNT(*) FROM mv WHERE EXISTS (SELECT 1 FROM vn WHERE vn.t = mv.t AND vn.n = mv.n)) exact,
--          (SELECT COUNT(*) FROM mv WHERE EXISTS (SELECT 1 FROM vn WHERE vn.t = mv.t
--             AND lower(replace(vn.n, '  ', ' ')) = lower(replace(mv.n, '  ', ' ')))) normalized,
--          (SELECT COUNT(*) FROM vn) voters,
--          (SELECT COUNT(*) FROM vn WHERE EXISTS (SELECT 1 FROM mv WHERE vn.t = mv.t
--             AND lower(replace(vn.n, '  ', ' ')) = lower(replace(mv.n, '  ', ' ')))) voters_with_id;

-- Q5. The stored answers Q4 read: per Legistar government with votes, the lowest and highest
-- snapshot id among its voted items (each item points at its latest read; 267 answers, 135
-- governments). A spread sample, not the first and last meeting.
SELECT group_concat(sid) ids, COUNT(*) n FROM (
  SELECT government_id, MAX(snapshot_id) sid FROM agenda_items
  WHERE platform = 'legistar' AND id IN (SELECT agenda_item_id FROM agenda_item_votes) GROUP BY government_id
  UNION
  SELECT government_id, MIN(snapshot_id) FROM agenda_items
  WHERE platform = 'legistar' AND id IN (SELECT agenda_item_id FROM agenda_item_votes) GROUP BY government_id
);
