-- EPA drinking water systems (Desk task odw-water-systems-join). One new table; no existing
-- table or row is changed.
--
-- Shaped from EPA ECHO's SDWA bulk download (source epa_sdwa, stored raw in R2 and registered in
-- source_snapshots; core/src/epa-water.ts). One row per ACTIVE COMMUNITY water system in a
-- snapshot. Violation and lead figures are per-system aggregates computed from the snapshot's
-- violations and lead-and-copper sample files, not copies of those files. Contact people
-- (admin names, emails, phone numbers) are never stored.
--
-- government_id is set only when EPA lists a local-government or public/private owner and
-- exactly one general-purpose government is named by the system's name, sits in a county the
-- system serves, and fits its service population; otherwise it is NULL and match_reason says why.
-- EPA does not name the owning body, so a join means "a local system named for and inside this
-- government", strong evidence of ownership but not proof (owner_type M may be privately run).
-- Vocabularies are owned by code and tested.
CREATE TABLE src_epa_water_systems (
  snapshot_id              INTEGER NOT NULL REFERENCES source_snapshots(id),
  pwsid                    TEXT NOT NULL,  -- EPA public water system id (SS + 7)
  name                     TEXT NOT NULL,  -- PWS_NAME as published
  state                    TEXT NOT NULL,  -- USPS code (PWSID prefix, else STATE_CODE); EPA region no. for 21 tribal systems
  owner_type               TEXT NOT NULL,  -- EPA OWNER_TYPE_CODE: L M P S F N ('' = blank)
  population_served        INTEGER,
  service_connections      INTEGER,
  source_water             TEXT,           -- GW | SW | GU | GWP | SWP | GUP
  is_wholesaler            INTEGER NOT NULL,
  counties_served          TEXT,           -- county FIPS (CCC) within the state, comma separated
  cities_served            TEXT,           -- CITY_SERVED names, ' | ' separated
  violations_5y            INTEGER NOT NULL, -- distinct violations, compliance period began in 5 years
  health_violations_5y     INTEGER NOT NULL, -- of those, health-based
  open_health_violations   INTEGER NOT NULL, -- health-based, status Unaddressed or Addressed
  lead_copper_violations_5y INTEGER NOT NULL, -- Lead and Copper Rule (350), 5 years
  last_health_violation    TEXT,           -- YYYY-MM-DD, compliance period begin, any year
  lead_90th_mg_l           REAL,           -- newest 90th-percentile lead result (PB90), mg/L
  lead_90th_date           TEXT,           -- YYYY-MM-DD, that sample period's end
  lead_exceedances_5y      INTEGER NOT NULL, -- PB90 results above 0.015 mg/L, 5 years
  government_id            TEXT REFERENCES governments(id),
  match_method             TEXT,           -- how a joined row was matched; NULL when unjoined
  match_reason             TEXT NOT NULL,  -- 'matched' or why not (core: WATER_MATCH_REASONS)
  PRIMARY KEY (snapshot_id, pwsid)
);
CREATE INDEX idx_src_epa_water_systems_government ON src_epa_water_systems(government_id, snapshot_id);
