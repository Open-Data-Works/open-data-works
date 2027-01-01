# Refreshing sources

Part of the ops-admin skill. How to run a query, definitions and admin keys are in `SKILL.md`.

## Refreshing sources (maintenance)

Sources change upstream; refresh them now and then (CISA monthly is plenty). One command per
source, from an agent session with network access:

```bash
node projects/gap-map/scripts/load-source.mjs cisa_dotgov
```

It stores the raw file in R2 and registers it (skipped when the sha256 matches the latest
snapshot), then shapes it slice by slice (`POST /admin/sources/cisa_dotgov/load`) into
`src_cisa_dotgov` / `src_wikidata` and proposes candidates: CISA by unambiguous city/county
name, Wikidata by exact FIPS code (P774 place / P882 county = the Census FIPS key).
`load-source.mjs wikidata` stops: robots.txt closes the query service to us (`docs/CRAWL-POLICY.md`).
New candidates reach the verification cron automatically. `--force-load` re-shapes an unchanged
file after a matcher change. Census (`census_gus`) loads with `scripts/load_census_gus.py`.

Research archive (raw files a research pilot fetched, e.g. the data-center pilot's 209 sources):
one topic per pilot, from `RESEARCH_TOPICS` in core/src/research-archive.ts (datacenter →
source `datacenter_research`, tax_incentives → `tax_incentives_research`, surveillance_tech,
opioid_settlements, energy_siting; each `<topic>_research`, folder
`docs/research/<topic>-pilot/`). Re-fetch with `scripts/check-fetch.mjs`, then
`scripts/research-snapshots.mjs --topic TOPIC verify DIR` (sha256 vs the pilot's
`snapshots.csv` → `archive.csv`) and
`ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/research-snapshots.mjs --topic TOPIC upload DIR`
(`datacenter-snapshots.mjs` = `--topic datacenter`). Only files whose sha256 matches are stored,
via `/admin/research-archive/{begin,part,complete}` (begin takes `topic`; R2 multipart; the worker
re-hashes the stored object and refuses a mismatch). A new topic is one entry in
`RESEARCH_TOPICS` (no migration: `source_snapshots.source` has no CHECK) plus its line in the
completeness test.

Census finances (`CENSUS_FINANCE_SOURCES` in core: `census_finance_2022`, `census_finance_2024`
→ `src_census_finance`, migration 0023; one snapshot per survey year):

```bash
node projects/gap-map/scripts/load-census-finance.mjs --source census_finance_2024 --dry-run   # parse only, no key, no writes
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-finance.mjs --source census_finance_2024
```

`--source` is required. It snapshots the zip through the api, re-downloads it and stops on a
sha256 mismatch, posts validated rows in batches of 500 (the api refuses a row whose data year
is not the source's survey year), records the row count, and prints the join rate. Re-running
is safe (rows upsert per snapshot). Read the result any time with
`GET /admin/census-finance/status`: `snapshots` (each source's newest finished load with its own
join counts), `latest_year` (governments by the year their latest figures come from) and
`coverage` (by count and population, each government once with its latest year with figures),
plus Census's caution text, which must travel with any release of these numbers. A new survey
year is one `CENSUS_FINANCE_SOURCES` entry plus its `SOURCES` entry (a test checks both).

Census employment and payroll (`CENSUS_EMPLOYMENT_SOURCES` in core: `census_employment_2022` →
`src_census_employment`, migration 0029; one row per government and function code, `000` = the
government's total; aggregates only):

```bash
node projects/gap-map/scripts/load-census-employment.mjs --source census_employment_2022 --dry-run \
  [--zip PATH] [--governments CSV] [--sample 20]   # parse only, no key, no writes
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-employment.mjs --source census_employment_2022
```

The dry run prints row, unit, function-code and flag counts; `--governments` (a CSV with `id`
and `census_gid` columns) adds the offline join with a reason for every unit that does not join
(`not_in_directory`, `pid6_has_other_census_gid`, `census_gid_on_other_government`); `--sample N`
prints N rows (fixed seed) for spot checks against the raw file. The load snapshots the zip
through the api, re-downloads it and stops on a sha256 mismatch, posts validated rows in batches
of 1,000 (joined only when `governments.id` = PID6 and `governments.census_gid` = the legacy
unit id), records the row count and prints the status. Re-running is safe (rows upsert per
snapshot). `GET /admin/census-employment/status`: per snapshot `rows`, `units`, `joined_units`,
`function_codes` and `total_row_flags` (reported / imputed / unflagged share of the `000` rows
for each of the four values, from `EMPLOYMENT_FLAGS`), `coverage` of active governments by count
and population, and Census's disclaimer, which must travel with any release of these numbers.

Census Building Permits Survey (`census_bps` → `src_census_bps`, migration 0030; one snapshot
per BPS file, one row per permit-issuing place or county; public domain):

```bash
node projects/gap-map/scripts/load-census-bps.mjs --year 2025 --dry-run [--dir PATH]  # parse only
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --year 2025
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --month 2026-10
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-census-bps.mjs --file so2025a.txt --from-row 2000
```

`--year` loads the four regional annual place files and the county file; `--month` the combined
national place file (2026 on) and the county file. Per file the api downloads it from census.gov
and stores it raw (`POST /admin/census-bps/snapshot {file}`), the script re-downloads it, stops on
a sha256 mismatch, and posts validated rows in batches of 500 (`POST /admin/census-bps/upsert`).
A file already loaded and unchanged is skipped (`--force` posts it again); a stopped file resumes
with `--from-row` (the script prints the row to resume from). D1 overload (7429) comes back as a
503 and is retried with a growing pause. Join: place code, else MCD code, else (unincorporated
area, county files) the county; `join_on` says which. `GET /admin/census-bps/status?period=2025`:
per file `rows`, `joined`, `joined_by`, `units_total`; `coverage` of active governments by count
and population for that period's place files (default: newest annual); the `unmatched` place
rows with the most units. Consolidated city-counties (Nashville-Davidson, Louisville, Athens-Clarke,
Honolulu, ...) and "Balance of State" rows are the known unmatched.

Opioid settlement payments (`OPIOID_SOURCES` in core → `src_opioid_payments` per recipient,
settlement and round, or `src_opioid_state_payments` per state; migration 0031). Sources:
`opioid_mn_ag_payments`, `opioid_ny_ag_initial_payments`, `opioid_oh_distributor_payment1`
(recipients) and `opioid_dashboard_distributor_janssen`, `opioid_dashboard_teva_allergan` (state
totals). Why only these: `docs/research/opioid-settlements-pilot/RECEIVED.md`.

```bash
node projects/gap-map/scripts/load-opioid-payments.mjs --source <source> --dry-run \
  [--file PATH] [--governments JSON]   # parse only, no key, no writes
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-opioid-payments.mjs --source <source>
```

`--governments` takes a JSON array of the state's active governments (`GET
/admin/governments?state=XX`, paged) and prints every recipient that would not link. Every amount
carries `amount_kind` (`paid`, `computed_from_notice`, `projected`); only the first two are money
received. A recipient links to a government only on one exact, type-qualified name (within the
listed county for Ohio); ambiguous and unmatched recipients stay unlinked. The load reads
robots.txt, keeps the host's Crawl-delay (at least 11 s) before each GET and stops on a sha256
mismatch. `GET /admin/opioid-payments/status`: per snapshot rows, whether the load is complete,
recipients matched / ambiguous / unmatched, money by amount kind, the state snapshots, and the
recipients of complete snapshots that are not linked.
