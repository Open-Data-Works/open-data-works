-- Meetings index depth trial (docs/adr/0026-meetings-index-depth-trial.md). Additive only: four new
-- tables beside 0020's meeting_sources and meetings, which stay as they are (Desk ruling
-- odw-meetings-tables-approved, 2026-12-01). Lane B's range (0020-0029). Every row points at the
-- raw file it came from (snapshot_id -> source_snapshots, .claude/rules/sources.md). Vocabularies
-- are code-owned in core/src/meetings.ts (MEETING_DOCUMENT_KINDS, MEETING_TYPES,
-- MEETING_CHECK_VERDICTS), no CHECKs, as in 0020.

-- Every document a platform lists for a meeting (agenda, packet, minutes, video, ...). v1 keeps one
-- agenda/minutes/video link on `meetings`; platforms list more. Links only, never document text.
CREATE TABLE meeting_documents (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id    INTEGER NOT NULL REFERENCES meetings(id),
  kind          TEXT NOT NULL,      -- agenda | packet | minutes | video | audio | notice | other
  label         TEXT,               -- as the platform shows it ("Agenda (PDF)")
  url           TEXT NOT NULL,
  format        TEXT,               -- pdf | html | video | ... when the platform says
  snapshot_id   INTEGER NOT NULL REFERENCES source_snapshots(id),
  first_seen_at TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (meeting_id, url)
);
CREATE INDEX idx_meeting_documents_kind ON meeting_documents(kind, meeting_id);

-- Per-meeting facts v1 does not keep, and whether the platform still lists the meeting.
-- One row per meeting; absent row = not yet read under the new loader.
CREATE TABLE meeting_details (
  meeting_id              INTEGER PRIMARY KEY REFERENCES meetings(id),
  meeting_type            TEXT,    -- regular | special | work_session | hearing | other
  location                TEXT,    -- as the platform gives it
  last_seen_at            TEXT NOT NULL,  -- last load whose listing included the meeting
  last_seen_snapshot_id   INTEGER NOT NULL REFERENCES source_snapshots(id),
  withdrawn_at            TEXT,    -- a complete load of its window no longer lists it
  withdrawn_snapshot_id   INTEGER REFERENCES source_snapshots(id),
  updated_at              TEXT NOT NULL
);
CREATE INDEX idx_meeting_details_withdrawn ON meeting_details(withdrawn_at);

-- Meetings read from a government's own (self-hosted) meetings page by the generic extractor.
-- Kept apart from `meetings` until the extractor passes the accuracy bar: these rows are not
-- published and never feed v1 tables. The page is the layer-2 confirmed location's stored copy.
CREATE TABLE page_meeting_extractions (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id         TEXT NOT NULL REFERENCES governments(id),
  essential_location_id INTEGER NOT NULL REFERENCES essential_locations(id),
  page_url              TEXT NOT NULL,
  snapshot_id           INTEGER NOT NULL REFERENCES source_snapshots(id),
  extractor_version     TEXT NOT NULL,   -- e.g. page-v1; re-runs add rows under a new version
  meeting_date          TEXT NOT NULL,   -- YYYY-MM-DD, local
  meeting_time          TEXT,
  body                  TEXT,
  title                 TEXT,            -- the link text the date came from
  agenda_url            TEXT,
  minutes_url           TEXT,
  video_url             TEXT,
  date_source           TEXT NOT NULL,   -- link_text | file_name | heading
  confidence            REAL,            -- 0..1, the extractor's own score
  created_at            TEXT NOT NULL
);
-- One row per (location, version, date, links). An expression index, not a table UNIQUE: SQLite
-- treats NULLs as distinct, so a meeting with no agenda or minutes link would repeat on every run.
CREATE UNIQUE INDEX idx_page_meeting_extractions_key ON page_meeting_extractions(
  essential_location_id, extractor_version, meeting_date,
  COALESCE(agenda_url, ''), COALESCE(minutes_url, ''));
CREATE INDEX idx_page_meeting_extractions_gov
  ON page_meeting_extractions(government_id, meeting_date DESC);

-- The trial's hand checks: one row per sampled meeting, so accuracy is a query, not a note.
-- Exactly one of meeting_id / extraction_id is set.
CREATE TABLE meeting_checks (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  sample               TEXT NOT NULL,   -- e.g. trial-2026-12-seed20261201
  meeting_id           INTEGER REFERENCES meetings(id),
  extraction_id        INTEGER REFERENCES page_meeting_extractions(id),
  checked_url          TEXT NOT NULL,   -- the official page the checker read
  evidence_snapshot_id INTEGER REFERENCES source_snapshots(id), -- that page, stored raw
  date_ok              INTEGER,         -- 1 / 0 / NULL = could not tell
  time_ok              INTEGER,
  body_ok              INTEGER,
  agenda_ok            INTEGER,
  verdict              TEXT NOT NULL,   -- correct | wrong | dead | unclear
  note                 TEXT,
  checked_by           TEXT NOT NULL,   -- session id
  checked_at           TEXT NOT NULL
);
CREATE INDEX idx_meeting_checks_sample ON meeting_checks(sample, verdict);
