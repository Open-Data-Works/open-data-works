# Opioid settlement money in local meetings: pilot summary (2026)

What local governments did with national opioid settlement money in 2026, read from their own agenda records. Every number below is computed by `summary.py` from [`evidence.csv`](evidence.csv); each row there links the official record and the stored copy it was confirmed against. Method and limits: [`README.md`](README.md).

## At a glance

- **512 decisions** in **171 governments** across **32 states** (39,222,311 people), from the agenda items of the 561 governments whose 2026 agendas ODW has loaded (577,029 live items after the January-September 2026 backfill; re-run 2026-12-03).
- **Coverage is uneven in time.** The first pass read an index where most governments had items only from October; the re-run reads it after the January-September 2026 backfill. Counts by month or by government still partly reflect what each platform publishes and what was loaded.
- **243 spending decisions**: appropriations, contracts, grants and budget transfers. 143 state an amount; together they state $208,054,112. One item is $126,367,487 (County Of Clark, NV, os-0140); without it, $81,686,625.
- **120 decisions to join a settlement.** 34 were about the 2026 Albertsons settlement (32 governments) and 65 about the six regional "remnant" distributors.
- **41 spending plans, programs or rules** for the money, 35 advisory-committee actions, 28 applications for or acceptances of settlement-funded grants, 31 reports, 13 closed sessions on the litigation, 1 temporary cash transfer out of a settlement fund.
- **Named recipients** appear in 52 rows' official text (41 distinct names). **243** rows record a passed outcome; **82** have a per-member roll call.
- **Mixed funding is common.** 26 contracts state a settlement share; of their $29,722,452 in stated value, the stated shares come to $15,074,147.
- **State channels.** 34 rows move money through a state settlement body (Virginia's Opioid Abatement Authority, Texas's Opioid Abatement Fund Council, Georgia's GOCAT, Oklahoma's Attorney General grants, Wisconsin DHS), not straight from the local share.

## By state

| State | Governments | Decisions | Joined a settlement | Spending decisions | Amount stated in spending decisions |
| ----- | ----------: | --------: | ------------------: | -----------------: | ----------------------------------: |
| CA    |          24 |        61 |                   7 |                 47 |                         $34,747,681 |
| FL    |          13 |        52 |                  15 |                 21 |                          $1,869,459 |
| MI    |          13 |        52 |                   5 |                 21 |                          $2,709,719 |
| NC    |          13 |        42 |                   8 |                 20 |                          $4,879,964 |
| VA    |           9 |        42 |                  15 |                 23 |                          $3,990,414 |
| WI    |          13 |        38 |                   7 |                 14 |                          $9,050,093 |
| OK    |           2 |        33 |                   2 |                 22 |                          $8,326,783 |
| TX    |          17 |        27 |                  16 |                  3 |                          $2,419,465 |
| CO    |           6 |        22 |                   7 |                  8 |                          $3,310,527 |
| WA    |           6 |        13 |                   4 |                  5 |                            $349,346 |
| NY    |           4 |        12 |                   3 |                  6 |                                   - |
| OH    |           5 |        12 |                   1 |                 10 |                            $479,260 |
| AL    |           3 |        11 |                   4 |                  3 |                                   - |
| NJ    |           3 |        10 |                   1 |                  7 |                          $3,627,614 |
| NV    |           2 |        10 |                   3 |                  5 |                        $131,838,169 |
| GA    |           6 |         9 |                   5 |                  1 |                             $69,680 |
| IL    |           4 |         9 |                   2 |                  6 |                             $10,000 |
| MN    |           2 |         8 |                   0 |                  2 |                            $125,000 |
| AZ    |           3 |         6 |                   3 |                  3 |                            $116,941 |
| IA    |           1 |         6 |                   2 |                  2 |                                   - |
| AK    |           3 |         5 |                   1 |                  1 |                                   - |
| DE    |           1 |         5 |                   0 |                  5 |                                   - |
| KS    |           3 |         5 |                   0 |                  4 |                                   - |
| ME    |           2 |         4 |                   0 |                  2 |                                   - |
| IN    |           2 |         3 |                   3 |                  0 |                                   - |
| MD    |           3 |         3 |                   1 |                  1 |                                   - |
| SC    |           2 |         3 |                   1 |                  0 |                                   - |
| TN    |           2 |         3 |                   1 |                  0 |                                   - |
| MA    |           1 |         2 |                   1 |                  0 |                                   - |
| MS    |           1 |         2 |                   2 |                  0 |                                   - |
| CT    |           1 |         1 |                   0 |                  0 |                                   - |
| LA    |           1 |         1 |                   0 |                  1 |                            $134,000 |

## Patterns in the records

- **A few governments account for most rows:** County Of Oklahoma 32; County Of Contra Costa 25; County Of Genesee 24; City Of Richmond 17; County Of Marion 15. They put each contract or appropriation on the agenda as its own item, so their spending is visible line by line; others approve a plan once. Full-year coverage also favours them.
- **Albertsons sign-ups:** 34 participation items naming Albertsons, dated from 2026-03-17 to 2026-12-01; 33 fall in October-December. The re-run, which added January-September agendas, found 0 more. Sign-ups to the six remnant distributors' settlement: 65, dated 2026-03-16 to 2026-06-09.
- **Spending goes to treatment and recovery providers, courts and jails, schools and youth programs, and first responders,** in the items' own words; see `recipient_stated` and `quote`.
- **Oversight rules on the agenda:** Dane Co WI took up requirements that recipients disclose other funding and report twice a year; Washoe Co NV took up a public-benefit recapture policy and an internal-audit memo on reviewing sub-award grantees. Check each row's `outcome` for what passed.

## Checked against the states' own tables (NC, VA)

- **84 decisions** in North Carolina and Virginia were set beside the state's published allocation, payment and grant tables (`state_crosscheck.csv`).
- **12 state a dollar amount that can be set against a state figure:** 8 equal a state figure exactly, 2 equal it after rounding to whole dollars, 1 differs and 1 has no equal figure. 11 City Of Richmond; 1 County Of James City.
  - os-0208 Richmond VA, 2026-01-12: accepts $5,077.23; the state lists $12,789 (OAA award list, Richmond City's line for Hanover County's Project Recover (total awards since 2023)) and no $5,077.23.
  - os-0220 Richmond VA, 2026-06-22: accepts $611,807.50; the state's estimates of Richmond's direct distributions are FY 2022 $171,803.28, FY 2023 $1,087,608.43, FY 2024 $1,341,299.50, FY 2025 $568,334.54, FY 2026 $1,164,547.84, FY 2027 $614,405.67, none equal to it.
- 6 more name a project the state lists; 39 are spending decisions whose government is in the state's allocation table but which no state table itemises; 24 are sign-ups to new settlements or closed sessions on the litigation, which state tables do not record; 3 spend a locality's direct distributions, which no readable VA table shows.
- **What could not be read:** North Carolina's local spending dashboard (Tableau) and report library, Virginia's grants dashboard, and California's expenditure-report pages all refused our crawler or need a login; walls were recorded, not worked around (`state_sources.csv`).
- **Attachments of the 11 CivicClerk items** set aside as "source not stated": 3 items' attachments say the money is settlement money, 2 name a federal grant (HRSA RCORP), 2 say nothing about it, 4 have no attachment (`attachments_check.csv`). Not moved into `evidence.csv`; the other 37 are Legistar items, whose attachment files robots.txt disallows.

## How sure we are

- All 512 quotes were found word for word in the stored platform answer the item was loaded from (sha256 re-checked). The stored answers are in R2 and `source_snapshots`. 17 quotes named private people (committee applicants and members, plaintiffs, a nonprofit's staff); those names were removed after the check.
- 76 of the first pass's 183 source files were fetched again from the platform on 2026-12-03: 24 byte-identical, 52 changed only in request-time fields with every quote still present, 0 missing.
- Re-run rows (os-0247 on): a seeded random 24 of their 226 source files fetched again on 2026-12-03: 9 byte-identical (Legistar), 15 with every quote still present (CivicClerk answers stamp the request time), 0 missing.
- 166 candidate decisions were set aside, most because the record says "opioid" but not where the money comes from (see `excluded.csv`; for the re-run, `rerun_triage.csv`).
- Amounts are as each item states them: a contract's total, not money paid. Not audited.
