# Data card: Opioid settlement money in local meetings

_Open Data Works topic pilot. Card written 2026-12-03 by `../data_cards.py`; every number is counted from [`evidence.csv`](evidence.csv). Method and limits: [`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._

## What it covers

What local governments did with national opioid settlement money: joining settlements, spending decisions, spending plans and rules, advisory-committee actions, grants funded by settlement money, reports, and closed sessions on the litigation. Amounts are as each item states them.

**512 rows in 171 governments across 32 states, serving 39.2M people.** Meeting dates 2026-01-05 to 2026-12-14 (1 row is a meeting still to come on a published agenda).

| Kind of decision                       | Rows | Governments |
| -------------------------------------- | ---: | ----------: |
| Spending decision                      |  243 |          84 |
| Joined a settlement                    |  120 |          86 |
| Spending plan, program or rule         |   41 |          25 |
| Advisory committee                     |   35 |          12 |
| Report                                 |   31 |          24 |
| Grant applied for or accepted          |   28 |          18 |
| Closed session on litigation           |   13 |          10 |
| Cash transfer out of a settlement fund |    1 |           1 |

Source platforms: legistar 269, civicclerk 238, escribe 5 rows.

## Counts by state

| State | Rows | Governments | People served |
| ----- | ---: | ----------: | ------------: |
| CA    |   61 |          24 |     7,002,018 |
| FL    |   52 |          13 |     3,261,795 |
| MI    |   52 |          13 |     1,819,502 |
| NC    |   42 |          13 |     2,623,917 |
| VA    |   42 |           9 |     1,154,417 |
| WI    |   38 |          13 |     2,946,876 |
| OK    |   33 |           2 |       815,417 |
| TX    |   27 |          17 |     6,849,982 |
| CO    |   22 |           6 |     1,583,039 |
| WA    |   13 |           6 |       997,862 |
| NY    |   12 |           4 |       381,200 |
| OH    |   12 |           5 |       168,445 |
| AL    |   11 |           3 |       264,259 |
| NJ    |   10 |           3 |     1,072,081 |
| NV    |   10 |           2 |     2,785,868 |
| GA    |    9 |           6 |     1,114,337 |
| IL    |    9 |           4 |     1,514,977 |
| MN    |    8 |           2 |       175,594 |
| AZ    |    6 |           3 |        62,553 |
| IA    |    6 |           1 |       228,939 |
| AK    |    5 |           3 |       266,046 |
| DE    |    5 |           1 |       571,708 |
| KS    |    5 |           3 |       280,641 |
| ME    |    4 |           2 |       345,143 |
| IN    |    3 |           2 |       151,801 |
| MD    |    3 |           3 |        58,879 |
| SC    |    3 |           2 |       388,931 |
| TN    |    3 |           2 |        83,598 |
| MA    |    2 |           1 |        62,726 |
| MS    |    2 |           1 |        46,055 |
| CT    |    1 |           1 |        15,336 |
| LA    |    1 |           1 |       128,369 |

These counts show where Open Data Works has loaded agendas, not where the activity is most common. Do not compare states as rates.

## How precise it is

- **Quote check against the record** (`quote_check`): exact 512.
- **Outcome:** 260 of 512 rows have no outcome in the record yet.
- **What `outcome` means:** the result of the recorded motion, not of the item. A motion to deny that passes is `passed`, so read the action in the record before citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- Every row links the official record (`evidence`) and the stored source it was checked against (sha256). How rows were classified, the hand checks, and what was set aside are in the README.

## Blind spots

- Agendas from January 2026 on all three platforms since the 2026-12-03 re-run over the backfill; counts by month or by government still partly reflect what each platform publishes.
- Items that say "opioid" but not where the money comes from were set aside (`excluded.csv`; for the re-run, `rerun_triage.csv`).
- Legistar attachment files were not read (robots.txt disallows them).
- Amounts are what an item states (a contract's total), not money paid; not audited.

## Update plan

Re-run over the 2026 backfill on 2026-12-03 with the same query and triage rules. Next: state cross-checks beyond NC and VA, and the CivicClerk attachments of the re-run's "source not stated" items (see the README).

## How to cite

> Open Data Works, "Opioid settlement money in local meetings" pilot evidence file, 2026-12-03, docs/research/opioid-settlements-pilot/evidence.csv. CC BY 4.0.

Cite a single fact by its row id (`os-0001` to `os-0512`) and link the government's own record in that row's `evidence` column. The data is CC BY 4.0 ([`DATA-LICENSE.md`](../../../DATA-LICENSE.md)).

**Receipts.** Each row is meant to have a receipt page at `/receipts/evidence/<row id>` on the Open Data Works API (for example `/receipts/evidence/os-0001`): the claim, the quote, the official link, every stored copy with its sha256 checked against this file, and the quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project sets `TRUST_PAGES` to public. Until then, cite the `evidence` link and the stored sha256.

## Report a problem

Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id and what the official record says.

## Story leads

Facts from single rows of the file, as recorded. Read the official record before reporting.

1. County of Clark, NV, 2026-06-02: an allocation stating $126,367,487, outcome passed. Row [`os-0140`](https://clark.legistar.com/MeetingDetail.aspx?LEGID=2963&GID=758&G=7F62DBDE-FA05-4B1F-A47E-705D1A1B69D7).
2. County of Dane, WI, 2026-08-03: "Require recipients of opioid settlement funds to disclose all other funding sources supporting programs or services related to opioid prevention or harm reduction committee." Action: withdrawn. Row [`os-0239`](https://dane.legistar.com/MeetingDetail.aspx?LEGID=12328&GID=404&G=3AB10776-3058-4C88-A8B1-E451F528A338).
3. City of Richmond, VA, 2026-06-22: "To authorize the Chief Administrative Officer, for and on behalf of the City of Richmond, to accept funds in the amount of $611,807.50 from the National Opioid Settlement Fund, resulting from settlem…" Outcome: passed. Row [`os-0220`](https://richmondva.legistar.com/MeetingDetail.aspx?LEGID=5179&GID=387&G=09290454-F2A8-4339-97A7-B852FD86AB68).
