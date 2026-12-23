# Data card: Local decisions on police surveillance technology

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Agenda items that name license-plate readers, police drones, real-time crime centers and analytics software, gunshot detection, facial recognition, or a surveillance ordinance: purchases, renewals, grants, use policies, oversight reports, and items to ban, end or defund a system.

**753 rows in 229 governments across 42 states, serving 40.6M people.** Meeting dates 2026-01-06 to 2026-12-08 (1 row is a meeting still to come on a published agenda).

| Technology                            | Rows | Governments |
| ------------------------------------- | ---: | ----------: |
| License-plate readers (ALPR)          |  429 |         172 |
| Drones                                |   99 |          57 |
| Surveillance ordinances and oversight |   79 |          12 |
| Real-time centers and analytics       |   68 |          28 |
| Several at once                       |   35 |          20 |
| Facial recognition                    |   28 |          12 |
| Gunshot detection                     |   15 |           9 |

Source platforms: legistar 413, civicclerk 338, escribe 2 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| CA    |  137 |          40 |     8,356,390 |
| TX    |   91 |          27 |     8,341,130 |
| WI    |   79 |          16 |     2,932,647 |
| OH    |   51 |           6 |       746,052 |
| GA    |   41 |           5 |     1,116,187 |
| MA    |   38 |           8 |     1,100,910 |
| FL    |   37 |          17 |     2,740,941 |
| IL    |   37 |          12 |     2,073,274 |
| MI    |   34 |          10 |     1,367,104 |
| MN    |   28 |          10 |       709,899 |
| MS    |   21 |           6 |       160,165 |
| VA    |   20 |           5 |       285,384 |
| CO    |   16 |           7 |     1,409,094 |
| MO    |   15 |           4 |       255,277 |
| CT    |   12 |           3 |       136,920 |
| WA    |   12 |           6 |       655,697 |
| NJ    |   11 |           4 |     1,379,301 |
| NC    |    9 |           6 |       270,742 |
| NY    |    9 |           4 |       827,294 |
| AL    |    7 |           2 |        24,965 |
| AZ    |    6 |           4 |       114,773 |
| HI    |    4 |           1 |       164,221 |
| TN    |    4 |           3 |        66,446 |
| DE    |    3 |           1 |       571,708 |
| ID    |    3 |           1 |           691 |
| AK    |    2 |           1 |       110,686 |
| AR    |    2 |           1 |        95,230 |
| IA    |    2 |           2 |        48,263 |
| KS    |    2 |           2 |       177,423 |
| KY    |    2 |           1 |       777,874 |
| LA    |    2 |           1 |        81,097 |
| NM    |    2 |           1 |        19,330 |
| OK    |    2 |           2 |       815,038 |
| OR    |    2 |           2 |        74,739 |
| SC    |    2 |           1 |        38,076 |
| UT    |    2 |           1 |        14,025 |
| IN    |    1 |           1 |        23,761 |
| ME    |    1 |           1 |        39,912 |
| NE    |    1 |           1 |        16,648 |
| NV    |    1 |           1 |     2,292,476 |
| PA    |    1 |           1 |       125,944 |
| SD    |    1 |           1 |        23,577 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the stored copy** (`stored_check`): sha_match+exact 753.
- **Live re-fetch of the official record** (`live_check`): not_rechecked 615, exact 136, missing 2.
- **Outcome:** 473 of 753 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Agenda titles only, not attachments or minutes.
- Agendas from January to December 2026 on Legistar, CivicClerk and eScribe after the re-run over the 2026 backfill; the set leans to large places.
- Outcomes are blank where the platform has not recorded one.
- Counter-drone systems, body cameras, plain security cameras and parking-only plate readers are left out.

## Update plan

Re-run over the 2026 backfill on 2026-12-03 with the same query and triage rules. The README proposes a weekly re-run over the agenda-items index as an alert feed (a query, no crawl). Not scheduled yet.

## How to cite

> Open Data Works, "Local decisions on police surveillance technology" pilot evidence file, 2026-12-03, docs/research/surveillance-tech-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`st-0001` to `st-0779`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/st-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. City of Harrisonburg, VA, 2026-10-13: "Consider approving the enactment of an Ordinance Prohibiting Procurement or Use of Automatic License Plate Recognition Systems by City" Action: approved on second reading. Row [`st-0294`](https://harrisonburg-va.legistar.com/gateway.aspx?M=L&ID=6379).
2. City of Toledo, OH, 2026-11-04: "Requesting the termination and non-renewal of all City of Toledo agreements with Flock Group, Inc. and its affiliates; requesting the removal or deactivation of Flock equipment; requesting the deleti…" Outcome: failed, votes 6 yes, 5 no, 1 absent. Row [`st-0239`](https://toledo.legistar.com/gateway.aspx?M=L&ID=44574).
3. County of Harris, TX, 2026-06-25: a $4,959,500 addendum with SoundThinking, outcome passed. "Request for approval of a sole source exemption from the competitive bid requirements and that the County Judge execute an addendum to an agreement with Soundthinking, Inc in the amount of $4,959,500…" Row [`st-0280`](https://harriscountytx.legistar.com/gateway.aspx?M=L&ID=46052).
