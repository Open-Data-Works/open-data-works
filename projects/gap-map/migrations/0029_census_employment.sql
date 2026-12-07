-- Census of Governments employment and payroll (Desk ruling odw-migration-0029-approved). One
-- new table; no existing table or row is changed.
--
-- Shaped from the 2022 Census of Governments employment individual unit files (source
-- census_employment_2022, stored raw in R2 and registered in source_snapshots; parsed by
-- core/src/census-employment.ts). One row per county, city or township and function code
-- (`000` is the unit total). Aggregates only: headcount and March payroll, never a person.
-- Payroll is whole dollars for March (a 31-day month), as Census publishes it.
--
-- unit_id is Census's 14-character legacy unit id (= governments.census_gid) and pid6 its new
-- 6-digit unit id (= governments.id); government_id is set only when both match, NULL otherwise.
-- Each value's *_flag is the Census data flag (tech doc 2.4; EMPLOYMENT_FLAGS in core maps each
-- to reported or imputed). NULL = the file left the flag blank.
CREATE TABLE src_census_employment (
  snapshot_id      INTEGER NOT NULL REFERENCES source_snapshots(id),
  unit_id          TEXT NOT NULL,
  pid6             TEXT NOT NULL,
  government_id    TEXT REFERENCES governments(id),
  unit_type        TEXT NOT NULL,
  name             TEXT NOT NULL,
  function_code    TEXT NOT NULL,
  ft_employees     INTEGER NOT NULL,
  ft_employees_flag TEXT,
  ft_payroll       INTEGER NOT NULL,
  ft_payroll_flag  TEXT,
  pt_employees     INTEGER NOT NULL,
  pt_employees_flag TEXT,
  pt_payroll       INTEGER NOT NULL,
  pt_payroll_flag  TEXT,
  PRIMARY KEY (snapshot_id, unit_id, function_code)
);
CREATE INDEX idx_src_census_employment_government
  ON src_census_employment(government_id, snapshot_id, function_code);
