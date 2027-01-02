# Meetings from governments' own websites: 400 checked (2026-12-25)

A blind check of `odw-meeting-pages.csv` in the public files of 2026-12-25: 355,049 meetings of
6,415 governments. 400 rows, at most one a government, in seeded order (seed 20261225; the exact rule
is in the benchmark files). Rows an earlier check judged and the one row on Legistar were left out.

| Field      | Judged | Right |  Rate | 95% interval  | 95% bar                               |
| ---------- | -----: | ----: | ----: | ------------- | ------------------------------------- |
| Government |    323 |   322 | 99.7% | 98.3 to 99.9% | passes, the whole interval above it   |
| Date       |    323 |   316 | 97.8% | 95.6 to 98.9% | passes, the whole interval above it   |
| Body       |     95 |    92 | 96.8% | 91.1 to 98.9% | the rate passes, the low end does not |
| Links      |    410 |   394 | 96.1% | 93.8 to 97.6% | the rate passes, the low end does not |

Links are counted one by one: agenda links 173 of 183 (94.5%, 90.2 to 97.0%), just under the bar, minutes links 221 of 227 (97.4%, 94.4 to 98.8%). Agenda links are the weak spot.
Body covers only rows with a board name, 27% of the file.

## How

- The documents behind each row's links were fetched for the check: honest User-Agent, robots.txt
  first, one request a site at a time. 326 rows had a document we could open. The other 74 are not
  judged for government, date or body: 55 on sites or file hosts that refuse us, 13 that gave no
  answer, 2 dead, 2 too large, 2 closed by robots.txt. Accuracy there may differ.
- Two readers on different models judged every row alone. They saw the published values, the start of
  each document (or its first page as a picture) and the website's words around the link. They
  differed on 6 of 1,158 values; the session that ran the check settled those.
- **Wrong and unclear both count against.** Documents nobody could read (3) are not judged.
- As a test of the readers, a script looked for the published date in every document's text. It was
  there in 243 rows; 75 are scans. In the other 8 the readers had flagged 6, and 2 are a
  misprint and a badly recognised scan.

## What was wrong, by cause

| Cause                                                       | Values | In the whole file                                                    |
| ----------------------------------------------------------- | -----: | -------------------------------------------------------------------- |
| Link opens a page with the file one click away              |      6 | about 4,500 rows, estimated (corrected, see below the table)         |
| Website's own label gives another day than the document     |      4 | cannot be seen without opening the document                          |
| Link opens another meeting's document                       |      3 | same                                                                 |
| Dead link (404)                                             |      3 | not counted                                                          |
| Board taken from a heading, the document is another board's |      2 | same as the labels                                                   |
| Committee's meeting named "City Council"                    |      1 | at most 157 rows (22 governments) of a loose pattern                 |
| Minutes or synopsis behind the agenda link                  |      2 | at least 41 rows (5 governments), seen in the file name              |
| Our date is not the one in the link's title                 |      1 | 208 rows (26 governments); 173 of them on two sites: **ours to fix** |
| Separate water authority on its borough's site              |      1 | at most 440 rows (50 governments) of a loose pattern                 |
| Other (packet files, a document without a date)             |      3 | not counted                                                          |

**Correction (2026-12-25, later the same day):** this table first said about 15,400 rows had the file
one click away. That is the number of rows (on 717 governments' sites) whose link does not look
like a file. A trial of 100 of those sites, one row each, found the file one click away on 34. On
24 the page itself was the document, 16 links opened the file directly, 11 pages held little text and
15 gave no page. Weighted by each site's rows, the file is one click away for about 29%, or 4,500
rows. It is a rough estimate from one row per site.

In those 173 rows we published the date in the file name (often the day it was posted or signed) though
the link's title gives the meeting date. Most of the other 35 are typing errors on the websites
themselves, so a rule must not simply prefer the title.

"At most" counts come from word patterns over the file and hold right rows too.
"Date" and "Link" share one case: a county's link opens another day's minutes, so its date could not
be confirmed.

The results by row (ids and verdicts only) are in `docs/benchmarks/meetings-own-website-400-*-2026-12-25.json`.
