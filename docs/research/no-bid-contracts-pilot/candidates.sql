-- Candidate agenda items for the no-bid contracts pilot (read-only on D1 civic-directory,
-- 2026-12-03). One row per live agenda item whose title states a contract route that skips
-- competitive bidding, or a change order / amendment that states a dollar amount.
-- The `route` column is a first, title-only guess; every kept row is read and classed in build.py.
SELECT a.id, a.government_id gid, g.state, g.name gov, g.population pop, a.platform,
       m.meeting_date d, m.body, a.vendor_item_id vi, a.matter_id, a.matter_file,
       a.outcome, a.snapshot_id, ss.sha256 snap_sha,
       substr(a.title, 1, 700) title,
       CASE
        WHEN t LIKE '%sole source%' OR t LIKE '%sole-source%' OR t LIKE '%single source%'
          OR t LIKE '%single-source%' OR t LIKE '%sole vendor%' OR t LIKE '%sole provider%'
          OR t LIKE '%sole supplier%' OR t LIKE '%sole brand%' OR t LIKE '%proprietary%' THEN 'sole_source'
        WHEN t LIKE '%no-bid%' OR t LIKE '%no bid%' OR t LIKE '%non-competitive%'
          OR t LIKE '%noncompetitive%' OR t LIKE '%without competitive%' THEN 'no_bid'
        WHEN (t LIKE '%waiv%' OR t LIKE '%exempt%' OR t LIKE '%dispens%' OR t LIKE '%exception%')
          AND (t LIKE '%bid%' OR t LIKE '%competitive%' OR t LIKE '%procurement%'
               OR t LIKE '%purchasing%' OR t LIKE '%quot%' OR t LIKE '%proposal%') THEN 'bid_waiver'
        WHEN t LIKE '%emergency%' AND (t LIKE '%purchase%' OR t LIKE '%procure%' OR t LIKE '%contract%'
          OR t LIKE '%repair%' OR t LIKE '%ratif%' OR t LIKE '%declar%') THEN 'emergency'
        WHEN t LIKE '%piggyback%' OR t LIKE '%piggy-back%' OR t LIKE '%cooperative purchas%'
          OR t LIKE '%cooperative contract%' OR t LIKE '%cooperative procurement%'
          OR t LIKE '%sourcewell%' OR t LIKE '%omnia%' OR t LIKE '%buyboard%' OR t LIKE '%naspo%'
          OR t LIKE '%hgac%' OR t LIKE '%h-gac%' OR t LIKE '%gsa schedule%' OR t LIKE '%gsa contract%'
          OR t LIKE '%state contract%' OR t LIKE '%interlocal purchas%' OR t LIKE '% tips %'
          OR t LIKE '%tips/tape%' OR t LIKE '%tips contract%' OR t LIKE '%choice partners%'
          OR t LIKE '%national ipa%' OR t LIKE '%purchasing cooperative%' OR t LIKE '%e&i coop%'
          OR t LIKE '%nasvp%' OR t LIKE '%national cooperative%' OR t LIKE '%texas smartbuy%'
          OR t LIKE '%florida sheriffs association%' OR t LIKE '%state of %contract%' THEN 'cooperative'
        WHEN (t LIKE '%change order%' OR t LIKE '%contract amendment%' OR t LIKE '%amendment no%')
          AND t LIKE '%$%' THEN 'change_order'
       END route
FROM (SELECT *, lower(title) t FROM agenda_items WHERE superseded_at IS NULL) a
JOIN meetings m ON m.id = a.meeting_id
JOIN governments g ON g.id = a.government_id
JOIN source_snapshots ss ON ss.id = a.snapshot_id
WHERE route IS NOT NULL
ORDER BY a.id
LIMIT 2000 OFFSET 0;  -- run with OFFSET 0, 2000, 4000, 6000 (7,893 rows on 2026-12-03)
