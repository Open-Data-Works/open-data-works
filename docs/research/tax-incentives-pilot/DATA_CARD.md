# Data card: Local tax breaks and incentive deals

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Tax abatements, PILOT and FILOT agreements, TIF and reinvestment districts, Texas Chapter 380/381 agreements, enterprise zones, revenue bonds and cash incentive grants, plus incentive and NDA policies and secrecy signals (code names, closed sessions). Deal terms read from staff reports are in `deal_terms.csv`.

**1,108 rows in 196 governments across 38 states, serving 30.2M people.** Meeting dates 2026-01-05 to 2026-12-08 (1 row is a meeting still to come on a published agenda).

| Instrument                             | Rows | Governments |
| -------------------------------------- | ---: | ----------: |
| TIF or reinvestment district           |  544 |          94 |
| Grant or incentive agreement           |  164 |          59 |
| Tax abatement                          |  127 |          43 |
| Texas Chapter 380/381 agreement        |   71 |          14 |
| PILOT / FILOT (payment in lieu of tax) |   65 |          27 |
| Community Reinvestment Area exemption  |   44 |          12 |
| Enterprise zone                        |   33 |          15 |
| Not stated                             |   30 |          19 |
| Revenue bonds                          |   26 |          10 |
| New Markets Tax Credit                 |    4 |           1 |

Source platforms: civicclerk 577, legistar 531 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| TX    |  286 |          38 |     9,459,768 |
| WI    |  189 |          12 |     1,364,730 |
| MO    |  105 |           7 |       831,842 |
| OH    |   77 |          14 |       921,494 |
| MI    |   76 |          12 |     1,388,351 |
| MN    |   60 |          14 |       906,032 |
| IL    |   58 |          14 |     1,568,261 |
| SD    |   28 |           3 |        51,566 |
| NC    |   27 |           8 |       937,212 |
| FL    |   26 |          12 |     2,691,783 |
| NJ    |   22 |           3 |       425,482 |
| SC    |   18 |           2 |       426,136 |
| IN    |   17 |           2 |       151,801 |
| IA    |   16 |           3 |       243,140 |
| CO    |   12 |           7 |     1,385,338 |
| AL    |    9 |           2 |       255,912 |
| KS    |    8 |           1 |       154,545 |
| MA    |    8 |           4 |       838,675 |
| VA    |    8 |           3 |       209,058 |
| CA    |    7 |           5 |     1,386,939 |
| MD    |    7 |           2 |        40,143 |
| MS    |    5 |           4 |       118,874 |
| TN    |    5 |           3 |       106,528 |
| AR    |    4 |           2 |       174,554 |
| ME    |    4 |           2 |        28,291 |
| UT    |    4 |           2 |       109,075 |
| OK    |    3 |           3 |       831,880 |
| OR    |    3 |           2 |        37,049 |
| VT    |    3 |           1 |        44,781 |
| AZ    |    2 |           1 |         7,375 |
| CT    |    2 |           1 |        60,923 |
| NM    |    2 |           1 |        68,537 |
| NY    |    2 |           1 |       276,807 |
| AK    |    1 |           1 |       110,686 |
| GA    |    1 |           1 |       156,762 |
| LA    |    1 |           1 |       128,369 |
| NV    |    1 |           1 |     2,292,476 |
| PA    |    1 |           1 |        18,630 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the record** (`quote_check`): snapshot_exact 955, snapshot_exact agenda_pdf_exact 99, snapshot_exact legistar_live_exact 32, snapshot_exact civicclerk_live_exact 20, snapshot_exact agenda_pdf_fuzzy 2.
- **Outcome:** 594 of 1108 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Counts reflect where agendas are loaded, not where incentives are most common; Texas leads partly because its incentives have distinctive names.
- Agenda titles rarely state jobs, amounts or recipients; `deal_terms.csv` adds what staff reports say, but Legistar attachment files were not read (robots.txt).
- Figures are caps, estimates and awards of different kinds; do not add them up.
- Many rows show no outcome yet.

## Update plan

The README proposes running the same query weekly as an alert feed as more governments' agendas load. Not scheduled yet.

## How to cite

> Open Data Works, "Local tax breaks and incentive deals" pilot evidence file, 2026-12-03, docs/research/tax-incentives-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`ti-0001` to `ti-1108`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/ti-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. City of El Paso, TX, 2026-11-24: a Chapter 380 agreement with WNC USA Corporation; the item states $254,661,748. Outcome: passed. Row [`ti-0201`](https://elpasotexas.legistar.com/gateway.aspx?M=L&ID=16801).
2. City of Kansas City, MO, 2026-10-08: revenue bonds of up to $537,000,000.00, outcome passed. "Sponsor: Mayor Quinton Lucas COMMITTEE SUBSTITUTE Authorizing the issuance of revenue bonds by the Missouri Development Finance Board in one or more series to finance not to exceed $537,000,000.00 of…" Row [`ti-0090`](https://kansascity.legistar.com/gateway.aspx?M=L&ID=51103).
3. County of York, SC, 2026-10-19: a fee-in-lieu-of-tax agreement with a party named only as PROJECT UTOPIA, vote 7-0. Row [`ti-0146`](https://yorkcosc.portal.civicclerk.com/event/1573/files).
