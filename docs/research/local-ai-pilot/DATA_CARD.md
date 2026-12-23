# Data card: Local government decisions about AI

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

Agenda items on artificial intelligence: a government's own AI-use policy, buying or renewing AI tools, grants, task forces, training, and rules on others' use of AI. Policing AI also in the surveillance pilot is marked in `surveillance_pilot_row`. Data-center moratoria belong to the data-center pilot, not here.

**332 rows in 150 governments across 34 states, serving 35.1M people.** Meeting dates 2026-01-05 to 2026-12-08 (1 row is a meeting still to come on a published agenda).

| Kind of action      | Rows | Governments |
| ------------------- | ---: | ----------: |
| Policy or rules     |   85 |          56 |
| Discussion          |   73 |          46 |
| New contract        |   58 |          32 |
| Contract renewal    |   31 |          17 |
| Funding or grant    |   26 |          14 |
| Oversight review    |   17 |           5 |
| Task force or board |   14 |           7 |
| Other resolution    |   12 |           6 |
| Training            |   10 |           8 |
| AI-use disclosure   |    6 |           2 |

Source platforms: legistar 169, civicclerk 159, escribe 4 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| CA    |   78 |          30 |     9,715,848 |
| TX    |   45 |          21 |     7,355,656 |
| WI    |   39 |          14 |     2,970,169 |
| IL    |   26 |           6 |     1,624,177 |
| CO    |   25 |           7 |     1,517,136 |
| FL    |   17 |          13 |     1,540,776 |
| OH    |    9 |           3 |       619,230 |
| MI    |    8 |           6 |       743,695 |
| MN    |    7 |           6 |       392,726 |
| VA    |    7 |           4 |       447,814 |
| AL    |    6 |           2 |       247,641 |
| VT    |    6 |           1 |        44,781 |
| MA    |    5 |           2 |       689,925 |
| ME    |    5 |           2 |       323,992 |
| NY    |    5 |           3 |       767,541 |
| TN    |    5 |           3 |       104,728 |
| CT    |    4 |           2 |       121,584 |
| GA    |    4 |           2 |       174,404 |
| MD    |    3 |           2 |        29,674 |
| MS    |    3 |           3 |        98,686 |
| NC    |    3 |           3 |     1,129,582 |
| OK    |    3 |           1 |       798,575 |
| UT    |    3 |           2 |        53,463 |
| HI    |    2 |           1 |       164,221 |
| IA    |    2 |           1 |        18,814 |
| ID    |    2 |           2 |        38,117 |
| KS    |    2 |           1 |        22,878 |
| WA    |    2 |           1 |         4,374 |
| AK    |    1 |           1 |        31,973 |
| DE    |    1 |           1 |       571,708 |
| IN    |    1 |           1 |        23,761 |
| NJ    |    1 |           1 |       307,220 |
| NV    |    1 |           1 |     2,292,476 |
| SC    |    1 |           1 |       137,541 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the stored copy** (`stored_check`): sha_match+exact 332.
- **Live re-fetch of the official record** (`live_check`): not_rechecked 226, exact 106.
- **Outcome:** 231 of 332 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **From attachments and minutes** (`attachments.csv`): 252 quoted findings in 117 rows. 33 of the 231 rows with no recorded outcome now have one from minutes or the matter history, so 198 remain without; 3 recorded outcomes are restated from minutes or the matter history (see the README). By field: amount 59, vendor 54, term 41, outcome 36, product 34, policy_scope 28.
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Agenda titles only: software with AI features that the title does not mention is not counted, so purchases are undercounted.
- Agendas from January to December 2026 on Legistar, CivicClerk and eScribe after the re-run over the 2026 backfill; the set leans to large places.
- Many rows have no recorded outcome yet; a few stored outcomes conflict with their action text, so check minutes before citing an outcome. The attachments pass covers the first pass's rows only.
- Texas AI-training items meet a state requirement, not a local choice.

## Update plan

Re-run over the 2026 backfill on 2026-12-03 with the same query and triage rules. The README proposes a weekly re-run over the agenda-items index as an alert feed (a query, no crawl). Not scheduled yet.

## How to cite

> Open Data Works, "Local government decisions about AI" pilot evidence file, 2026-12-03, docs/research/local-ai-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`ai-0001` to `ai-0332`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/ai-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. City and County of Denver, CO, 2026-03-09: a $4,591,740.00 agreement with ComplyAI for an AI-guided plan review platform, action "adopted". Row [`ai-0054`](https://denver.legistar.com/gateway.aspx?M=L&ID=56297).
2. County of San Mateo, CA, 2026-09-29: "Adopt an ordinance adding Chapter 5.140 to Title 5 of the San Mateo County Ordinance Code requiring registration, permit, and fee for commercial use of mobile, autonomous AI-Controlled robots, previo…" Action: approved. Row [`ai-0044`](https://sanmateocounty.legistar.com/gateway.aspx?M=L&ID=95235).
3. City of Boston, MA, 2026-07-08: "Councilor Santana called Docket #1225, message and order authorizing the City of Boston to accept and expend One Hundred Thousand Dollars ($100,000.00) of credits from Anthropic to strengthen the Cit…" Outcome: passed. Row [`ai-0093`](https://boston.legistar.com/gateway.aspx?M=L&ID=42891).
