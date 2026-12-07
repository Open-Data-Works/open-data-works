# Results log, 2026-12-03 to 2026-12-05

Accuracy checks, fixes and loads finished since the funder brief's queries ran (2026-12-03). Each
entry copies the numbers from the task's own report and names the pull request that holds the
code. No new database queries were run for this log. Nothing here is published.

"Seeded" means the sample was drawn in a fixed, repeatable random order (the seed is given).
Intervals are 95% Wilson intervals.

## Summary

| Area                             | Result                                                                                       | Status                 |
| -------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------- |
| Vendor meetings, items, votes    | Hand check 518 judged of 600, 10 wrong or stale; the found errors fixed and re-checked 20/20 | Fixed, live            |
| Own-website meetings, page-v11   | 190/193 = 98.4% (95.5–99.5) on six new states                                                | Superseded by v12      |
| Own-website meetings, page-v12   | 45/49 = 91.8% (80.8–96.8) across all 18 states; extractor-only 45/45                         | Unpublished, below bar |
| Legistar item sections           | 5,115 rows re-sectioned, 113 heading rows dropped; check 20/20                               | Live                   |
| CivicClerk cross-check v2        | Publishable CivicClerk items 175,667 → 185,571 (+9,904); 20/20 flips right                   | Live, unpublished      |
| AgendaCenter PDF items           | 92/100 = 92% (85.0–95.9)                                                                     | Parked, not loaded     |
| Legistar roll calls, 2026        | About 242,300 votes from about 42,700 items so far; check 20/20                              | Running                |
| Local AI tracker, attachments    | 252 quoted findings in 117 rows                                                              | In the data card       |
| Topic trackers re-run            | 4,699 → 10,111 rows                                                                          | In the data cards      |
| Census Building Permits Survey   | 19,966 of 38,633 active governments (51.7%; 79.0% by population)                             | Loaded, unpublished    |
| Opioid settlement money received | 709 of 711 recipients linked; 872-government received-vs-spent table                         | Loaded, unpublished    |

## Vendor platforms: hand check, then fixes

**Hand check** (2026-12-03; [`2026-12-vendor-handcheck.md`](2026-12-vendor-handcheck.md), PR #313).
600 seeded rows (seed 20261203), 518 judged, 10 wrong or stale. Meetings: AgendaCenter 49/50,
CivicClerk 48/50, Legistar 49/50, eScribe 37/37 judged. Items: CivicClerk 89/95 (86.9–97.1),
Legistar 50/50, eScribe 50/50. Votes: CivicClerk 86/86, Legistar 50/50.

**Fixes** (2026-12-04; PRs #316, #317, #327; Desk task `odw-vendor-fixes-from-audit`). Each fix
re-shaped rows from the stored answers, with no new requests to the vendors.

- eScribe meetings: 82 of 1,185 rewritten (63 undecoded HTML entities in body names, 19 old
  catch-all bodies set to none). No escaped names left. Seeded 20: 20/20 right.
- CivicClerk meetings: 4,487 body names corrected; the catch-all "General" is no longer stored as
  a body (0 left). A second dry run finds 0 changes. Seeded 20: 12 bodies right, 8 none, 0 wrong.
- CivicClerk items: 523 template headings and placeholder rows in 138 meetings superseded (kept,
  not deleted). Seeded 20: 20/20 right. Seven "See Uploaded Agenda" rows remain in meetings whose
  agendas are not final; the loader drops them when it re-reads those meetings.
- A heading rule kept by PR #327: a short underlined title naming something the meeting receives
  ("Administrative Approvals") stays an item. A post-deploy dry run on the 9 affected meetings
  shows 0 changes.

## Meetings from governments' own websites

The extractor reads each government's stored meetings page; nothing is fetched again. Rows are
links paired with a date. A row is right when its date and its links match the official record.
Errors caused by the site itself (a wrong file posted, a date that contradicts the file) count as
wrong; their share is shown separately.

**page-v11** (2026-12-03; PR #305; Desk task `odw-meetings-selfhosted-v11`). 18 states, 4,539
pages, 292,168 rows; 215,609 publishable rows in 3,919 governments (48.8M people). Seeded sample
`wa-az-nc-in-tn-mn-page-v11-2026-12-seed20261204`, the six newest states: 200 rows, 193 judged.
Date and links right 190/193 = 98.4% (95.5–99.5), up from 93.2% (88.5–96.1) under page-v10. Site
mislabels 2/193 = 1.0%. Extractor-only 190/191 = 99.5% (97.1–99.9).

**page-v12** (2026-12-04; PR #320; Desk task `odw-meetings-v12-cancellations`). Cancellation
notices no longer give a row; a row naming another board leaves the body empty; "MTG-MIN" files
are minutes. 18 states, 4,539 pages, 291,090 rows; **216,086 publishable rows in 3,924
governments (48.81M people)**. Seeded sample `all18-page-v12-2026-12-seed20261204`, all 18
states: 50 rows, 49 judged. Date and links right **45/49 = 91.8% (80.8–96.8)**. All 4 errors were
site mislabels (8.2%): an agenda filed under Minutes, a 2024 file linked under 2023, a page that
serves another borough's agenda, and a committee row linking a special meeting's minutes.
Extractor-only 45/45 = 100% (92.1–100). Named bodies 19/19 right.

The v11 and v12 figures are not comparable: v11 sampled 6 states (193 judged), v12 all 18 (49
judged). The v12 sample is small. Own-website meetings stay unpublished until a check clears the
95% bar.

## Agenda items

**Legistar section headings** (2026-12-03; PR #303; Desk task `odw-legistar-headings-4`). Four
heading patterns fixed with real fixtures. Re-shaped from stored answers (no Legistar traffic):
587 meetings, 5,115 rows re-sectioned, 113 heading rows dropped. A confirming dry run over all
28,461 Legistar meetings finds 0 changes. Seeded 20 live rows against the stored answers: 20/20
match on title, number, section and outcome. Numbered procedural rows ("I. CALL TO ORDER") are
still kept as items.

**CivicClerk cross-check v2** (2026-12-04; PR #331;
[`2026-12-civicclerk-crosscheck-v2.md`](2026-12-civicclerk-crosscheck-v2.md)). Compares each
meeting's item list with the agenda PDF the clerk posted. 335 blank rows superseded. 9,964
meetings re-checked: 838 now match, 1,844 are template agendas, 7,281 held. Publishable CivicClerk
items rose from 175,667 to **185,571 (+9,904)**. All CivicClerk meetings now: 21,476 match, 7,282
mismatch, 1,844 template, 633 unreadable, 319 unchecked. Seeded 20 newly matching meetings: 20/20
have every stored item right. This is a consistency check against the posted agenda, not a hand
check.

**AgendaCenter PDF items** (2026-12-04; draft PR #339, not merged; Desk task
`odw-agendacenter-pdf-items`). Parked. A fresh seeded sample of 100 items scored **92% (85.0–95.9)**;
earlier rounds 88%, 80%, 92%, 94%. The 95% bar is not met, so nothing was loaded. About 61–68% of
meetings yield items; 9–16% are scans with no text; 15–17% are unnumbered agendas. Remaining errors
are a long tail of page layouts (side columns, sidebars, wrapped titles).

## Votes

**Legistar roll calls for the 2026 backfill** (started 2026-12-03 15:37 UTC; still running; Desk
task `odw-legistar-rollcalls-2026`; script from PR #237). Running total at 2026-12-05 06:39 UTC:
about **42,700 items read, about 242,300 votes**, of about 80,000 items queued. Every vote so far is
attributed directly to its own item. Legistar request failures: 0. Each answer is stored raw in R2.
Hand check of 20 votes against the stored raw answers: 20/20 name, value and item match. After the
last chunk, vote values such as "Voting Aye", "Yay" and "Voting Nay" are re-normalized from the
stored raw value (PR #308); before-and-after counts will be reported then.

## Topic trackers

**Re-run over the 2026 backfill** (2026-12-03; PRs #309, #310, #311, #322, #324, #325, #328, #330,
#332, #333, #334; Desk task `odw-pilots-rerun-after-backfill`). All ten trackers re-ran over the
live index of about 577,000 items. Rows 4,699 → **10,111**. Every new title was read by hand (one
reader). Every stored sha256 and quote matched. Live re-fetch samples all passed except 2 Ledyard
CT items retitled upstream since we read them. A privacy scan removed private names from
first-pass rows of six trackers. Per-tracker numbers: each tracker's `DATA_CARD.md`.

**Local AI: attachments and minutes** (2026-12-03; PRs #314, #315;
[`../research/local-ai-pilot/DATA_CARD.md`](../research/local-ai-pilot/DATA_CARD.md)). 252 quoted
findings in 117 rows (`attachments.csv`). 33 rows with no recorded outcome now have one from minutes
or the matter history; 59 of 74 purchase or funding rows have an amount, 53 a vendor. Two rows
marked "passed" were a tabling and a referral, now corrected. 219 source files stored, 219/219
sha256 match. One reader only; 8 scanned files were read by OCR.

## New structured sources

**Census Building Permits Survey** (2026-12-04; PRs #336, #338; migration 0030; Desk task
`odw-census-bps-load`; loader `projects/gap-map/core/src/census-bps.ts`). 2025 annual files: 20,070
place rows, 20,016 joined to a government (99.7%); county file 2,916 of 3,029 joined. Active
governments with a 2025 row: **19,966 of 38,633 (51.7% by count, 79.0% by population)**: municipal
66.1% / 92.3%, township 32.4% / 56.3%, county (unincorporated permits) 61.6% / 74.3%. October 2026
monthly file also loaded. Unmatched rows are consolidated city-counties or statewide rows
(Nashville-Davidson, Indianapolis, Honolulu County and others). 6/6 rows read back match the raw
file. Raw files are in R2 with one `source_snapshots` row each.

**Opioid settlement money received** (2026-12-04; PR #337; migration 0031;
[`../research/opioid-settlements-pilot/RECEIVED.md`](../research/opioid-settlements-pilot/RECEIVED.md)).
Only Minnesota, New York and Ohio publish per-government payments as an open bulk file. Matched MN
120/120, NY 63/63, OH 526/528 (Grove City and Gallipolis held, not guessed). Every amount is
labelled paid, computed from a notice, or projected. `received_vs_spent.csv` covers 872
governments: 2 complete on both sides, 6 partial, 678 with no agenda data, 160 in states with no
per-government file. The live database export reproduces the committed CSV.

## Not verified here

- Numbers are copied from task reports; this log re-ran no queries.
- The roll-call pass is still running; its totals will change.
- Local AI attachments and the tracker re-runs had one reader.
