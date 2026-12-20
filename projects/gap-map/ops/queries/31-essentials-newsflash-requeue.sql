-- essentials-newsflash-requeue — confirmed notices pages on a CivicPlus News Flash listing.
-- Since 2026-12-20 (noticesGuard) a News Flash listing (CivicAlerts.aspx, /m/newsflash) that links
-- no item is an empty template (`notices_no_posts`); the seed-20261220 re-check found 2 of the 15
-- such pages it judged empty. SQL cannot see the items, so this lists every confirmed News Flash
-- listing (item pages ?AID= and /home/detail/ left out) of a website lane A stands behind, active
-- governments, verdicts given before the guard shipped (2026-12-20T15:31Z), oldest first. The api cron drains it
-- (essentials-auto-requeue.ts, cohort `newsflash`) while few locations wait; a requeued page stays
-- published until its recheck gives a definite answer. A location already requeued with the
-- reason is left out, and so is a location already waiting for a recheck (verified_at NULL).
-- Params: none.
SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category = 'notices_news' AND l.verdict = 'confirmed'
  AND (lower(l.url) LIKE '%/civicalerts.aspx%' OR lower(l.url) LIKE '%/m/newsflash%')
  AND lower(l.url) NOT LIKE '%aid=%' AND lower(l.url) NOT LIKE '%/home/detail%'
  AND l.verified_at < '2026-12-20T15:31'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'newsflash-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY l.verified_at, l.id
LIMIT 1000;
