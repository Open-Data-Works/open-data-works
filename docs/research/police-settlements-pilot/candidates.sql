-- Candidate agenda items for the police-settlements pilot (run read-only on D1 civic-directory,
-- 2026-12-03). Output saved as cands.json for verify_snapshots.py and build.py.
-- Set A: every live item whose title says settle/judgment, minus a short list of topics that are
-- never police claims (opioid/JUUL/PFAS mass torts, tax, land, labour). Set B: any item about a
-- claim, lawsuit or case whose title names police, sheriff, jail or a civil-rights marker.
-- Police markers inside Set A items are found in the stored platform answer (verify_snapshots.py),
-- since most settlement titles name only the case.
SELECT a.id, a.government_id gid, g.state, g.name gov, g.population pop, a.platform, ms.tenant,
       m.vendor_event_id ev, m.meeting_date d, m.body, m.detail_url, m.agenda_url, m.minutes_url,
       a.vendor_item_id vi, a.item_number num, a.title, a.matter_id, a.matter_file, a.matter_type,
       a.matter_status, a.action, a.outcome, a.outcome_raw, a.snapshot_id,
       ss.sha256 snap_sha, ss.source_url snap_url, ss.fetched_at snap_at,
       (SELECT count(*) FROM agenda_item_votes v WHERE v.agenda_item_id = a.id
          AND (v.attribution IS NULL OR v.attribution != 'misattributed')) nvotes,
       (SELECT group_concat(v.vote) FROM agenda_item_votes v WHERE v.agenda_item_id = a.id
          AND (v.attribution IS NULL OR v.attribution != 'misattributed')) votes
FROM agenda_items a
JOIN meetings m ON m.id = a.meeting_id
JOIN governments g ON g.id = a.government_id
LEFT JOIN meeting_sources ms ON ms.id = m.meeting_source_id
JOIN source_snapshots ss ON ss.id = a.snapshot_id
WHERE a.superseded_at IS NULL AND (
  ((lower(a.title) LIKE '%settle%' OR lower(a.title) LIKE '%judgment%' OR lower(a.title) LIKE '%judgement%')
   AND lower(a.title) NOT LIKE '%opioid%' AND lower(a.title) NOT LIKE '%opiod%'
   AND lower(a.title) NOT LIKE '%juul%' AND lower(a.title) NOT LIKE '%pfas%'
   AND lower(a.title) NOT LIKE '%afff%' AND lower(a.title) NOT LIKE '%monsanto%'
   AND lower(a.title) NOT LIKE '%tax%' AND lower(a.title) NOT LIKE '%easement%'
   AND lower(a.title) NOT LIKE '%right-of-way%' AND lower(a.title) NOT LIKE '%right of way%'
   AND lower(a.title) NOT LIKE '%condemnation%' AND lower(a.title) NOT LIKE '%eminent domain%'
   AND lower(a.title) NOT LIKE '%collective bargaining%' AND lower(a.title) NOT LIKE '%grievance%')
  OR ((lower(a.title) LIKE '%claim%' OR lower(a.title) LIKE '%lawsuit%' OR lower(a.title) LIKE '%litigation%'
       OR lower(a.title) LIKE '% v. %' OR lower(a.title) LIKE '% vs. %' OR lower(a.title) LIKE '% vs %'
       OR lower(a.title) LIKE '%payment of%' OR lower(a.title) LIKE '%indemnif%')
   AND (lower(a.title) LIKE '%police%' OR lower(a.title) LIKE '%sheriff%' OR lower(a.title) LIKE '%officer%'
       OR lower(a.title) LIKE '%deputy%' OR lower(a.title) LIKE '%deputies%' OR lower(a.title) LIKE '%jail%'
       OR lower(a.title) LIKE '%detention%' OR lower(a.title) LIKE '%excessive force%'
       OR lower(a.title) LIKE '%civil rights%' OR lower(a.title) LIKE '%1983%'
       OR lower(a.title) LIKE '%wrongful death%' OR lower(a.title) LIKE '%false arrest%'
       OR lower(a.title) LIKE '%wrongful arrest%' OR lower(a.title) LIKE '%wrongful conviction%'
       OR lower(a.title) LIKE '%malicious prosecution%'))
);
