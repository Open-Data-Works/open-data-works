-- Meetings index v1 (approved by the user 2026-11-26, docs/decisions.md): public meetings of each
-- government, read from the meeting platforms its website links (Legistar, CivicClerk, CivicPlus
-- AgendaCenter). Metadata and links only: no agenda or minutes text is stored in D1 or served.
-- Lane B's range (0020-0029); lane B is the only writer of these two tables. They link to layer 0
-- (governments), layer 1 (website_candidates) and layer 2 (essential_locations) by key only.
-- Vocabularies are code-owned (MEETING_PLATFORMS, MEETING_SOURCE_STATUSES in
-- core/src/meetings.ts), no CHECKs.

-- One row per (government, platform, tenant): where we read that government's meetings, and the
-- meetings location (layer 2) that told us so.
CREATE TABLE meeting_sources (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id         TEXT NOT NULL REFERENCES governments(id),
  website_candidate_id  INTEGER NOT NULL REFERENCES website_candidates(id),
  essential_location_id INTEGER REFERENCES essential_locations(id),
  platform              TEXT NOT NULL,  -- legistar | civicclerk | agendacenter
  tenant                TEXT NOT NULL,  -- Legistar client, CivicClerk tenant, or AgendaCenter origin
  portal_url            TEXT NOT NULL,  -- the meetings page the location named
  status                TEXT NOT NULL DEFAULT 'active', -- active | failing | shared
  last_fetched_at       TEXT,
  last_outcome          TEXT,           -- the last load's flow_runs status
  created_at            TEXT NOT NULL,
  UNIQUE (government_id, platform, tenant)
);
CREATE INDEX idx_meeting_sources_platform ON meeting_sources(platform, last_fetched_at);

-- One row per meeting a platform lists. Re-reading a platform updates the row in place and moves
-- snapshot_id to the raw response the current values came from (source_snapshots, R2).
-- Dates and times are the meeting's local wall time as the platform shows it (no time zone:
-- Legistar gives none, CivicClerk labels local times with "Z").
CREATE TABLE meetings (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_source_id     INTEGER NOT NULL REFERENCES meeting_sources(id),
  government_id         TEXT NOT NULL REFERENCES governments(id),
  platform              TEXT NOT NULL,
  vendor_event_id       TEXT NOT NULL,  -- the platform's id for the meeting
  body                  TEXT,           -- board, council or committee
  title                 TEXT,
  meeting_date          TEXT NOT NULL,  -- YYYY-MM-DD, local
  meeting_time          TEXT,           -- HH:MM, local, when the platform gives one
  cancelled             INTEGER NOT NULL DEFAULT 0,
  agenda_url            TEXT,
  minutes_url           TEXT,           -- as the platform labels it
  video_url             TEXT,
  detail_url            TEXT,           -- the platform's page for the meeting
  vendor_last_modified  TEXT,
  snapshot_id           INTEGER NOT NULL REFERENCES source_snapshots(id),
  first_seen_at         TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  UNIQUE (meeting_source_id, vendor_event_id)
);
CREATE INDEX idx_meetings_gov_date ON meetings(government_id, meeting_date DESC);
