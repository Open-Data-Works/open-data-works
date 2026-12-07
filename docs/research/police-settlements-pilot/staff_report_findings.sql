-- Meeting facts for the police and sheriff settlements found in Legistar staff reports
-- (staff_report_findings.py), run read-only on D1 civic-directory 2026-12-03. The result is
-- copied into META in staff_report_findings.py.
SELECT a.id, g.state, g.name gov, g.population pop, a.government_id gid, m.meeting_date d, m.body,
       m.detail_url, a.outcome, a.action, a.matter_file
FROM agenda_items a JOIN meetings m ON m.id = a.meeting_id JOIN governments g ON g.id = a.government_id
WHERE a.id IN (543704, 480095, 63444, 852673, 790560, 852583, 542914, 543713, 81900, 468622, 468623,
               468790, 468967, 469409, 469561, 469966, 41468, 41470, 42418, 42419, 518662, 75473);
