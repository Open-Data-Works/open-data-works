-- Export of the kept agenda items (ids from triage.csv in place of :ids), civic-directory, read-only.
SELECT a.id, a.government_id gid, g.name gov, g.state st, g.population pop, m.meeting_date d, m.body,
       m.title mtitle, m.detail_url, m.agenda_url, m.minutes_url, m.vendor_event_id ev, a.platform,
       a.vendor_item_id vi, a.item_number num, a.matter_id, a.matter_file, a.matter_type, a.matter_status,
       a.action, a.outcome, a.outcome_raw, a.title, a.snapshot_id, s.source_url snap_url, s.sha256 snap_sha,
       s.bytes snap_bytes, s.fetched_at snap_at, s.r2_key, ms.tenant,
       (SELECT group_concat(vote||':'||c, ';') FROM (SELECT vote, COUNT(*) c FROM agenda_item_votes v
          WHERE v.agenda_item_id=a.id AND v.motion_seq=0 AND COALESCE(v.attribution,'direct')<>'misattributed'
          GROUP BY vote)) votes,
       (SELECT group_concat(DISTINCT COALESCE(v.attribution,'')) FROM agenda_item_votes v WHERE v.agenda_item_id=a.id) vattr
FROM agenda_items a JOIN meetings m ON m.id=a.meeting_id JOIN governments g ON g.id=a.government_id
JOIN source_snapshots s ON s.id=a.snapshot_id JOIN meeting_sources ms ON ms.id=m.meeting_source_id
WHERE a.id IN (:ids);
