# Data card: Police, sheriff and jail settlements in 2026 agendas

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Decisions to settle or pay claims that the record itself ties to a police department, sheriff's office, jail or named officer. Settlements that name only the parties or the case are not counted.

**40 rows in 9 governments across 7 states, serving 2.9M people.** Meeting dates 2026-02-02 to 2026-11-02.

| Agency            | Rows | Governments |
| ----------------- | ---: | ----------: |
| Police department |   30 |           5 |
| Jail              |    6 |           1 |
| Sheriff's office  |    4 |           4 |

Source platforms: legistar 37, civicclerk 3 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| CO    |   27 |           3 |     1,134,309 |
| OK    |    6 |           1 |       798,575 |
| NY    |    3 |           1 |       209,530 |
| LA    |    1 |           1 |        81,097 |
| MI    |    1 |           1 |       121,536 |
| NC    |    1 |           1 |       230,856 |
| TX    |    1 |           1 |       355,062 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the record** (`quote_check`): exact 40.
- **Outcome:** 1 of 40 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Most settlements on agendas name only the case, not the department; those are not counted (`excluded.csv` lists them by reason), so this is a floor, not a total.
- What a claim alleged is rarely on the agenda (see `claim_type_stated`).
- Closed-session items on police cases show that cases are active, not what they cost.
- Only governments whose agendas are on Legistar, CivicClerk or eScribe are covered, which leans to larger places.

## Update plan

Re-run on 2026-12-03 over the January to September 2026 backfill (same query, new rows appended, first-pass rows unchanged; see the README). Next: read the new Legistar staff reports and minutes for settlements whose titles name only the case.

## How to cite

> Open Data Works, "Police, sheriff and jail settlements in 2026 agendas" pilot evidence file, 2026-12-03, docs/research/police-settlements-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`ps-0001` to `ps-0040`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/ps-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Oklahoma, OK, 2026-08-26: approved a settlement stating $6,000,000 in case CIV-2023-005-D; department stated: Oklahoma County Criminal Justice Authority. Row [`ps-0034`](https://oklahomacounty.legistar.com/MeetingDetail.aspx?LEGID=5893&GID=736&G=99602EA7-B638-42EB-9191-21650CED66C9).
2. City of Yonkers, NY, 2026-10-13: a settlement stating $20,000; the claim type the record states is excessive force. Vote: 5-0 (2 absent or other). Row [`ps-0028`](https://yonkersny.legistar.com/MeetingDetail.aspx?LEGID=1194&GID=846&G=53E436AD-5BC9-4726-998D-F6C2CF8B2FAB).
3. City and County of Denver, CO, 2026-02-02: a payment stating $325,000 from the "liability claims" account; department stated: Denver Sheriff Department. Row [`ps-0001`](https://denver.legistar.com/MeetingDetail.aspx?LEGID=12503&GID=655&G=928A1C29-26D7-4A5D-8DD4-947A533B1CC6).
