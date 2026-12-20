-- reports-new — reports from the site waiting for triage (status new), oldest first, with the reporter's private note and link.
-- Params: ?1 = limit (e.g. '50'). The note and link are private: never copy them to a public place.
-- Triage each with PATCH /admin/reports/{id} (ops-admin skill, "Reports").
SELECT r.id, substr(r.created_at, 1, 16) filed, r.government_id, g.name, g.state, r.section, r.kind,
       r.note, r.url,
       ROUND(julianday('now') - julianday(r.created_at), 1) age_days
FROM reports r LEFT JOIN governments g ON g.id = r.government_id
WHERE r.status = 'new'
ORDER BY r.created_at, r.id
LIMIT CAST(?1 AS INTEGER);
