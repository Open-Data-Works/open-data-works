-- Legistar settlement and claim matters for the staff-report sample, round b (run read-only on
-- D1 civic-directory, 2026-12-03; saved as pool.json for legistar_select.py). Denver is left out:
-- its titles already name the department. Wide on purpose: the hand read sorts out the noise
-- ("Naper Settlement", "Settlers Hill", claims dockets), recorded as kind N in legistar_sample.csv.
SELECT a.id, ms.tenant, g.state, g.name gov, a.government_id gid, m.meeting_date d, a.matter_id,
       a.matter_type, a.title
FROM agenda_items a
JOIN meetings m ON m.id = a.meeting_id
JOIN governments g ON g.id = a.government_id
LEFT JOIN meeting_sources ms ON ms.id = m.meeting_source_id
JOIN source_snapshots ss ON ss.id = a.snapshot_id
WHERE a.superseded_at IS NULL AND a.platform = 'legistar' AND a.matter_id IS NOT NULL AND ms.tenant != 'denver'
 AND lower(a.title) NOT LIKE '%opioid%' AND lower(a.title) NOT LIKE '%opiod%'
 AND lower(a.title) NOT LIKE '%juul%' AND lower(a.title) NOT LIKE '%pfas%'
 AND lower(a.title) NOT LIKE '%afff%' AND lower(a.title) NOT LIKE '%monsanto%'
 AND lower(a.title) NOT LIKE '%tax%' AND lower(a.title) NOT LIKE '%easement%'
 AND lower(a.title) NOT LIKE '%right-of-way%' AND lower(a.title) NOT LIKE '%right of way%'
 AND lower(a.title) NOT LIKE '%condemnation%' AND lower(a.title) NOT LIKE '%eminent domain%'
 AND lower(a.title) NOT LIKE '%collective bargaining%' AND lower(a.title) NOT LIKE '%grievance%'
 AND lower(a.title) NOT LIKE '%closed session%' AND lower(a.title) NOT LIKE '%executive session%'
 AND lower(a.title) NOT LIKE '%quit%claim%' AND lower(a.title) NOT LIKE '%claims docket%'
 AND (lower(a.title) LIKE '%settle%' OR lower(a.title) LIKE '%judgment%' OR lower(a.title) LIKE '%judgement%'
      OR lower(a.title) LIKE '%claim of%' OR lower(a.title) LIKE '%claim by%' OR lower(a.title) LIKE '%claim against%'
      OR lower(a.title) LIKE '%liability claim%' OR lower(a.title) LIKE '%payment of claim%'
      OR lower(a.title) LIKE '%lawsuit%' OR lower(a.title) LIKE '% v. %');
