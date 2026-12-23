# Data card: Data centers in local government records

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`datacenter_evidence.csv`](datacenter_evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Local government actions on data centers: moratoria proposed or adopted, zoning rules, named projects (approved, rejected, withdrawn or in progress), and secrecy signals such as code names, closed sessions and NDAs. Each row is one agenda, minutes or Legistar item.

**298 rows in 217 governments across 39 states, serving 39.5M people.** Meeting dates 2024-12-17 to 2026-12-09 (2 rows are meetings still to come on a published agenda).

| Kind of action                              | Rows | Governments |
| ------------------------------------------- | ---: | ----------: |
| Zoning or siting rules                      |   93 |          91 |
| Moratorium on the agenda or proposed        |   65 |          65 |
| Moratorium adopted or extended              |   45 |          45 |
| Named project, still in progress            |   42 |          36 |
| Discussed or mentioned, no action on a rule |   32 |          32 |
| Named project approved                      |   11 |          10 |
| Secrecy signal (code name, closed session)  |    5 |           4 |
| Rule on NDAs                                |    3 |           3 |
| Named project withdrawn                     |    1 |           1 |
| Named project rejected                      |    1 |           1 |

Source platforms: civicclerk 199, legistar 97, escribe 2 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| TX    |   41 |          27 |     8,589,082 |
| CA    |   27 |          19 |     3,768,975 |
| FL    |   24 |          16 |     2,930,870 |
| MI    |   22 |          17 |     1,401,850 |
| CO    |   17 |          13 |     2,649,360 |
| WI    |   17 |          14 |     2,992,014 |
| GA    |   15 |           9 |     1,148,036 |
| IL    |   12 |          10 |     1,666,013 |
| MN    |   12 |           9 |       588,851 |
| VA    |   12 |           9 |       885,028 |
| NC    |   10 |           8 |     1,957,379 |
| MO    |    9 |           5 |     1,420,280 |
| OH    |    9 |           8 |       783,079 |
| IA    |    7 |           3 |       264,362 |
| WA    |    7 |           4 |       585,269 |
| NY    |    6 |           5 |       980,325 |
| SC    |    5 |           2 |       388,931 |
| TN    |    5 |           4 |       275,685 |
| AK    |    4 |           3 |       214,686 |
| MA    |    4 |           3 |       727,073 |
| MS    |    4 |           4 |        98,192 |
| NJ    |    4 |           4 |       424,701 |
| CT    |    3 |           2 |        69,149 |
| PA    |    3 |           2 |       144,574 |
| AL    |    2 |           2 |       251,565 |
| KS    |    2 |           2 |       226,753 |
| KY    |    2 |           1 |       777,874 |
| OR    |    2 |           1 |        26,089 |
| AR    |    1 |           1 |        95,230 |
| AZ    |    1 |           1 |         7,375 |
| DE    |    1 |           1 |       571,708 |
| ID    |    1 |           1 |           691 |
| IN    |    1 |           1 |        23,761 |
| LA    |    1 |           1 |       128,369 |
| ND    |    1 |           1 |        24,447 |
| NV    |    1 |           1 |     2,292,476 |
| OK    |    1 |           1 |        16,842 |
| UT    |    1 |           1 |         5,526 |
| WV    |    1 |           1 |        48,018 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the record** (`quote_check`): exact 172, exact_snapshot 115, ocr 4, exact_fields 4, civicclerk_text 3.
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Only meeting portals on Legistar and CivicClerk were searched, plus eScribe through the 2026 meeting index in the re-run. Smaller towns, AgendaCenter and self-hosted sites are missing, so the file leans to larger places.
- Deals named only by a company or a code name are found only when that name is on our list (`company_names.csv`).
- CivicClerk search returns a capped number of hits per term, so busy portals are cut off.
- An item on an agenda may not have been adopted; minutes were not read for every item.
- Residents' comments and requests are left out.

## Update plan

The README proposes a weekly run over the API governments as an alert feed of new data-center items. Not scheduled yet; today the file changes only when the pilot is re-run by hand.

## How to cite

> Open Data Works, "Data centers in local government records" pilot evidence file, 2026-12-03, docs/research/datacenter-pilot/datacenter_evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`dc-0001` to `dc-0326`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/dc-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Coweta, GA, 2026-04-07: 'Project Sail': REZ 24-19 rezoning 829 acres for a data center campus (max 9 buildings), Atlas Development / Prologis. The record reads: "The Board voted to rezone 829.41± acres ... as requested by Atlas Development, LLC for a data center campus ... shall not exceed nine (9) data center buildings" Row [`dc-0065`](https://cowetacoga.portal.civicclerk.com/event/1069/files).
2. County of Brazoria, TX, 2026-03-10: Creation of Reinvestment Zone 26-01 (Old Ocean Datacenter abatements) DEFEATED. Record status: Defeated. Row [`dc-0172`](https://brazoriacountytx.legistar.com/gateway.aspx?M=L&ID=4445).
3. City of Amarillo, TX, 2025-09-23: Executive session (551.071, 551.087 business prospect) on Water Supply Agreement with Fermi America; no item says 'data center'. Row [`dc-0155`](https://amarillotx.portal.civicclerk.com/event/2440/files).
