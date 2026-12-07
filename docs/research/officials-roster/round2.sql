-- Officials verification, round 2 (task odw-officials-verify-2, 2026-12-03). Read-only.
-- Simulates the round-1 coverage rule (core official-verify.ts) with one change: the bodies
-- listed in gb count as governing although the Legistar client did not type them "Primary
-- Legislative Body". Each was picked by name and seat count (README "Round 2"). Nothing is written.
WITH gb(gid, body) AS (VALUES
 ('161110','Board of Supervisors Regular Meeting'),('161110','Board of Supervisors Special Meeting'),
 ('161110','Board of Supervisors Emergency Meeting'),
 ('161563','Board of County Commissioners'),('168741','County Legislature'),
 ('194647','City Council'),('161307','Board of County Commissioners Business Meeting'),
 ('177056','County Board'),('161114','BOARD OF SUPERVISORS'),('194178','City Council'),
 ('131239','City Council Meeting'),('161586','Regular City Commission Meeting'),
 ('162299','City Council'),('136056','City Council Legislative Session'),('168809','City Council'),
 ('122698','ASSEMBLY REGULAR MEETING'),('122698','ASSEMBLY SPECIAL MEETING'),('176060','City Council'),
 ('161711','City Commission Regular Meeting'),('123130','CITY COUNCIL OF THE CITY OF NAPA'),
 ('194227','Common Council'),('193101','Board of Supervisors'),('160837','City Council'),
 ('124893','Board of Trustees'),('176884','City Council'),('205657','Common Council')),
terms AS (SELECT t.id, t.official_id, t.start_date sd, COALESCE(t.end_date, '9999-12-31') ed
  FROM official_terms t JOIN gb ON gb.gid = t.government_id AND gb.body = t.body
  WHERE t.source = 'legistar_officerecords' AND t.start_date IS NOT NULL),
off AS (SELECT DISTINCT official_id FROM terms),
vd AS (SELECT DISTINCT n.official_id oid, m.meeting_date d
  FROM official_vote_names n JOIN off ON off.official_id = n.official_id
  JOIN meeting_sources s ON s.government_id = n.government_id AND s.platform = n.platform
                        AND s.tenant = n.tenant
  JOIN meetings m ON m.government_id = s.government_id AND m.meeting_source_id = s.id
  JOIN agenda_items i ON i.government_id = m.government_id AND i.meeting_id = m.id
  JOIN agenda_item_votes v ON v.agenda_item_id = i.id AND v.person_name = n.person_name
  WHERE i.superseded_at IS NULL AND (v.attribution IS NULL OR v.attribution != 'misattributed')),
j AS (SELECT oid, COUNT(*) dates,
  SUM(EXISTS(SELECT 1 FROM terms t WHERE t.official_id = vd.oid AND t.sd <= vd.d AND vd.d <= t.ed)) cov
  FROM vd GROUP BY oid)
SELECT o.government_id, g.name, g.population, COUNT(*) with_term,
  SUM(j.dates > 0 AND j.cov = j.dates) would_verify, SUM(j.oid IS NULL) no_votes,
  SUM(j.dates > 0 AND j.cov < j.dates) partial
FROM off JOIN officials o ON o.id = off.official_id JOIN governments g ON g.id = o.government_id
LEFT JOIN j ON j.oid = off.official_id GROUP BY 1 ORDER BY g.population DESC;
