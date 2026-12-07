# Open Data Works: what we hold (December 2026)

_For funders and newsroom partners. Every number has a footnote to a file in this repository or a
read-only database query in [`funder-brief-queries.sql`](funder-brief-queries.sql) (run
2026-12-03). Results finished since then (2026-12-03 to 2026-12-05) come from the task reports
collected in [`audits/2026-12-05-results-log.md`](audits/2026-12-05-results-log.md); no query was
re-run for them. Counts change as loads continue; re-run the query before quoting._

## In one paragraph

Open Data Works (ODW) is an open, source-linked record of U.S. local government. It starts from
the Census list of all **38,736** counties, cities, towns and townships and records, for each one,
its official website, where its meetings and records live, and what its public sources say. Every
fact traces to a file we downloaded and stored unchanged (**126,173 stored source files, 15.6
GB**)[^q13]. We publish accuracy as measured on random samples, with the sample size, and we say
where we have no data.

## Datasets

"Share of population" adds up the Census population of the governments covered; counties and the
cities inside them both count, so it is a share, not a head count[^pop].

| Dataset                           | What it is                                                                                                                                    | Size and coverage                                                                                                                                                                                                                                                                           | Measured accuracy                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Example question                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Website directory**             | The official website of every general-purpose local government, with the source that proposed it and the check that accepted it               | Found for 24,902 governments (64.3% by count, 97.6% by population); 1,908 more confirmed to have none[^q1]                                                                                                                                                                                  | 98.5% of 272 judged sites correct (95% CI 96.3–99.4)[^audit]                                                                                                                                                                                                                                                                                                                                                                                                           | What is the official website of this town?                                            |
| **Meetings: vendor platforms**    | Meeting dates, agendas, minutes and video links read from Legistar, CivicClerk, eScribe and AgendaCenter                                      | 301,296 meetings: AgendaCenter 203,420 (1,779 governments), CivicClerk 68,230 (397), Legistar 28,461 (157), eScribe 1,185 (10)[^q2]                                                                                                                                                         | Seeded hand check, 50 per platform: AgendaCenter 49/50, CivicClerk 48/50, Legistar 49/50, eScribe 37/37 judged (each CI lower bound 86.5–90.6%)[^vhc]. The errors found were fixed; seeded 20-row re-checks found 0 wrong[^fix]                                                                                                                                                                                                                                        | When does the county board meet next, and where is its agenda?                        |
| **Meetings: own websites**        | The same, read from a government's own meetings page (the stored copy, no new fetch); not yet published                                       | 291,090 rows in 18 states; 216,086 pass our publish checks, in 3,924 governments (48.8M people)[^v12]. All meeting sources together (2026-12-03): 6,891 governments in 50 states, 17.8% by count, 30.1% by population[^q4]                                                                  | Latest check, all 18 states: date and links right in 45 of 49 judged rows (91.8%, CI 80.8–96.8). All 4 errors were the sites' own mislabels; the extractor itself was right 45/45. The previous version scored 98.4% (190/193) on six states. Below our 95% bar, so it stays unpublished[^v12]                                                                                                                                                                         | Which towns in this state posted minutes for their last meeting?                      |
| **Agenda items and votes**        | Each item on an agenda (title, file number, recorded action, outcome) and each member's recorded vote                                         | 577,665 items in 561 governments (11.7% of population); 162,484 with an outcome; 460,573 individual votes on 68,475 items (2026-12-03)[^q6][^q7]. Since then a roll-call pass over the 2026 Legistar items has added about 242,300 votes from about 42,700 items, and is still running[^rc] | Seeded hand check: items CivicClerk 89/95 (CI 86.9–97.1), Legistar 50/50, eScribe 50/50 (CI 92.9–100 each); votes CivicClerk 86/86 (CI 95.7–100), Legistar 50/50[^vhc]. Votes added since: 20/20 match the stored raw answer[^rc]. CivicClerk item lists match the posted agenda PDF for 21,476 meetings (7,282 differ, 1,844 are template agendas); 185,571 CivicClerk items pass that check[^cc2]. Legistar section headings re-shaped: 5,115 rows, check 20/20[^lh] | How did each council member vote on this ordinance?                                   |
| **Officials roster**              | People who hold seats, with the terms the source states; "verified" only where a stated governing term covers every vote they cast            | 5,937 officials in 358 governments (9.2% of population); 14,898 terms in 152 governments; 738 verified in 95 governments (5.3%)[^q9]                                                                                                                                                        | Terms 30/30 against the live source; verified rule 30/30 (CI 88.6–100 each)[^off]                                                                                                                                                                                                                                                                                                                                                                                      | Who held this seat on the day of this vote?                                           |
| **Census finances 2022 and 2024** | Revenue, taxes, spending and debt per government from the Census Bureau's unit files                                                          | 2022: 38,408 governments joined; 2024 sample: 6,584. Together 99.2% by count, 99.9% by population[^q10][^q11]                                                                                                                                                                               | 20/20 rows match an independent parse of the raw file; 8,314 units (2022) are fully imputed by Census and flagged[^fin]                                                                                                                                                                                                                                                                                                                                                | How much property tax did this city collect?                                          |
| **Census employment by function** | Full- and part-time jobs and March payroll by function (police, fire, roads...), 2022. Totals only, no names                                  | 38,074 governments (98.3% by count, ~100% by population)[^q11]                                                                                                                                                                                                                              | 20/20 rows match an independent parse; 31.0% of unit totals are Census imputations, flagged[^emp]                                                                                                                                                                                                                                                                                                                                                                      | How many full-time police employees did this county have?                             |
| **EPA drinking water systems**    | Each public water system, its violations over five years and its latest lead result, joined to the government that owns it                    | 49,342 systems; 13,144 joined to 13,110 governments (33.8% by count, 30.6% by population)[^q12]                                                                                                                                                                                             | 50/50 seeded joins correct (CI 92.9–100); 20/20 village-over-township, 15/15 county[^water]                                                                                                                                                                                                                                                                                                                                                                            | Which system serves this town, and has it had a health-based violation in five years? |
| **Census building permits**       | New housing units permitted per place and county from the Census Building Permits Survey, 2025 annual and monthly from October 2026           | 20,070 place rows, 20,016 joined (99.7%); 19,966 governments (51.7% by count, 79.0% by population). Not yet published[^bps]                                                                                                                                                                 | 6/6 rows read back match the raw Census file; the unjoined rows are consolidated city-counties and statewide rows[^bps]                                                                                                                                                                                                                                                                                                                                                | How many housing units did this town permit last year?                                |
| **Opioid money received**         | Opioid settlement payments to each government, from the three states that publish them as open files, beside what the agendas say was decided | Minnesota, New York and Ohio: 709 of 711 recipients linked; a received-vs-spent table for 872 governments. Not yet published[^orx]                                                                                                                                                          | Matching never guesses: MN 120/120, NY 63/63, OH 526/528, the 2 left held. Each amount is labelled paid, computed from a notice, or projected[^orx]                                                                                                                                                                                                                                                                                                                    | How much settlement money did this county receive, and what did its board decide?     |

## Topic trackers

Ten pilot trackers search the agenda data above for one subject, then keep an item only when its
own official record says so. Each row has a quote, a link to the official record and the sha256
of the stored copy it was checked against. **10,111 rows in all**, after a re-run over the 2026
agenda backfill (4,699 before)[^rerun]. In the re-run every new title was read by hand (one
reader), every stored quote and sha256 matched, and live re-fetch samples passed except 2 items
retitled upstream. The trackers searched the Legistar, CivicClerk and eScribe portals only, so
they lean to larger places; counts show where we loaded data, not where activity is most common.
The checks column describes each tracker's first pass.

| Tracker                      | Rows · governments · states · people served | Checks                                                                                 | Example question                                                   |
| ---------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Data centers[^dc]            | 322 · 228 · 40 · 40.4M                      | Every quote matched the record (181 exact, 28 by keyword, OCR or fields)               | Which governments adopted or extended a data-center moratorium?    |
| Tax incentives[^ti]          | 1,108 · 196 · 38 · 30.2M                    | All 289 quotes in stored copies; hand check 27/30 right as extracted (3 fixed)         | Which abatements were approved this year, and on what terms?       |
| Surveillance tech[^st]       | 779 · 229 · 42 · 40.6M                      | 343/343 quotes in stored copies; 105/105 re-fetched live                               | Which councils approved license-plate readers?                     |
| Opioid settlements[^os]      | 512 · 171 · 32 · 39.2M                      | 246/246 quotes in stored copies; 76/76 source files re-fetched still carry them        | How are counties spending settlement money?                        |
| Energy siting[^es]           | 243 · 97 · 29 · 22.7M                       | 92 of 100 hand-triaged candidates verified                                             | Where are battery-storage moratoria on agendas?                    |
| Immigration enforcement[^ie] | 331 · 91 · 26 · 26.9M                       | 151/151 in stored copies; 36/36 live                                                   | Which counties considered 287(g) agreements?                       |
| Police settlements[^ps]      | 40 · 9 · 7 · 2.9M                           | 34/34 quotes; 24/24 source files byte-identical on re-fetch                            | Which settlements involving a police department reached a council? |
| Local AI[^ai]                | 332 · 150 · 34 · 35.1M                      | 176/176 in stored copies; 78/78 live; 252 quoted findings from attachments and minutes | Which governments adopted a policy on staff use of AI?             |
| No-bid contracts[^nb]        | 3,750 · 256 · 38 · 46.9M                    | 2,041/2,041 quotes exact; hand check 59/60 (CI 91.1–99.7)                              | Which purchases used sole source or an emergency waiver?           |
| Housing and zoning[^hz]      | 2,694 · 299 · 45 · 45.9M                    | 1,129/1,129 in stored copies; 312/312 live; rezoning triage 28/30                      | Which cities changed ADU or short-term rental rules?               |

## How we verify

Every upstream file (a Census zip, an agenda answer, a meeting page) is downloaded once, stored
byte for byte, and registered with its sha256 before anything is read from it[^src]. A value is
recorded only with the source it came from: a website, for example, is a candidate until a check
of the live site accepts it. We measure accuracy on seeded random samples checked by hand, report
the 95% interval and the sample size, and hold back any dataset below the bar (95% for meetings
and essentials, 97% for websites)[^bar]. Tracker rows must quote their own official record word
for word. Receipt pages that show the claim, the quote, the official link and the stored copy's
hash for each item are built and open when the project makes them public[^trust].

## Privacy

Committed evidence, data cards and receipts carry no names of private individuals: plaintiffs,
payees, estates, applicants, residents, or officers named in claims, even when an official agenda
prints them. Public officials acting in office, agencies, companies and law firms may be named.
Redaction lists live outside the repository and builds refuse to run without them[^priv]. The
officials roster stores no contact details[^off]; payroll is carried only as Census totals by
function, never per person[^emp].

## What is not yet here

Meeting coverage from own websites is unpublished until it passes 95%; the latest check (91.8%
on 49 rows) is small and below the bar[^v12]. Agenda items come from 561 governments, all on
vendor portals. Items read from AgendaCenter agenda PDFs scored 92% (CI 85.0–95.9) on 100 seeded
items, below the 95% bar, so none are loaded[^ac]. The 2026 Legistar roll-call pass is still
running[^rc]. Building permits and opioid money received are loaded but not yet published[^bps][^orx]. Officials are verified in 95 governments. The vendor hand
check has 50 rows per platform, too few to show 95% at the 95% level; Legistar rows were checked
against Legistar's own live data, because its PDFs are closed to crawlers; 64 of 150 sampled
CivicClerk votes had no readable minutes[^vhc].

---

[^pop]: Method note at the top of `funder-brief-queries.sql`. Total: 38,736 governments, summed population 569,818,665 (Q11).

[^q1]: Q1. Statuses: found, confirmed none, none found (searched), unresolved.

[^vhc]: `docs/audits/2026-12-vendor-handcheck.md` and its `checks.csv`: 600 seeded rows (seed 20261203), 518 judged, 10 wrong or stale. Errors: CivicClerk template headings and placeholders stored as items (3), CivicClerk item numbers (2), a streaming-test event stored as a meeting, wrong documents posted by the site (3), one meeting cancelled after our last read. CivicClerk stores its catch-all category "General" as a meeting's body (5 of 50 sampled).

[^audit]: `docs/audits/2026-12-accuracy-audit.md`: 300 sampled, 272 judged, 28 unreadable to our crawler; if all 28 were wrong, 90.7%.

[^q2]: Q2. AgendaCenter meetings carry links and dates only, no items.

[^q4]: Q4.

[^q6]: Q6, live rows only (`superseded_at IS NULL`).

[^q7]: Q7.

[^fix]: Results log, "Vendor platforms: hand check, then fixes" (PRs #316, #317, #327): 4,487 CivicClerk and 82 eScribe body names corrected, 523 CivicClerk template headings and placeholders superseded; seeded 20-row re-checks 20/20, 12 + 8 none + 0 wrong, 20/20.

[^v12]: Results log, "Meetings from governments' own websites": page-v12 (PR #320), sample `all18-page-v12-2026-12-seed20261204`, 50 rows, 49 judged; page-v11 (PR #305), sample `wa-az-nc-in-tn-mn-page-v11-2026-12-seed20261204`, 193 judged. Not comparable: different states and sizes.

[^rc]: Results log, "Votes"; Desk task `odw-legistar-rollcalls-2026`, running total at 2026-12-05 06:39 UTC. All votes attributed directly to their own item.

[^cc2]: `docs/audits/2026-12-civicclerk-crosscheck-v2.md` (PR #331); results log, "Agenda items". Recount with Q8 (`projects/gap-map/core/src/agenda-crosscheck.ts`). A consistency check, not a hand check; 20/20 newly matching meetings had every stored item right.

[^lh]: Results log, "Agenda items" (PR #303): 587 meetings re-sectioned from stored answers, 113 heading rows dropped, 20/20 seeded rows match.

[^ac]: Results log, "Agenda items" (draft PR #339, parked).

[^rerun]: Results log, "Topic trackers"; each tracker's `DATA_CARD.md` gives rows, governments, states and people served.

[^bps]: Results log, "New structured sources" (PRs #336, #338; `projects/gap-map/core/src/census-bps.ts`). By type: municipal 66.1% / 92.3%, township 32.4% / 56.3%, county 61.6% / 74.3% (count / population).

[^orx]: `docs/research/opioid-settlements-pilot/RECEIVED.md` and `received_vs_spent.csv` (PR #337); results log, "New structured sources".

[^q9]: Q9. Method: `docs/research/officials-roster/README.md`.

[^off]: `docs/research/officials-roster/README.md` ("30/30 hand check against Legistar's live records"); the verified rule's 30-row check is in PR #298. Office records are stored through a fixed field list with no contact fields (PR #295).

[^q10]: Q10. 2024 is a Census sample survey; each government shows its latest year.

[^q11]: Q11.

[^fin]: `docs/data-card.md`, "Government finances", including the Census Bureau's caution that unit figures are not a time series. Spot check: PR #293 (5 large and 15 seeded-random units).

[^emp]: `docs/data-card.md`, "Government employment and payroll". 20-row check: PR #304.

[^q12]: Q12. A system can serve many places; unjoined systems are mostly private, state, federal or special-district owners, each with a recorded reason.

[^water]: `docs/research/epa-water/README.md`, "Hand check", and `hand-check.csv`.

[^dc]: `docs/research/datacenter-pilot/DATA_CARD.md` and `SUMMARY.md`.

[^ti]: `docs/research/tax-incentives-pilot/DATA_CARD.md`; hand check in `README.md`.

[^st]: `docs/research/surveillance-tech-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^os]: `docs/research/opioid-settlements-pilot/DATA_CARD.md`; `README.md`.

[^es]: `docs/research/energy-siting-pilot/DATA_CARD.md`; `README.md`.

[^ie]: `docs/research/immigration-enforcement-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^ps]: `docs/research/police-settlements-pilot/DATA_CARD.md`; `README.md`.

[^ai]: `docs/research/local-ai-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^nb]: `docs/research/no-bid-contracts-pilot/DATA_CARD.md`; `hand_check.csv`.

[^hz]: `docs/research/housing-zoning-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^q13]: Q13.

[^src]: `.claude/rules/sources.md`; Q13.

[^bar]: `docs/release-checklist.md`, Phase 0.

[^trust]: Receipt and status pages: PRs #280 and #291; they stay closed until the project sets them public.

[^priv]: Project ruling (2026-12-03) applied in PR #287 and PR #291.
