-- Candidate agenda items for the opioid-settlements pilot (run read-only on D1 civic-directory,
-- 2026-12-03). Output saved as cands.json for verify_snapshots.py and build.py.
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
WHERE a.superseded_at IS NULL
  AND (lower(a.title) LIKE '%opioid%' OR lower(a.title) LIKE '%opiod%'
    OR lower(a.title) LIKE '%oneohio%' OR lower(a.title) LIKE '%abatement fund%'
    OR lower(a.title) LIKE '%sackler%' OR lower(a.title) LIKE '%mckesson%'
    OR lower(a.title) LIKE '%amerisource%' OR lower(a.title) LIKE '%mallinckrodt%'
    OR lower(a.action) LIKE '%opioid%');
