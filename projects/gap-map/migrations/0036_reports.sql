-- Reports from the public site (Desk ruling odw-reports-and-sources-2026-12-20; the principal
-- approved this migration). A visitor's "Report" sheet on a town page posts one row through
-- POST /v1/reports (core/src/reports.ts holds the rules). The chief triages them (ops-admin skill,
-- "Reports"); each moves through a status and, once resolved, carries a public_note.
--
-- Privacy: no names, emails, IP addresses or user agents are stored. `note` and `url` are the
-- reporter's own words and link and may hold personal data, so they are never shown publicly; only
-- `public_note` (our resolution, written by the chief) is.
-- Vocabularies (section, kind, status) are code-owned (REPORT_SECTIONS, REPORT_KINDS,
-- REPORT_STATUSES), no CHECK constraints, as everywhere else in this schema.
CREATE TABLE reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id TEXT REFERENCES governments(id), -- NULL for a site-wide report
  section       TEXT NOT NULL,           -- a town page section id, 'page', 'sources' or 'site'
  kind          TEXT NOT NULL,           -- missing | wrong | outdated | more_data
  note          TEXT,                    -- reporter's text, private
  url           TEXT,                    -- reporter's link (http/https), private
  status        TEXT NOT NULL DEFAULT 'new', -- new | triaged | fixing | fixed | no_change | duplicate
  public_note   TEXT,                    -- our resolution, shown publicly
  created_at    TEXT NOT NULL,
  triaged_at    TEXT,                    -- first move out of 'new': the first response
  resolved_at   TEXT,                    -- last move into fixed / no_change / duplicate
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_reports_government ON reports(government_id, created_at DESC);
CREATE INDEX idx_reports_status ON reports(status, created_at);
CREATE INDEX idx_reports_created ON reports(created_at);

-- Every status change, so response times stay measurable after a report is reopened or re-resolved.
CREATE TABLE report_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id   INTEGER NOT NULL REFERENCES reports(id),
  at          TEXT NOT NULL,
  from_status TEXT,                      -- NULL for the filing itself
  to_status   TEXT NOT NULL,
  public_note TEXT                       -- the public note set with this change, if any
);
CREATE INDEX idx_report_events_report ON report_events(report_id, id);
