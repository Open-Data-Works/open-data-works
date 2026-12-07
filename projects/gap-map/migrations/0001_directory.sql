-- Civic directory schema (reset 2026-10-07, Goal 1: the government website directory).
-- Applied to the NEW D1 database `civic-directory`. The pre-reset database `gapmap-db` is
-- kept untouched until 2026-11-07 as an archive; nothing here reads from it.
--
-- Design rules
-- * Every fact traces to a source: raw downloads are stored byte-for-byte in R2 and
--   registered in source_snapshots; shaped src_* tables carry the snapshot they came from.
-- * Nothing is written to governments.website_url without a verified candidate row
--   explaining where it came from and what proved it.
-- * Vocabularies (status, source, verdict) are owned by code and guarded by tests, not by
--   CHECK constraints, so adding a value never needs a migration.

-- One row per raw file downloaded from an upstream source and stored in R2.
CREATE TABLE source_snapshots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  source      TEXT NOT NULL,       -- census_gus | cisa_dotgov | wikidata | ...
  source_url  TEXT NOT NULL,       -- exactly where it was downloaded from
  r2_key      TEXT NOT NULL UNIQUE,-- sources/<source>/<YYYY-MM-DD>/<file> in bucket civic-sources
  sha256      TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  fetched_at  TEXT NOT NULL,
  row_count   INTEGER,             -- rows parsed into the matching src_* table, if any
  note        TEXT
);
CREATE INDEX idx_source_snapshots_source ON source_snapshots(source, fetched_at DESC);

-- The denominator: every general-purpose government (county, municipal, township) in the
-- Census of Governments. Census fields are stored as published and never hand-edited.
CREATE TABLE governments (
  id                    TEXT PRIMARY KEY,   -- Census unit id (PID6)
  name                  TEXT NOT NULL,
  gov_type              TEXT NOT NULL,      -- county | municipal | township
  state                 TEXT NOT NULL,      -- USPS code
  fips_state            TEXT,
  fips_county           TEXT,
  fips_place            TEXT,
  county_name           TEXT,
  population            INTEGER,
  census_website        TEXT,               -- the Census WEB_ADDRESS value, as published
  snapshot_id           INTEGER NOT NULL REFERENCES source_snapshots(id),
  -- Layer 1 result: the website we stand behind (set only from an accepted candidate).
  website_url           TEXT,
  website_status        TEXT NOT NULL DEFAULT 'unresolved', -- unresolved | found | none_found | confirmed_none
  website_candidate_id  INTEGER,
  website_checked_at    TEXT,
  updated_at            TEXT NOT NULL
);
CREATE INDEX idx_governments_state ON governments(state);
CREATE INDEX idx_governments_status ON governments(website_status, population DESC);
CREATE INDEX idx_governments_population ON governments(population DESC);

-- Shaped mirror of CISA's .gov domain registry (dotgov-data current-full.csv).
CREATE TABLE src_cisa_dotgov (
  snapshot_id      INTEGER NOT NULL REFERENCES source_snapshots(id),
  domain           TEXT NOT NULL,
  domain_type      TEXT,
  organization     TEXT,
  suborganization  TEXT,
  city             TEXT,
  state            TEXT,
  PRIMARY KEY (snapshot_id, domain)
);
CREATE INDEX idx_src_cisa_state ON src_cisa_dotgov(state, domain_type);

-- Shaped mirror of Wikidata places/counties with an official website (P856).
CREATE TABLE src_wikidata (
  snapshot_id  INTEGER NOT NULL REFERENCES source_snapshots(id),
  qid          TEXT NOT NULL,
  label        TEXT,
  state        TEXT,
  fips         TEXT,       -- normalized: 5-digit county or 7-digit place GEOID
  website      TEXT NOT NULL,
  PRIMARY KEY (snapshot_id, qid, website)
);
CREATE INDEX idx_src_wikidata_fips ON src_wikidata(fips);

-- Every URL ever proposed as a government's website, from any source, with the result of
-- verifying it. Accepted candidates are what governments.website_url points at.
CREATE TABLE website_candidates (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id   TEXT NOT NULL REFERENCES governments(id),
  url             TEXT NOT NULL,
  source          TEXT NOT NULL,     -- census | cisa_dotgov | wikidata | guess | ai | manual
  source_ref      TEXT,              -- e.g. snapshot id, Wikidata QID, or AI session link
  found_at        TEXT NOT NULL,
  verdict         TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | rejected | unreachable
  verified_at     TEXT,
  http_status     INTEGER,
  final_url       TEXT,              -- after redirects
  page_title      TEXT,
  score           REAL,              -- 0..1 name/state/government-word match
  reasons         TEXT,              -- JSON array of why it was accepted or rejected
  evidence_r2_key TEXT,              -- homepage HTML saved as proof, in bucket civic-sources
  UNIQUE (government_id, url)
);
CREATE INDEX idx_candidates_pending ON website_candidates(verdict, government_id);

-- Append-only log of every job run, for any flow (kept from the pre-reset design).
CREATE TABLE flow_runs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  flow           TEXT NOT NULL,
  subject_id     TEXT,
  status         TEXT NOT NULL,
  method         TEXT,
  failure_stage  TEXT,
  failure_reason TEXT,
  note           TEXT,
  detail         TEXT,
  ran_at         TEXT NOT NULL
);
CREATE INDEX idx_flow_runs_subject ON flow_runs(flow, subject_id, id);
CREATE INDEX idx_flow_runs_recent ON flow_runs(ran_at);
