-- Census Building Permits Survey (BPS): new residential units authorized by building permits.
-- One new table and one new index on governments; no existing row is changed.
--
-- Each BPS bulk file (census.gov/construction/bps, public domain) is downloaded by the api as-is,
-- stored raw in R2 (sources/census_bps/<date>/<file>) and registered in source_snapshots with
-- source = 'census_bps'; core/src/census-bps.ts parses it (scripts/load-census-bps.mjs). One row
-- per permit-issuing place (place files) or county (county files) per file, values as published:
--   period          'YYYY' for an annual file, 'YYYY-MM' for a monthly ("current month") file
--   geo_level       'place' (place files) or 'county' (county files: every permit in the county)
--   bps_id          the place file's 6-digit BPS id; the county FIPS code for county rows
--   fips_place/mcd  NULL when the file has 00000; fips_place 99990 = county unincorporated area
--   months_reported annual place files only: months the place reported monthly (0-12)
--   source_code     monthly place files only: Census's "Source Code" for how the month was obtained
--   *_1, *_2, *_3_4, *_5p   buildings, units and value ($) by structure size (1, 2, 3-4, 5+ units),
--                   including Census's imputation for places that did not report every month
--   rep_*           the reported-only figures, where the file has them (annual place files and
--                   all county files); NULL for monthly place files
--
-- government_id is set at load by FIPS within the state: the place code when the row has one
-- (never falling back to its MCD, which would credit a village's permits to its town), else the
-- MCD code (townships carry their MCD code in governments.fips_place); unincorporated-area rows,
-- rows with neither code and county-file rows join the county (governments.fips_place =
-- '99' || fips_county for every county). join_on says which key matched; NULL = no match.
CREATE TABLE src_census_bps (
  snapshot_id      INTEGER NOT NULL REFERENCES source_snapshots(id),
  period           TEXT NOT NULL,
  geo_level        TEXT NOT NULL,
  fips_state       TEXT NOT NULL,
  bps_id           TEXT NOT NULL,
  fips_county      TEXT NOT NULL,
  fips_place       TEXT,
  fips_mcd         TEXT,
  name             TEXT NOT NULL,
  population       INTEGER,
  government_id    TEXT REFERENCES governments(id),
  join_on          TEXT,
  months_reported  INTEGER,
  source_code      TEXT,
  footnote_code    TEXT,
  footnote         TEXT,
  bldgs_1          INTEGER NOT NULL,
  units_1          INTEGER NOT NULL,
  value_1          INTEGER NOT NULL,
  bldgs_2          INTEGER NOT NULL,
  units_2          INTEGER NOT NULL,
  value_2          INTEGER NOT NULL,
  bldgs_3_4        INTEGER NOT NULL,
  units_3_4        INTEGER NOT NULL,
  value_3_4        INTEGER NOT NULL,
  bldgs_5p         INTEGER NOT NULL,
  units_5p         INTEGER NOT NULL,
  value_5p         INTEGER NOT NULL,
  rep_bldgs_1      INTEGER,
  rep_units_1      INTEGER,
  rep_value_1      INTEGER,
  rep_bldgs_2      INTEGER,
  rep_units_2      INTEGER,
  rep_value_2      INTEGER,
  rep_bldgs_3_4    INTEGER,
  rep_units_3_4    INTEGER,
  rep_value_3_4    INTEGER,
  rep_bldgs_5p     INTEGER,
  rep_units_5p     INTEGER,
  rep_value_5p     INTEGER,
  PRIMARY KEY (snapshot_id, fips_state, bps_id)
);
CREATE INDEX idx_src_census_bps_government ON src_census_bps(government_id, period);

-- The FIPS join above looks up (fips_state, fips_place) once per loaded row.
CREATE INDEX idx_governments_fips ON governments(fips_state, fips_place);
