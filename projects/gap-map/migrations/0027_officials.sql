-- 0027_officials.sql — local officials roster (task odw-officials-roster-plan). Additive only.
-- A person in one government. Never shared across governments (README "Matching").
CREATE TABLE officials (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  government_id  TEXT NOT NULL REFERENCES governments(id),
  display_name   TEXT NOT NULL,   -- the best-sourced spelling
  name_key       TEXT NOT NULL,   -- normalized name (README "Matching" step 2)
  status         TEXT NOT NULL,   -- observed | verified | retired (code-owned vocabulary)
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_officials_gov_name ON officials(government_id, name_key);

-- A vendor's id for that person (Legistar PersonId), per client and government.
CREATE TABLE official_vendor_ids (
  official_id       INTEGER NOT NULL REFERENCES officials(id),
  government_id     TEXT NOT NULL REFERENCES governments(id),
  platform          TEXT NOT NULL,   -- legistar
  tenant            TEXT NOT NULL,   -- the Legistar client
  vendor_person_id  TEXT NOT NULL,
  snapshot_id       INTEGER NOT NULL REFERENCES source_snapshots(id),
  UNIQUE (government_id, platform, tenant, vendor_person_id)
);
CREATE INDEX idx_official_vendor_ids_official ON official_vendor_ids(official_id);

-- How a roll-call name links to a person: one row per (government, platform, tenant, name), so
-- agenda_item_votes needs no new column.
CREATE TABLE official_vote_names (
  government_id  TEXT NOT NULL REFERENCES governments(id),
  platform       TEXT NOT NULL,
  tenant         TEXT NOT NULL,
  person_name    TEXT NOT NULL,   -- exactly as agenda_item_votes.person_name
  official_id    INTEGER REFERENCES officials(id), -- NULL = not a person, or in review
  match_rule     TEXT NOT NULL,   -- vendor_id | exact_name | reviewed | not_a_person | review
  updated_at     TEXT NOT NULL,
  UNIQUE (government_id, platform, tenant, person_name)
);
CREATE INDEX idx_official_vote_names_official ON official_vote_names(official_id);
-- agenda_item_votes' only index starts with agenda_item_id; this finds a name's votes.
CREATE INDEX idx_agenda_item_votes_person ON agenda_item_votes(person_name);

-- A seat held: office, body, term, and the source that states it.
CREATE TABLE official_terms (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  official_id       INTEGER NOT NULL REFERENCES officials(id),
  government_id     TEXT NOT NULL REFERENCES governments(id),
  body              TEXT,           -- as the source names it
  body_kind         TEXT,           -- governing | committee | appointed (README "Bodies")
  office_title      TEXT,           -- "Council Member", "Mayor", "Supervisor, District 3"
  district          TEXT,
  party             TEXT,           -- only where the source prints it
  start_date        TEXT,           -- YYYY-MM-DD as stated; NULL = not stated
  end_date          TEXT,           -- as stated; NULL = not stated (never inferred)
  source            TEXT NOT NULL,  -- legistar_officerecords | roster_page | election_results
                                    -- | votes
  source_url        TEXT,
  snapshot_id       INTEGER REFERENCES source_snapshots(id), -- NULL only for source = votes, whose
                                    -- evidence is each vote row's own snapshot_id, reached through
                                    -- official_vote_names
  first_vote_date   TEXT,           -- source = votes: the observed span
  last_vote_date    TEXT,
  verified_at       TEXT,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_official_terms_gov ON official_terms(government_id, body_kind);
CREATE INDEX idx_official_terms_official ON official_terms(official_id);
