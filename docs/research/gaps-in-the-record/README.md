# Pilot: what a government's record shows, and doesn't (2026-12-23)

Can we show, from public records alone, what a government's own record does not show, so a resident
or reporter knows what to ask? Read-only: public nightly files, no D1 writes, no paid model calls.
Design: [`../../design/what-we-looked-for-2026-12-23.md`](../../design/what-we-looked-for-2026-12-23.md).

## Result

Four signals were checked blind against the official sites. The bar is 95% on at least 40 cases.
**One passes, and it is a fact in the record, not a gap.**

| Signal                                               | Held up       | 95% interval | Shown  |
| ---------------------------------------------------- | ------------- | ------------ | ------ |
| Agenda title says "sole source" or "single source"   | 44 of 45, 98% | 88% to 100%  | yes    |
| Contract of $1 million or more on the consent agenda | 57 of 62, 92% | 82% to 97%   | **no** |
| No budget or ordinances page found on the website    | 30 of 40, 75% | 60% to 86%   | **no** |
| Meeting with an agenda and no minutes on the portal  | 19 of 37, 51% | 36% to 67%   | **no** |

The main risk named in the brief was our own blind spots, and that is what the checks found: when we
say "nothing here", we are wrong a quarter to half of the time.

- **Minutes.** 46 meetings drawn; 9 could not be checked, mostly because the likely packet was larger
  than our 20 MB limit. Of the other 37, the minutes were in a later meeting's packet for 17 and on
  another page for 1. So the judged number is under 40; if all 9 had held it would still be 28 of 46
  (61%). 12 places with no minutes at all: 8 of 11 judged held. All 12 controls were found.
- **No page found.** 43 drawn, 3 could not be checked. Budget held for 18 of 22, ordinances for 5
  of 18. **This check was too lenient, in our disfavour:** the readers counted any one ordinance as a
  page of ordinances, but the directory's standard leaves out one-topic rules (flood, septic, game
  rooms). The table uses the stricter judgement. Judged again by that standard, 8 of the 17 "found" pages stand after we opened them
  ([`wrong-none-records.json`](wrong-none-records.json), in the form `essentials-research.mjs record`
  takes; not recorded yet), 7 do not count, and 2 were not opened because the host refuses us. So 30
  to 32 of 40 held (75% to 80%): still under the bar.
- **Consent.** The misses: one item our copy files under the consent calendar and the live agenda does
  not, two project totals, one place that could not be told, one set of job-order contracts.
- **Sole source.** The one miss is a report about waivers. For Legistar places the official record is
  the same system our data comes from, so the check tests our reading, not Legistar's.

## Every signal considered

| Signal                               | Definition                                                                                                                                                                                                                  | Data held, coverage                                                                                    | Innocent explanations                                            | How it could mislead                                                                               | Status                               |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Sole source in the title             | Title of a published item from 2026 (the item file starts 2026-01-01) says sole or single source; one row per matter                                                                                                        | 559 governments with 50+ items read; 110 have one or more (713 matters)                                | One maker, a patent, a warranty, a grant rule; allowed by law    | More hits can mean clearer titles; none does not mean none                                         | shown                                |
| Meetings with no minutes             | Regular meeting of the main board, 90 to 365 days ago, agenda names the date, not cancelled, no minutes link that day, a later meeting has minutes, 80%+ of the main board's meetings do (all names of it counted together) | AgendaCenter and CivicClerk: 1,945 governments with 8+ regular meetings; 361 candidate meetings in 253 | In a later packet, another page, joint meeting, not approved yet | Half are published somewhere we did not read                                                       | failed                               |
| Large contracts on consent           | Consent section, contract words, one amount of $1M+ that is the item's own cost                                                                                                                                             | 364 items in 54 governments                                                                            | Routine renewals; the budget was debated before                  | Section can be wrong in our copy; amounts can be project totals                                    | failed                               |
| No budget or ordinances page         | Directory status "none confirmed" or "not found"                                                                                                                                                                            | Every government with a found website                                                                  | On a code publisher, the county's site or inside minutes         | Wrong 2 to 4 times in 10                                                                           | failed                               |
| No minutes on the portal at all      | Main board, 8+ regular meetings, none with minutes                                                                                                                                                                          | 139 governments                                                                                        | Kept on another page                                             | 3 of 11 were published elsewhere                                                                   | too few checked; not promising       |
| Agenda posted less than a day before | Posting time minus meeting time                                                                                                                                                                                             | We don't store posting times. Portals show the **last** posting                                        | Agenda corrected and posted again                                | Of 262 agendas sampled, 45 looked under a day and 27 of those were stamped after the meeting began | not possible yet                     |
| Removed after it was held            | Row gone from the portal after its date                                                                                                                                                                                     | 252 removals; AgendaCenter is never swept; 35 had an agenda or minutes                                 | Duplicates, tests, a wrong date fixed                            | Can't tell which were held                                                                         | not possible yet                     |
| Cancelled shortly before             | Time of cancelling minus meeting time                                                                                                                                                                                       | We hold that it was cancelled, not when                                                                | No quorum, weather                                               | No time to compare                                                                                 | not possible yet                     |
| Items added late                     | Section headed "late" or "added" items                                                                                                                                                                                      | Section names differ nearly everywhere                                                                 | Allowed by law with a vote                                       | Finds places that label them, not places that add them                                             | not possible yet                     |
| Portal result differs from minutes   | Recorded outcome against the adopted minutes                                                                                                                                                                                | Outcomes for some portals; minutes text is not read                                                    | Clerk's shorthand; corrected later                               | A reading error on either side looks like a conflict                                               | not possible yet: needs minutes text |

## How common

[`common.json`](common.json), written by [`measure.py`](measure.py), groups places by size and
portal, and marks a group comparable at 20 governments. State is left out: one state rarely has 20
governments of one size on one portal. The minutes figures in it are our own link counts and are
**not for publication** while the check fails.

## Method

- Seeded draws, `(id * 1103515245 + seed) mod 2147483647`, one case per government: sole source seed
  20261223, minutes 20261225; draws for the first versions of a rule were not reused.
- Rules were tightened on draws that were then set aside; the numbers above come from fresh draws,
  with controls mixed in, read by readers who did not see which rows were flagged.
- An agenda title can match more than one item: 12 of 115 rows of the first packet had the wrong item
  attached. They were fixed and the sole source rows re-read by a fresh reader.
- `checks.json` holds ids and verdicts only. No agenda or page text is kept here.
- After the check, one board was dropped from the minutes rule (a "Sister City Commission" was taken
  for a city commission). The table counts the draw as it was made.

## Refused, and left

ecode360.com, codelibrary.amlegal.com and library.municode.com (403); tx-washingtoncounty and
mo-johnsoncounty on civicplus.com (robots.txt); delandfl.iqm2.com (crawl delay). Legistar was not
asked after the 2026-12-23 stop; 209 requests had been made that morning before the stop was read. The fetcher also
asked its robots.txt once per run (10 to 16 times, estimated); its status was not logged.
Two readers kept asking after a first refusal before the stop-at-first-refusal rule reached them:
one refetched a page after a 429 and asked one host for four more pages after a 403; the other kept
asking four hosts after 403s.

## Build plan

Nothing here is public until the principal says so.

1. **Data, no migration.** The nightly job already reads every published agenda title through the
   private-name screen. Add one small file, `what-we-looked-for.json`: per government, the matched items
   (title, board, date, link), titles read, date last looked, and the group counts. About 110
   governments and 700 items.
2. **Place page.** One section in `workers/site/public/app.js` after the record sections, read from
   that file; one line in Meetings that links to it. Reports use the existing form with
   `section: "meetings"`.
3. **National page.** One static route on the site worker from the same file. No place list.
4. **Tests.** The matching rule in `core` with a version; the page renders every state; no page
   says "failed", "missing" or "hidden".
5. **Then the minutes signal.** Read the next three packets for the date's minutes (with a larger file
   limit and scanned pages), then draw a fresh sample. This also yields something better than a gap: a
   link to the page of the packet where the minutes are.
6. **Then the timed signals.** Record, each night, when we first see an agenda and a cancellation.
   That needs a place to store it (a migration) and some months to fill.

**Needs the principal's OK:** any public page; the title; showing company names inside official titles;
going ahead with one passing signal or waiting for the minutes; the migration in step 6.
