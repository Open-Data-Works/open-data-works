# Self-hosted meeting pages (page-v14): 300-row check — 2026-12-05

A second, larger hand check of meetings read from governments' own pages (extractor page-v14,
23 states), to see whether the release gate holds: the Wilson 95% lower bound must clear 95%.
Machine-readable: `meetings-selfhosted-page-v14-300-2026-12-05.json` (every row's verdict and
note). Earlier check: `meetings-selfhosted-page-v14-2026-12-05.json` (100 rows).

## Result

| Sample                  | Drawn | Judged | Correct | Point     | Wilson 95%      | Clears 95%? |
| ----------------------- | ----: | -----: | ------: | --------- | --------------- | ----------- |
| New 300 (seed 20261207) |   300 |    292 |     278 | 95.2%     | 92.1 – 97.1     | No          |
| Earlier 100             |   100 |     91 |      89 | 97.8%     | 92.3 – 99.4     | No          |
| **Combined 400**        |   400 |    383 |     367 | **95.8%** | **93.3 – 97.4** | **No**      |

New 300: 278 correct, 13 wrong, 1 dead, 8 unclear (not judged).

**The gate does not pass.** The point estimate is above 95%, but the lower bound is 93.3%.
At the observed 95.8% rate the lower bound reaches 95% only near 2,700 judged rows (about 2,300
more); even if every further row were correct it would take 131 more. More sampling alone is not
the likely way through.

## What went wrong (14 errors)

| Cause     | Rows | What it looks like                                                                                                                                                                                                                              |
| --------- | ---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site      |   10 | The page's own label is wrong: a posting date in place of the meeting date (3), another meeting's file under the row (4), a "date moved" or "no meeting held" notice filed as the agenda or minutes (2), an agenda link serving the minutes (1) |
| Extractor |    3 | Date read from a stale file name over the anchor text (New Wilmington PA); agenda published as minutes (Momence IL); a zipped packet from the Packet column published as minutes (North Bonneville WA)                                          |
| Dead      |    1 | Minutes PDF now 404 (TX)                                                                                                                                                                                                                        |

Site errors are faithful copies of what the government published, but the measure is "date and
links right", so they count against the row. The posting-date pattern ("Agenda – July 11th,
2025" for a July 14 meeting) appeared in 3 of 300 PA rows and is the one a cross-check against
the document's own date could catch.

## Method

- **Population:** every publishable page-v14 row (`GET /admin/meetings/extractions?version=page-v14&with_links=1`,
  `publish.publishable`), all 23 states: 229,316 rows, 4,141 governments — the same frame as
  the earlier check. The earlier 100 rows were excluded (frame 229,216).
- **Draw:** strata = state × page host type (wordpress, squarespace, civicplus, drupal, uploads-cms,
  google-drive, video-host, other-cms, other; from the row's URLs), 150 non-empty strata.
  Proportional allocation (largest remainder), seeded mulberry32 shuffle (seed 20261207) within
  each stratum. Proportional allocation makes the sample self-weighting.
- **Fetch:** each row's meetings page and every published link with
  `projects/gap-map/scripts/check-fetch.mjs` (our User-Agent, robots.txt obeyed, ≥ 2 s per host,
  walls recorded, never worked around). 659 URLs: 636 fetched, 11 wall_403, 11 no_answer, 1 404.
- **Judge:** three checker agents read each row against the page text around its link and the
  documents' first pages (scans read as page images), with the same rules as the earlier check:
  correct / wrong (cause=extractor or cause=site) / dead / unclear. Unclear (could not read) is not
  judged. One "wrong" (Stephens City VA, agenda file identical to the minutes) was re-verified by hand.
- **Recorded:** D1 `meeting_checks`, sample `all23-page-v14-300-2026-12-seed20261207`, 300 rows via
  `POST /admin/meetings/checks`.

## By host type

| Host type   | Correct | Wrong | Dead | Unclear |
| ----------- | ------: | ----: | ---: | ------: |
| other       |     131 |     7 |    1 |       6 |
| wordpress   |     121 |     4 |    0 |       2 |
| uploads-cms |      13 |     1 |    0 |       0 |
| squarespace |       8 |     1 |    0 |       0 |
| civicplus   |       3 |     0 |    0 |       0 |
| drupal      |       2 |     0 |    0 |       0 |

No extraction was changed and nothing was published.
