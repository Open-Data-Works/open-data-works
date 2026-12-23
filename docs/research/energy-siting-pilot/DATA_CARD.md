# Data card: Local energy siting actions

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Local actions on siting utility-scale solar, wind, battery storage, transmission lines, substations, gas generation and pipelines: permits, zoning rules, moratoria, extensions, denials, and resolutions for or against a project.

**243 rows in 97 governments across 29 states, serving 22.7M people.** Meeting dates 2026-01-05 to 2026-12-07 (1 row is a meeting still to come on a published agenda).

| Technology                   | Rows | Governments |
| ---------------------------- | ---: | ----------: |
| Solar                        |   91 |          37 |
| Battery storage (BESS)       |   59 |          39 |
| Substations                  |   24 |          16 |
| Mixed (e.g. solar + storage) |   23 |          19 |
| Transmission lines           |   23 |          14 |
| Pipelines                    |   11 |           3 |
| Other generation             |    5 |           5 |
| Wind                         |    5 |           5 |
| Gas generation               |    2 |           1 |

Source platforms: civicclerk 167, legistar 72, escribe 4 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| NY    |   30 |          10 |     1,406,256 |
| MD    |   20 |           1 |        19,270 |
| TX    |   19 |           8 |     2,726,182 |
| CO    |   18 |           4 |     1,225,173 |
| CA    |   17 |          11 |     5,444,708 |
| NV    |   15 |           2 |     2,785,868 |
| VA    |   15 |           5 |       582,203 |
| IL    |   13 |           4 |     1,571,321 |
| MN    |   11 |           8 |       393,366 |
| FL    |   10 |           4 |       870,399 |
| NM    |    9 |           2 |       100,425 |
| GA    |    7 |           3 |       165,716 |
| IA    |    7 |           1 |       228,939 |
| MO    |    7 |           4 |     1,454,890 |
| TN    |    7 |           2 |       213,789 |
| WI    |    7 |           5 |       966,174 |
| WA    |    5 |           3 |       261,961 |
| KS    |    4 |           2 |       226,753 |
| ID    |    3 |           1 |        12,267 |
| MA    |    3 |           3 |       107,446 |
| MI    |    3 |           3 |       730,876 |
| NC    |    3 |           3 |       341,351 |
| AK    |    2 |           2 |       170,453 |
| OH    |    2 |           1 |       268,508 |
| SC    |    2 |           1 |       288,595 |
| ME    |    1 |           1 |         9,674 |
| MS    |    1 |           1 |        25,373 |
| UT    |    1 |           1 |        36,173 |
| VT    |    1 |           1 |        44,781 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the record** (`quote_check`): exact_snapshot 200, exact 42, exact_fields 1.
- **Outcome:** 0 of 243 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Agenda titles only; a siting action whose title does not name the technology is missed.
- All three platforms cover 2026 after the backfill re-run, but coverage differs by state, so states cannot be compared as rates.
- Rows added by the re-run were checked against the stored platform answers (and a seeded sample against the live platform), not against agenda PDFs.
- Decisions made by state siting boards are not counted; where the state decides, the local record is thin.
- Many rows have no published outcome yet (see `outcome`).

## Update plan

The README proposes re-running the keyword query on new agenda items each week as an alert feed. Not scheduled yet.

## How to cite

> Open Data Works, "Local energy siting actions" pilot evidence file, 2026-12-03, docs/research/energy-siting-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`es-0001` to `es-0243`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/es-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Isle of Wight, VA, 2026-11-10: Planning Commission voted to deny (recommendation) a one-year extension of the conditional use permit for Carver Solar 1's 71 MW utility-scale solar facility and substation on 637 acres. Vote: 7-2. Row [`es-0075`](https://isleofwightcova.portal.civicclerk.com/event/588/files).
2. County of Linn, IA, 2026-11-10: Board discussed (11-09) and moved to adopt (11-10) a zoning fee for BESS rezonings: $50,000 plus $100 per MW of nameplate capacity (Resolution 2026-11-150). Row [`es-0012`](https://linncoia.portal.civicclerk.com/event/8650/files).
3. County of Clark, NV, 2026-04-08: Zoning Commission approved use permits for large-scale solar generation with substation, BESS, utility poles and overhead transmission lines on a 5,131.70-acre portion of a 9,661.40-acre site, Northwest County. Row [`es-0039`](https://clark.legistar.com/gateway.aspx?M=L&ID=109375).
