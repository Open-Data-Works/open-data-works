# Data card: Local actions on immigration enforcement

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Local actions on immigration enforcement: 287(g) agreements with ICE, detention contracts and siting rules, cooperation and non-cooperation policies, enforcement funding, oversight reports, services funded in response, and resolutions. `ice_287g_list` sets each row beside ICE's own list of signed agreements.

**331 rows in 91 governments across 26 states, serving 26.9M people.** Meeting dates 2026-01-05 to 2026-12-08 (1 row is a meeting still to come on a published agenda).

| Kind of action                                     | Rows | Governments |
| -------------------------------------------------- | ---: | ----------: |
| Policy on cooperation with immigration authorities |   88 |          33 |
| Resolution or statement                            |   71 |          32 |
| Discussion                                         |   56 |          20 |
| Oversight (detainer reports, forums, hearings)     |   34 |          15 |
| Federal or state enforcement funding               |   29 |          14 |
| Detention contract                                 |   16 |           4 |
| 287(g) agreement with ICE                          |   14 |           9 |
| Services funded in response to enforcement         |   13 |          10 |
| Detention-facility siting rules                    |   10 |           4 |

Source platforms: legistar 204, civicclerk 127 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| CA    |   69 |          24 |     7,729,997 |
| TX    |   57 |          10 |     6,847,189 |
| MA    |   48 |           5 |       859,568 |
| MN    |   37 |          10 |       594,245 |
| OH    |   23 |           2 |       577,443 |
| NY    |   16 |           2 |       389,315 |
| WI    |   15 |           5 |     1,951,386 |
| GA    |   10 |           2 |       775,191 |
| WA    |    9 |           4 |       382,532 |
| FL    |    6 |           5 |     1,216,625 |
| MI    |    6 |           4 |       545,085 |
| PA    |    6 |           1 |        18,630 |
| CO    |    5 |           1 |       711,463 |
| VT    |    4 |           1 |        44,781 |
| VA    |    3 |           1 |       226,604 |
| AL    |    2 |           1 |       239,294 |
| IL    |    2 |           2 |       227,387 |
| MO    |    2 |           2 |       611,175 |
| MS    |    2 |           1 |        56,503 |
| NJ    |    2 |           1 |       953,819 |
| OR    |    2 |           2 |        27,556 |
| KS    |    1 |           1 |        72,208 |
| ME    |    1 |           1 |       305,231 |
| NC    |    1 |           1 |       243,648 |
| NV    |    1 |           1 |       493,392 |
| OK    |    1 |           1 |       798,575 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the stored copy** (`stored_check`): sha_match+exact 331.
- **Live re-fetch of the official record** (`live_check`): not_rechecked 267, exact 64.
- **Outcome:** 191 of 331 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Agenda titles only, not attachments.
- A sheriff can sign a 287(g) agreement without a board vote, so agreements on ICE's list may never reach an agenda.
- Agendas from January 2026 only (all platforms, since the 2026-12-03 re-run); earlier decisions are not in the window.
- Many rows have no outcome recorded yet.

## Update plan

The README proposes a monthly re-run against a fresh copy of ICE's 287(g) file, so new agreements in indexed governments become alerts. Not scheduled yet.

## How to cite

> Open Data Works, "Local actions on immigration enforcement" pilot evidence file, 2026-12-03, docs/research/immigration-enforcement-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`ie-0001` to `ie-0331`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/ie-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Lubbock, TX, 2026-11-09: a 287(g) Task Force Model agreement with ICE, outcome passed, votes 3 yes, 2 no. Two more rows that day (ie-0142, ie-0143) have the same title. Row [`ie-0141`](https://lubbockcounty.legistar.com/gateway.aspx?M=L&ID=5647).
2. City of Big Spring, TX, 2026-10-28: an Intergovernmental Service Agreement with ICE, outcome passed, votes 7 yes. The same meeting approved a subcontract with The GEO Group (ie-0116). Row [`ie-0115`](https://bigspringtx.portal.civicclerk.com/event/777/files).
3. County of San Mateo, CA, 2026-08-25: "Adopt an Interim Urgency Ordinance of the County of San Mateo making findings and establishing a temporary moratorium on the siting, construction, conversion, and/or operation of new or expanded dete…" Outcome: passed. Row [`ie-0034`](https://sanmateocounty.legistar.com/gateway.aspx?M=L&ID=95187).
