-- Governments that no longer exist: dissolved, merged or incorporated into another since the
-- Census of Governments listed them (Baldwin Township, MN became the City of Baldwin in 2024;
-- Franklin, Union and Needham townships, IN merged into Franklin-Union-Needham Township in
-- 2022). One row per government, with the source that says so; recording one sets
-- governments.is_active = 0, so it leaves the coverage denominators and the work queues, and a
-- Census reload keeps it inactive (core/src/governments.ts). User decision 2026-10-12.
CREATE TABLE government_dissolutions (
  government_id  TEXT PRIMARY KEY REFERENCES governments(id),
  successor_id   TEXT REFERENCES governments(id),  -- the successor, when it is in the directory
  successor_name TEXT NOT NULL,                    -- "City of Baldwin", "Franklin-Union-Needham Township"
  effective_date TEXT NOT NULL,                    -- YYYY-MM-DD (or YYYY-MM / YYYY when only that is known)
  source_url     TEXT NOT NULL,                    -- a state record, statute, court order or news report
  source_ref     TEXT NOT NULL,                    -- snapshot:<id> of the stored request
  recorded_at    TEXT NOT NULL,
  note           TEXT
);
