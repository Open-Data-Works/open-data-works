-- Census of Governments finances (Desk ruling odw-agenda-finance-tables-approved: additive new
-- tables only). One new table; no existing table or row is changed.
--
-- Shaped from the 2022 State and Local Government Finances individual unit file
-- (source census_finance_2022, stored raw in R2 and registered in source_snapshots). One row per
-- county, city or township finance unit in a snapshot. Amounts are in thousands of dollars, as
-- Census publishes them; each total is a sum of Census item codes defined in
-- core/src/census-finance.ts (FINANCE_MEASURES). A total is NULL when the unit has no item
-- records at all, and 0 when it has records but none in that group (Census omits zero items).
--
-- Census caution (2022 public use files disclaimer): the unit data are inputs to state and
-- type-of-government estimates, not a reviewed per-unit series; non-respondents are imputed.
-- `imputed` = 1 when every item of the unit is Census-imputed (a non-respondent). Units with no
-- reported item at all (reported_item_count = 0) also include analyst-corrected (A) and
-- alternative-source (S) figures.
CREATE TABLE src_census_finance (
  snapshot_id                    INTEGER NOT NULL REFERENCES source_snapshots(id),
  finance_id                     TEXT NOT NULL,  -- SS T CCC PPPPPP: FIPS state, type, county, PID6
  -- governments.id, set only when the PID6, fips_state and gov_type all match; NULL = unjoined.
  government_id                  TEXT REFERENCES governments(id),
  fips_state                     TEXT NOT NULL,
  unit_type                      TEXT NOT NULL,  -- county | municipal | township
  name                           TEXT NOT NULL,  -- as Census lists it in the finance PID file
  fiscal_year_end                TEXT,           -- MMDD as published; NULL when blank
  data_year                      INTEGER,        -- Census "year of data" of the unit's items
  item_count                     INTEGER NOT NULL,
  imputed_item_count             INTEGER NOT NULL, -- items flagged I (imputed)
  reported_item_count            INTEGER NOT NULL, -- items flagged R (reported by the government)
  imputed                        INTEGER NOT NULL, -- 1 = every item imputed by Census
  total_revenue                  INTEGER,
  general_revenue                INTEGER,
  taxes                          INTEGER,
  property_tax                   INTEGER,
  general_sales_tax              INTEGER,
  charges                        INTEGER,
  intergovernmental_revenue      INTEGER,
  utility_revenue                INTEGER,
  total_expenditure              INTEGER,
  current_operations             INTEGER,
  capital_outlay                 INTEGER,
  interest_on_debt               INTEGER,
  intergovernmental_expenditure  INTEGER,
  debt_outstanding               INTEGER,
  long_term_debt_outstanding     INTEGER,
  long_term_debt_issued          INTEGER,
  long_term_debt_retired         INTEGER,
  PRIMARY KEY (snapshot_id, finance_id)
);
CREATE INDEX idx_src_census_finance_government ON src_census_finance(government_id, snapshot_id);
