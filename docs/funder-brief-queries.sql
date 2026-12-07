-- Read-only D1 queries (database civic-directory) behind the numbers in docs/FUNDER_BRIEF.md.
-- All were run on 2026-12-03 (about 18:00 UTC) through the Cloudflare D1 MCP tool. Re-run them
-- before quoting a figure again: loads continue and counts move.
--
-- "Share of population" everywhere = SUM(governments.population) over the covered governments /
-- the same sum over all 38,736. A county and the cities inside it both count, so the sum
-- (569,818,665) is larger than the U.S. population: read it as a share, never as a head count.

-- Q1. Websites (layer 1). Result: found 24,902 (64.3%, 97.6% of pop) · confirmed none 1,908
--     (4.9%, 0.8%) · none found 11,025 (28.5%, 1.3%) · unresolved 901 (2.3%, 0.4%).
SELECT COALESCE(w.status, 'unresolved') website_status, COUNT(*) units,
       ROUND(100.0 * COUNT(*) / (SELECT COUNT(*) FROM governments), 1) pct,
       ROUND(100.0 * SUM(COALESCE(g.population, 0)) /
             (SELECT SUM(COALESCE(population, 0)) FROM governments), 1) pop_pct
FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id GROUP BY 1;

-- Q2. Meetings on vendor platforms. Result: agendacenter 203,420 meetings / 1,779 govs ·
--     civicclerk 68,230 / 397 · legistar 28,461 / 157 · escribe 1,185 / 10.
SELECT platform, COUNT(*) meetings, COUNT(DISTINCT government_id) govs FROM meetings GROUP BY 1;

-- Q3. Self-hosted meeting pages (unpublished extractor). Result for page-v10: 294,291 rows,
--     4,548 govs, 18 states (AZ CA CO FL GA IL IN MI MN NC NJ NY OH PA TN TX WA WI).
SELECT p.extractor_version, g.state, COUNT(*) rows_, COUNT(DISTINCT p.government_id) govs
FROM page_meeting_extractions p JOIN governments g ON g.id = p.government_id
WHERE p.extractor_version IN ('page-v10', 'page-v11') GROUP BY 1, 2 ORDER BY 2, 1;

-- Q4. Meetings coverage, any source. Result: self-hosted 4,548 govs; API platforms 564;
--     AgendaCenter 1,779; any 6,891 govs (17.8%) in 50 states, 30.1% of pop.
WITH v AS (SELECT DISTINCT government_id id FROM page_meeting_extractions
           WHERE extractor_version = 'page-v10'),
     m AS (SELECT DISTINCT government_id id FROM meetings
           WHERE platform IN ('legistar', 'civicclerk', 'escribe')),
     a AS (SELECT DISTINCT government_id id FROM meetings WHERE platform = 'agendacenter'),
     anym AS (SELECT id FROM v UNION SELECT id FROM m UNION SELECT id FROM a)
SELECT SUM(g.id IN v) self_n, SUM(g.id IN m) api_n, SUM(g.id IN a) ac_n, SUM(g.id IN anym) any_n,
       SUM(CASE WHEN g.id IN anym THEN g.population ELSE 0 END) any_pop,
       COUNT(DISTINCT CASE WHEN g.id IN anym THEN g.state END) any_states
FROM governments g;

-- Q5. Meeting hand checks (self-hosted extractor). Result for the latest sample,
--     wa-az-nc-in-tn-mn-page-v10-2026-12-seed20261203: 200 rows, 164 correct, 12 wrong,
--     24 unclear (164/176 judged = 93.2%, Wilson 88.5-96.1).
SELECT sample, COUNT(*) n, SUM(verdict = 'correct') correct, SUM(verdict = 'wrong') wrong,
       SUM(verdict = 'dead') dead, SUM(verdict = 'unclear') unclear
FROM meeting_checks GROUP BY 1;

-- Q6. Agenda items (live rows). Result: civicclerk 316,319 items / 394 govs (55,758 with an
--     outcome) · legistar 252,362 / 157 (106,726) · escribe 8,984 / 10 (0).
SELECT platform, COUNT(*) items, COUNT(DISTINCT government_id) govs,
       SUM(outcome IS NOT NULL) with_outcome
FROM agenda_items WHERE superseded_at IS NULL GROUP BY 1;

-- Q7. Roll-call votes. Result: 460,573 votes on 68,475 agenda items.
SELECT COUNT(*) votes, COUNT(DISTINCT agenda_item_id) items_with_votes FROM agenda_item_votes;

-- Q8. CivicClerk item trees read against the published agenda PDF (latest verdict per meeting).
--     Result: match 4,163 · mismatch 1,910 · unreadable 108 · fetch failed 57. Only a match is
--     publishable.
SELECT f.status, COUNT(*) n FROM flow_runs f
WHERE f.flow = 'agenda_crosscheck'
  AND f.id = (SELECT MAX(f2.id) FROM flow_runs f2 WHERE f2.flow = f.flow
                AND f2.subject_id = f.subject_id)
GROUP BY 1;

-- Q9. Officials. Result: observed 5,199 in 314 govs · verified 738 in 95 govs · terms 14,898 in
--     152 govs · terms with verified_at 922 in 95 govs.
SELECT status, COUNT(*) officials, COUNT(DISTINCT government_id) govs FROM officials GROUP BY 1
UNION ALL SELECT 'terms', COUNT(*), COUNT(DISTINCT government_id) FROM official_terms
UNION ALL SELECT 'terms_verified', COUNT(*), COUNT(DISTINCT government_id)
          FROM official_terms WHERE verified_at IS NOT NULL;

-- Q10. Census finances by survey. Result: 2022 38,411 rows, 38,408 joined, 8,314 fully imputed ·
--      2024 6,592 rows, 6,584 joined, 1,319 fully imputed.
SELECT s.source, COUNT(*) rows_, COUNT(f.government_id) joined, SUM(f.imputed) fully_imputed
FROM src_census_finance f JOIN source_snapshots s ON s.id = f.snapshot_id GROUP BY 1;

-- Q11. Coverage by dataset. Result (govs, pop): all 38,736 / 569,818,665 · finances 38,413 /
--      569,222,199 · employment 38,074 / 569,549,371 · water 13,110 / 174,519,397 · agenda items
--      561 / 66,765,896 · officials (any) 358 / 52,674,409 · officials verified 95 / 29,977,099.
WITH fin AS (SELECT DISTINCT government_id id FROM src_census_finance WHERE government_id IS NOT NULL),
     emp AS (SELECT DISTINCT government_id id FROM src_census_employment WHERE government_id IS NOT NULL),
     wat AS (SELECT DISTINCT government_id id FROM src_epa_water_systems WHERE government_id IS NOT NULL),
     ven AS (SELECT DISTINCT government_id id FROM agenda_items),
     ofv AS (SELECT DISTINCT government_id id FROM officials WHERE status = 'verified'),
     ofa AS (SELECT DISTINCT government_id id FROM officials)
SELECT COUNT(*) all_govs, SUM(COALESCE(g.population, 0)) all_pop,
       SUM(g.id IN fin) fin_n, SUM(CASE WHEN g.id IN fin THEN g.population ELSE 0 END) fin_pop,
       SUM(g.id IN emp) emp_n, SUM(CASE WHEN g.id IN emp THEN g.population ELSE 0 END) emp_pop,
       SUM(g.id IN wat) wat_n, SUM(CASE WHEN g.id IN wat THEN g.population ELSE 0 END) wat_pop,
       SUM(g.id IN ven) items_n, SUM(CASE WHEN g.id IN ven THEN g.population ELSE 0 END) items_pop,
       SUM(g.id IN ofa) off_n, SUM(CASE WHEN g.id IN ofa THEN g.population ELSE 0 END) off_pop,
       SUM(g.id IN ofv) ofv_n, SUM(CASE WHEN g.id IN ofv THEN g.population ELSE 0 END) ofv_pop
FROM governments g;

-- Q12. EPA water systems. Result: 49,342 systems, 13,144 joined to 13,110 governments;
--      10,569 systems with a health-based violation in 5 years; 1,487 with a lead result above
--      the action level in 5 years.
SELECT COUNT(*) systems, SUM(government_id IS NOT NULL) joined, COUNT(DISTINCT government_id) govs,
       SUM(health_violations_5y > 0) any_health_viol_5y, SUM(lead_exceedances_5y > 0) lead_exceed_5y
FROM src_epa_water_systems;

-- Q13. Stored sources. Result: 126,173 snapshots, 15.6 GB, 146 source names.
SELECT COUNT(*) snapshots, ROUND(SUM(bytes) / 1e9, 1) gb, COUNT(DISTINCT source) sources
FROM source_snapshots;
