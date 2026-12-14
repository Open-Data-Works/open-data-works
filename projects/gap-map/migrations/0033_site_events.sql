-- Site analytics (Desk task odw-build-analytics; the principal approved this migration).
-- A small beacon in the public site posts events to POST /v1/events (core/src/site-events.ts holds
-- the rules). No cookies, no IP addresses, no user agents: a row carries a random per-tab id, a
-- coarse device class chosen by viewport width, and what the visitor did. Raw rows are kept 90 days,
-- then the daily cleanup rolls each older day into site_event_daily and deletes it.
--
-- One row per event. `type` is a value of EVENT_TYPES (view, search, filter, export, outbound,
-- report, error, frustration); the other columns are used per type:
--   page   the site path, query and hash removed, government ids folded to /g/:id
--   name   the filter / export / report / error / signal kind (a short lower-case slug)
--   value  a filter value, a state name on a government view, an outbound host
--   text   what was typed in a search, or an error message (redacted before storage)
--   n      a search's result count (0 = a zero-result search)
CREATE TABLE site_events (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,            -- ISO UTC, set by the server
  day    TEXT NOT NULL,            -- YYYY-MM-DD (UTC) of `at`
  tab    TEXT NOT NULL,            -- random per-tab id, hex; groups one visit
  device TEXT NOT NULL,            -- phone | tablet | desktop
  type   TEXT NOT NULL,
  page   TEXT,
  name   TEXT,
  value  TEXT,
  text   TEXT,
  n      INTEGER
);
CREATE INDEX idx_site_events_day_type ON site_events(day, type);
CREATE INDEX idx_site_events_tab ON site_events(tab);

-- Daily counts kept after the raw rows are deleted: one row per (day, type, name, value-bucket).
-- `visits` rows (type 'visit', name '') count distinct tabs; every other row counts events.
-- Search text and error messages are not kept in a roll-up; zero-result searches are the
-- type 'search' row with name 'zero_result'.
CREATE TABLE site_event_daily (
  day    TEXT NOT NULL,
  type   TEXT NOT NULL,
  name   TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  count  INTEGER NOT NULL,
  PRIMARY KEY (day, type, name, device)
) WITHOUT ROWID;
