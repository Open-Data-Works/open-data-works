# Self-hosted meeting pages, page-v16: 300-row check — 2026-12-05

A fresh hand check of the rows the page-v16 extractor and the exact-date document gate publish
(PRs #368, #369). Machine-readable: `meetings-selfhosted-page-v16-300-2026-12-05.json` (every row's
verdict and note). Earlier: `meetings-selfhosted-page-v14-docgate-300-2026-12-05.md`.

## Result

| Sample                                | Drawn | Judged | Correct | Point     | Wilson 95%      | Clears 95%? |
| ------------------------------------- | ----: | -----: | ------: | --------- | --------------- | ----------- |
| page-v16, 300 (seed 20261212)         |   300 |    292 |     287 | **98.3%** | **96.1 – 99.3** | **Yes**     |
| page-v14 document gate, 300 (earlier) |   300 |    292 |     288 | 98.6%     | 96.5 – 99.5     | Yes         |

287 correct, 5 wrong, 8 unclear (not judged). If every unclear row were wrong: 287/300 = 95.7%.

## What publishes

3,988 rows from 1,439 governments covering 20,104,401 people (live api, page-v16, 2026-12-05).
Withheld and kept in D1: 224,903 with no read document that fits, 84,693 on links, 16 contradicted
by a document, 5 with one file under both links.

## What went wrong (5 errors)

| Row                                  | Cause     | What                                                                                                                     |
| ------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------ |
| Village of Wilmington IL, 2025-07-15 | directory | The directory gives this Greene County village (pop. 89) the City of Wilmington's site (Will County).                    |
| Village of Wilmington IL, 2024-07-02 | directory | Same: the City of Wilmington's council minutes.                                                                          |
| Village of Elba NY, 2019-12-26       | directory | The directory gives the village the Town of Elba's site; these are the Town's minutes.                                   |
| Village of Elba NY, 2026-01-02       | directory | Same: the Town of Elba's organizational meeting agenda.                                                                  |
| Lawrence County TN, 2025-09-02       | extractor | "Agenda Meeting - 9/2/25" on the minutes page is a committee named "Agenda Meeting"; its minutes filled the agenda slot. |

The four directory errors are the website directory's, not the meetings extractor's: each
government's accepted website is another government's with the same name. The document gate's
other-government test cannot see it (the documents name "Wilmington" and "Elba").

Unclear (8): seven rows publish a second document that was never read (a .docx, a packet, or a
PDF not yet reached), so it has no stored text; in each the other document fits. One Texas county
minutes file's stored first page is the meeting notice (county minute books often open with it).

## Method

- **Population:** the publishable page-v16 rows (3,988) minus any whose government and date were
  judged in an earlier sample (355): frame 3,633.
- **Draw:** strata = state × page host type (92 non-empty strata), proportional allocation,
  largest remainder, seeded mulberry32 shuffle (seed 20261212) within each stratum.
- **Evidence: stored copies only.** No site or document was fetched. Each row's meetings page was
  read back from its stored snapshot (270 pages) and the text around each published link
  extracted; each published document was judged from its stored page-1 text, or its stored PDF
  rendered to an image for scans (16). A link that died after its last check cannot be seen this
  way; the link sweep's 30-day rule covers that.
- **Judge:** three checker agents with written rules (correct / wrong with cause / unclear); the
  builder re-read every wrong row and checked both wrong-government cases against D1 governments.
- **Recorded:** D1 `meeting_checks`, sample `all23-page-v16-300-2026-12-seed20261212`, 300 rows
  via `POST /admin/meetings/checks`.

## By host type

| Host type   | Correct | Wrong | Unclear |
| ----------- | ------: | ----: | ------: |
| other       |     125 |     2 |       2 |
| wordpress   |     124 |     3 |       4 |
| uploads-cms |      31 |     0 |       2 |
| civicplus   |       4 |     0 |       0 |
| drupal      |       3 |     0 |       0 |

Nothing was published.
