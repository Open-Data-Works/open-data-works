-- Governments with live agenda items, and each one's agenda window (civic-directory, read-only).
SELECT g.id, g.state st, g.name, g.population pop, min(m.meeting_date) first_d, max(m.meeting_date) last_d, count(*) n
FROM agenda_items a JOIN governments g ON g.id=a.government_id JOIN meetings m ON m.id=a.meeting_id
WHERE a.superseded_at IS NULL GROUP BY g.id;
