# Self-hosted meeting pages with the document gate: 300-row check — 2026-12-05

The chief's ruling B (tasks/odw-meetings-pages-date-gate): a meeting read from a government's own
page publishes only when its agenda or minutes document was read and its first page fits the row.
This is a fresh hand check of the rows that gate lets through, to see whether the release bar
holds: the Wilson 95% lower bound must clear 95%.
Machine-readable: `meetings-selfhosted-page-v14-docgate-300-2026-12-05.json` (every row's verdict
and note). Earlier checks without the gate: `meetings-selfhosted-page-v14-300-2026-12-05.md`.

## Result

| Sample                                | Drawn | Judged | Correct | Point     | Wilson 95%      | Clears 95%? |
| ------------------------------------- | ----: | -----: | ------: | --------- | --------------- | ----------- |
| Document gate, 300 (seed 20261211)    |   300 |    292 |     288 | **98.6%** | **96.5 – 99.5** | **Yes**     |
| Without the gate, combined 400 (#359) |   400 |    383 |     367 | 95.8%     | 93.3 – 97.4     | No          |

288 correct, 4 wrong, 0 dead, 8 unclear (walls or no answer; not judged).

**The gate passes.** It does so by publishing far fewer rows: only rows whose document was read.

## What publishes now

|                              |      Rows |       Governments |     Population |
| ---------------------------- | --------: | ----------------: | -------------: |
| Links pass (the old gate)    |   229,278 | 4,141 (old count) |              — |
| **Document gate (ruling B)** | **4,011** |         **1,443** | **20,115,190** |

Withheld from the link-passing rows (kept in D1, never deleted): 225,240 with no document read
that fits (never read, a scan, not a PDF, or no date found), 14 where a document contradicts the
row, 7 where a document is a cancelled / moved / no-meeting notice, 6 where agenda and minutes
are one stored file.

The set grows as documents are read. 7,583 documents have been answered (4,870 with text); the
three runs on 2026-12-05 stopped at the approved 3 GB storage cap (3.218 GB stored). Raising it
is the principal's call (option A).

## What went wrong (4 errors)

| Row                           | Cause     | What                                                                                                                                                                              |
| ----------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Union City PA, 2026-10-26     | extractor | The link "Minutes for October 26, 2026 (Agenda)" (file `minutes-2026-10-26-agenda-….pdf`) filled the minutes slot; it is the posted agenda. The real minutes are a separate link. |
| Hiram GA, 2023-04-24          | extractor | Date read from the link text "Work Session Agenda amended 04.24.23"; the meeting was April 25. The gate allows a day of slack, so the agenda's own "April 25" passed as fitting.  |
| Cressona PA, 2025-10-07       | site      | The page's "Agenda – October 7th, 2025" serves that meeting's minutes.                                                                                                            |
| Wysox Township PA, 2025-09-28 | site      | The page says "09-28-25 Special Meeting Minutes"; the minutes say September 29 (the 28th was a Sunday). One day: inside the gate's slack.                                         |

Two of the four are inside the gate's one-day date slack (`DATE_SLACK_DAYS`); one is a link text
naming both kinds. Candidates for a next extractor version, not changed here.

## Method

- **Population:** the rows the document gate publishes, computed from the deployed api's link
  gate and document verdicts with ruling B applied as the branch's `publishableMeeting` does
  (the branch is not deployed yet): 4,011 rows. The 7 rows judged in earlier checks were
  excluded (frame 4,004).
- **Draw:** strata = state × page host type, 63 non-empty strata drawn; proportional allocation
  (largest remainder), seeded mulberry32 shuffle (seed 20261211) within each stratum.
- **Fetch:** `projects/gap-map/scripts/check-fetch.mjs` (our User-Agent, robots.txt obeyed,
  ≥ 2 s per host, walls recorded and never worked around): 639 URLs, 625 fetched, 11 wall_403,
  2 no_answer, 1 wall_202.
- **Judge:** three checker agents read each row against the page text around its link and the
  documents' first pages (scans rendered as images), with the earlier checks' rules. The builder
  re-read both extractor errors and four borderline correct rows.
- **Recorded:** D1 `meeting_checks`, sample `all23-page-v14-docgate-300-2026-12-seed20261211`,
  300 rows via `POST /admin/meetings/checks`.

## By host type

| Host type   | Correct | Wrong | Unclear |
| ----------- | ------: | ----: | ------: |
| other       |     127 |     3 |       5 |
| wordpress   |     125 |     1 |       3 |
| uploads-cms |      29 |     0 |       0 |
| civicplus   |       4 |     0 |       0 |
| drupal      |       3 |     0 |       0 |

No extraction was changed and nothing was published. The rows were extracted by page-v14; the
page-v15 extractor on this branch takes effect when it is deployed and re-run.
