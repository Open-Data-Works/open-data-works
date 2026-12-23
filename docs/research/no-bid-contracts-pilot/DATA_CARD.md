# Data card: No-bid and emergency contracts in local agendas

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Contract decisions whose own official record says the contract skipped normal competitive bidding: sole or single source, emergency procurement, bidding waived or exempted, cooperative or state-contract purchases, and change orders or amendments that add a quarter or more to a contract. Cooperative purchases are legal and usually competed once by the agency that let the master contract; they are listed because the buying government ran no competition of its own.

**3,750 rows in 256 governments across 38 states, serving 46.9M people.** Meeting dates 2026-01-05 to 2026-12-08 (12 rows are meetings still to come on a published agenda).

| Route stated in the record                         |  Rows | Governments |
| -------------------------------------------------- | ----: | ----------: |
| Cooperative / piggyback / state contract           | 1,984 |         153 |
| Sole or single source                              |   728 |         111 |
| Bidding waived or exempted                         |   475 |          53 |
| Emergency procurement                              |   327 |         112 |
| Change order or amendment adding a quarter or more |   236 |          35 |

Source platforms: legistar 2,427, civicclerk 1,323 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| TX    |  785 |          36 |     9,024,872 |
| CA    |  610 |          48 |    11,248,021 |
| IL    |  385 |          16 |     2,234,410 |
| FL    |  355 |          31 |     4,349,374 |
| NJ    |  331 |           5 |     1,385,435 |
| NY    |  130 |           8 |     2,275,643 |
| WI    |  128 |           9 |     1,233,790 |
| MI    |  112 |          13 |     1,460,449 |
| MS    |  110 |           8 |       240,804 |
| SC    |  107 |           2 |       426,136 |
| MO    |   95 |           7 |     1,420,071 |
| GA    |   89 |           1 |       757,718 |
| OH    |   69 |           5 |       360,191 |
| AZ    |   64 |           4 |       160,295 |
| AR    |   52 |           2 |       174,554 |
| NC    |   45 |          11 |     2,211,648 |
| AL    |   40 |           2 |        24,965 |
| TN    |   37 |           3 |        66,446 |
| WA    |   37 |           9 |     1,171,412 |
| CO    |   27 |           5 |     1,242,045 |
| NV    |   27 |           2 |     2,785,868 |
| PA    |   25 |           1 |       125,944 |
| MD    |   21 |           3 |        48,410 |
| MN    |   13 |           3 |       150,432 |
| AK    |   10 |           3 |       161,630 |
| LA    |   10 |           1 |       128,369 |
| SD    |    8 |           2 |        39,208 |
| ME    |    6 |           2 |        28,435 |
| NM    |    5 |           2 |        59,086 |
| CT    |    4 |           3 |       136,920 |
| IA    |    4 |           1 |        27,388 |
| KY    |    2 |           2 |       788,083 |
| UT    |    2 |           1 |         8,457 |
| IN    |    1 |           1 |        23,761 |
| MT    |    1 |           1 |         7,180 |
| ND    |    1 |           1 |        24,447 |
| OK    |    1 |           1 |       798,575 |
| WV    |    1 |           1 |        48,018 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the record** (`quote_check`): exact 3750.
- **Vendor, amount and basis each checked word for word** (`field_check`): vendor:exact amount:exact justification:exact 2248, vendor:exact justification:exact 657, justification:exact 338, vendor:exact amount:exact 264, amount:exact justification:exact 192, vendor:exact 29, blank 17, amount:exact 5.
- **Outcome:** 1439 of 3750 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Agenda-writing habits drive the counts: a few governments write the route into every title, while many approve sole-source and emergency buys under titles that never say so. Those are missed.
- Titles and action text only. Staff reports, which usually hold the reason, were not read; `justification_stated` is often only the label.
- Change orders count only when the title states both figures.
- Emergency buys below a council's threshold never reach an agenda.
- eScribe matters were not parsed. Many governments have items only from late 2026.
- Amounts are as stated (caps, estimates, annual figures), not money paid. Do not add them up.
- Rows were read by language models following `reader_rubric.md`; a hand check is the only second read (see the README).

## Update plan

The README proposes a weekly re-run as an alert feed as the backfill fills in 2026, and adding eScribe item parsing. Not scheduled yet.

## How to cite

> Open Data Works, "No-bid and emergency contracts in local agendas" pilot evidence file, 2026-12-03, docs/research/no-bid-contracts-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`nb-0001` to `nb-3750`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/nb-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Dekalb, GA, 2026-05-12: an emergency purchase with Ruby-Collins, Inc. stating $32,371,087.00 (Wastewater facility membrane buildout). Stated basis: "Seeking to ratify an emergency purchase". Outcome: passed. Row [`nb-0677`](https://dekalbcountyga.legistar.com/MeetingDetail.aspx?LEGID=4474&GID=570&G=38B42E79-166F-4337-AE30-3665ECD50E7A).
2. City of Toledo, OH, 2026-05-26: an agreement with Republic Services for curbside refuse and recycling collection, stating $13,200,000. Stated basis: "waiving the competitive bidding requirements of TMC Chapter 187". Outcome: passed. Row [`nb-1383`](https://toledo.legistar.com/MeetingDetail.aspx?LEGID=4051&GID=416&G=E5BDDE21-C978-430C-804D-EE97005A5E73).
3. County of Fresno, CA, 2026-11-17: outside legal counsel from Manning Kass LLP, stating $7,500,000. Stated basis: "a suspension of competition is warranted to obtain the services of special legal counsel to assist the County". Vote: 5-0. Row [`nb-0338`](https://fresnocounty.legistar.com/MeetingDetail.aspx?LEGID=10063&GID=445&G=33E9BBE7-7587-40B2-837F-DDAC12A39680).
