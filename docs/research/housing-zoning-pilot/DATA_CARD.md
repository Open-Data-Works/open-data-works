# Data card: Local housing and land-use decisions

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Agenda items on housing and land use: rezonings that allow housing, accessory dwelling unit (ADU) and missing-middle rules, short-term rental rules, inclusionary zoning, minimum-lot and parking reforms, and camping or encampment ordinances. Private individuals' names in titles are replaced with `[name removed]`; companies and officials acting in office are kept.

**2,694 rows in 299 governments across 45 states, serving 45.9M people.** Meeting dates 2026-01-05 to 2026-12-15 (11 rows are meetings still to come on a published agenda).

| Topic                           |  Rows | Governments |
| ------------------------------- | ----: | ----------: |
| Rezonings that allow housing    | 1,725 |         148 |
| Short-term rentals              |   390 |         107 |
| ADUs and missing-middle housing |   237 |          80 |
| Minimum lot size and parking    |   125 |          42 |
| Camping and encampments         |   122 |          40 |
| Inclusionary zoning             |    95 |          26 |

Source platforms: civicclerk 1,390, legistar 1,284, escribe 20 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| CA    |  355 |          60 |    12,666,001 |
| TX    |  323 |          29 |     8,550,009 |
| MO    |  293 |           8 |     1,548,704 |
| WI    |  259 |          17 |     2,000,451 |
| GA    |  130 |           5 |       989,129 |
| AR    |  126 |           2 |       174,554 |
| NV    |  115 |           2 |     2,785,868 |
| VA    |   98 |          10 |     1,128,988 |
| FL    |   94 |          23 |     2,982,940 |
| TN    |   94 |           5 |       318,251 |
| NC    |   63 |          15 |       922,939 |
| CO    |   61 |          11 |     2,198,478 |
| MA    |   58 |           5 |       883,494 |
| SC    |   56 |           4 |       293,939 |
| MN    |   55 |          12 |       935,998 |
| NY    |   49 |           8 |       597,509 |
| IL    |   47 |          11 |       944,186 |
| MI    |   47 |           7 |       301,171 |
| OH    |   38 |           5 |       644,537 |
| WA    |   38 |           9 |     1,009,347 |
| MD    |   37 |           3 |        71,964 |
| AK    |   31 |           4 |       139,880 |
| IA    |   26 |           1 |       228,939 |
| UT    |   25 |           4 |       134,317 |
| MS    |   24 |           4 |        91,206 |
| NM    |   19 |           2 |       100,425 |
| OR    |   18 |           4 |        51,820 |
| IN    |   15 |           2 |       151,801 |
| CT    |   14 |           3 |       136,920 |
| AZ    |   11 |           4 |       119,787 |
| PA    |   11 |           1 |       125,944 |
| KS    |    9 |           2 |       226,753 |
| VT    |    9 |           1 |        44,781 |
| ND    |    8 |           1 |        24,447 |
| AL    |    6 |           3 |        82,769 |
| LA    |    6 |           2 |       209,466 |
| NJ    |    6 |           2 |       396,587 |
| HI    |    5 |           1 |       164,221 |
| ME    |    4 |           1 |        18,761 |
| WY    |    4 |           1 |         7,550 |
| DE    |    2 |           1 |       571,708 |
| KY    |    2 |           1 |       777,874 |
| ID    |    1 |           1 |        25,850 |
| SD    |    1 |           1 |        23,577 |
| WV    |    1 |           1 |        48,018 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the stored copy** (`stored_check`): sha_match+exact 2694.
- **Live re-fetch of the official record** (`live_check`): not_rechecked 2347, exact 347.
- **Outcome:** 1824 of 2694 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Only Legistar, CivicClerk and eScribe governments; AgendaCenter and self-hosted sites were not searched. Agendas from January 2026 on all three platforms since the 2026-12-03 re-run over the backfill.
- Titles only: a rezoning whose target district is only in the staff report is missed, and so is an ADU rule inside an omnibus code update.
- Rezoning counts follow title habits: a few counties put districts in every title.
- Units are understated: most rezoning titles state no unit count.
- Each motion is its own row, so "passed" can mean a continuance or a first reading. Check votes in the minutes.
- Single-property permits, variances and appeals are left out on purpose.
- Stored source copies are the platform's original answers and still carry the names this file removes.

## Update plan

Re-run over the 2026 backfill on 2026-12-03 with the same queries and triage rules. The README proposes a weekly re-run over the agenda-items index as an alert feed (a query, no crawl). Not scheduled yet.

## How to cite

> Open Data Works, "Local housing and land-use decisions" pilot evidence file, 2026-12-03, docs/research/housing-zoning-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`hz-0001` to `hz-2694`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/hz-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Chesterfield, VA, 2026-10-20: a rezoning of 204.3 acres from A, CC to CC, TR stating 1000 units. "25SN1222: In Matoaca Magisterial District, Nunnally Village Rezoning and Adjustments is a request to rezone 204.3 acres from Agricultural (A) and Corridor Commercial (CC) to Corridor Commercial (CC)…" Row [`hz-0932`](https://chesterfieldcova.portal.civicclerk.com/event/1978/files).
2. City of Lake Charles, LA, 2026-11-18: "Introduction and final action of an ordinance authorizing the City Council of the City of Lake Charles to implement a temporary moratorium on the approval and acceptance of applications of Short Term…" Outcome: passed, votes 7 yes. Row [`hz-0439`](https://lakecharlesla.portal.civicclerk.com/event/28/files).
3. County of Sonoma, CA, 2026-10-06: "1:45 P.M. Inland Countywide Z (Accessory Dwelling Unit Exclusion) Combining District Removal" Outcome: passed, votes 5 yes. Row [`hz-0250`](https://sonoma-county.legistar.com/gateway.aspx?M=L&ID=15228).
