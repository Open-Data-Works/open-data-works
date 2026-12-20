# Essentials accuracy re-check, 2026-12-20

A fresh seeded hand check of the seven published civic-essential bands, on the data as it stands on
2026-12-20, with the same strict standard as the [2026-12-14 re-check](../accuracy-recheck-2026-12-14/README.md)
(Desk ruling `odw-essentials-standard-strict`). Read-only: no data changed. Counts and ids only
here; the extracts the readers saw and their reasons stay out of git. The numbers feed
`release/v1/TRUST.md` and `/accuracy` through `docs/benchmarks/directory-essentials-*-recheck-2026-12-20.json`.

## Sample

- Frame: each category's published locations (`government_essentials.status = 'found'`, its
  confirmed location): budget 10,012; elections 13,754; meetings 17,872; notices 14,328;
  ordinances 15,235; permits 13,842; records 8,825.
- Seed 20261220. Key `((location id + 20261220) * 2654435761) % 4294967291`, ordered by key then id;
  the first 80 per category (150 for ordinances, where Municode is not fetched while its crawling
  is paused and many vendor pages answer 403). Earlier draws were not excluded (their sheets are
  not kept); one location per government per category.
- Each URL fetched once with `projects/gap-map/scripts/check-fetch.mjs` (project user agent,
  robots.txt obeyed, at least 2 s per host). Walls and robots blocks were recorded, never worked
  around; those rows are not judged.
- Two readers (AI assistants), blind to each other, judged every row from an extract of the stored
  page (title, headings, text, links) under one written rubric: the strict rules of the 12-14 check
  (single item, one board or one kind of permit, hub with no documents, placeholder, state portal,
  another government, off topic, dead page; borderline counted against).
- Third reading: 119 rows, every disagreement (30) and every row either reader failed as empty,
  placeholder, single item, off topic or other, were read again by a third reader (a stronger
  model) with the page also rendered once in a headless browser (`scripts/lib/render.mjs`
  etiquette: our user agent, robots.txt for every request, one page view). Many government sites
  build news and document lists by script; the third reading stands for those rows.

## Results

Gate: 95% and at least 60 judged; "meets gate" means the Wilson 95% lower bound is at or above it.

| Category           | Drawn | Judged | Correct |  Rate | Wilson 95% | Against the bar | 2026-12-14    |
| ------------------ | ----: | -----: | ------: | ----: | ---------- | --------------- | ------------- |
| Budget & finance   |    80 |     74 |      61 | 82.4% | 72.2–89.4  | below bar       | 77.1% (64/83) |
| Elections          |    80 |     79 |      67 | 84.8% | 75.3–91.1  | below bar       | 85.4% (76/89) |
| Meetings           |    80 |     78 |      63 | 80.8% | 70.7–88.0  | below bar       | 83.3% (65/78) |
| Notices & news     |    80 |     76 |      50 | 65.8% | 54.6–75.5  | below bar       | 70.1% (61/87) |
| Ordinances & code  |   150 |    113 |      86 | 76.1% | 67.5–83.0  | below bar       | 83.6% (46/55) |
| Permits & licenses |    80 |     78 |      54 | 69.2% | 58.3–78.4  | below bar       | 69.9% (58/83) |
| Public records     |    80 |     76 |      60 | 78.9% | 68.5–86.6  | below bar       | 76.3% (61/80) |

No category moved outside the 12-14 interval: the verify cron and auto-requeue since then did not
change the published bands measurably. Ordinances is measured this time (113 judged; 37 not judged:
16 Municode, 18 walls, 1 no answer, 2 unreadable).

## Error kinds

Wrong and uncertain rows by kind (one kind per row, the deciding reading's):

| Category           | Kinds                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| Budget & finance   | other 3; narrow 3; no_documents 2; off_topic 2; single_item 1; wrong_government 1; state_portal 1             |
| Elections          | single_item 5; dead_404 4; no_documents 2; state_portal 1                                                     |
| Meetings           | narrow 5; other 3; stale_platform 3; placeholder 2; no_documents 1; wrong_government 1                        |
| Notices & news     | placeholder 10; single_item 9; other 3; off_topic 2; no_documents 1; narrow 1                                 |
| Ordinances & code  | single_item 6; dead_404 5; narrow 5; off_topic 4; placeholder 4; no_documents 2; other 1                      |
| Permits & licenses | narrow 15; no_documents 5; single_item 3; other 1                                                             |
| Public records     | no_documents 4; narrow 3; single_item 3; off_topic 2; state_portal 1; wrong_government 1; dead_404 1; other 1 |

Across the seven categories the largest kinds are: one kind of permit, one board or one item
(narrow and single item, 59 rows); hubs, office and listing pages with nothing on them
(no documents and placeholder, 33, notices above all: empty News Flash and news-list
templates); dead pages (10 answering 404, nine of them confirmed in October or November); state portals and other
governments' pages (6). Meetings also has 3 stale platforms (an AgendaCenter or archive the government left).

## Why the bands did not move: old verdicts

On 2026-12-20 every published elections, meetings, ordinances and records location, 12,587 of
13,842 permits, 3,942 of 14,328 notices and 1,466 of 10,012 budget locations carried a verdict given
before 2026-12-16. The strict guards of 2026-12-15 (PR #16, ops query 28) were never applied to the
old verdicts: the cron's auto-requeue drained only the notices, permits (by label) and budget
cohorts. Pages that died after they were confirmed are also still published, since nothing re-verifies a
confirmed location.

## What the verifier does with the failing rows

Each judged page was replayed offline through `checkPage` on this branch, on the bytes fetched for
the check (compacted and capped as the cron does). "Rejects" counts failing rows the verifier would
now reject on re-verification (the 404s included), "false rejects" correct rows it would reject.

| Category           | Failing | Rejects | False rejects |
| ------------------ | ------: | ------: | ------------: |
| Budget & finance   |      13 |       1 |             0 |
| Elections          |      12 |       7 |             0 |
| Meetings           |      15 |       0 |             1 |
| Notices & news     |      26 |       3 |             0 |
| Ordinances & code  |      27 |       6 |             0 |
| Permits & licenses |      24 |       5 |             0 |
| Public records     |      16 |       2 |             0 |

The one false reject is a council meetings schedule page the readers judged right while it names
no document (`meetings_no_documents`, an existing guard).

## Fixes in this branch

- **Strict cohort in the cron.** `essentials-auto-requeue.ts` now drains ops query 28 (elections,
  meetings, ordinances, records confirmed before 2026-12-16, active governments) after the existing
  cohorts, so every old verdict is re-judged under the strict guards, and dead pages are rejected
  on the way. About 55,000 locations at the cron's pace (`ESSENTIALS_VERIFY_BATCH` 15 per odd
  minute) take a few days.
- **Notices:** a CivicPlus News Flash page (CivicAlerts.aspx, /m/newsflash) that links no item is
  an empty template (`notices_no_posts`); "no open/pending notices at this time" reads as empty.
- **Permits:** burial, pistol, dredge-and-fill and fire permits are one kind of permit
  (`single_permit`; "fire" only when "permit" follows).
- **Records:** "Requesting Records & Information" names the request process (it was failed as
  `body_match_only`).
- **Meetings platform:** a confirmed research find on a vendor portal (platform re-discovery, PR
  #41) is published before the crawl's find. Research finds carry no score and lost to the stale
  portal: Rockport TX and 21 other governments published an old AgendaCenter while their current
  CivicClerk or Legistar portal was confirmed.

## Left for later (not fixed here)

- Most narrow and single-item failures are judgement, not shape: a building-permit-only page, a
  zoning-only ordinance page, a news list with one post, a meetings page for one committee. Rules
  for them would reject right pages too; the remaining gap needs a better picker among confirmed
  locations (a hub over a sub-page) or reading with a model under the AI-reader framework.
- Notices: news lists with one or two stale posts (9) and empty script-built lists other than
  News Flash (Revize `newslist.php`, several WordPress themes).
- A periodic re-verify of old confirmations (age-based), so dead pages leave without a guard change.

## Limits

- AI assistants did all readings; the third reading used a stronger model, not a person.
- Readers saw an extract (text capped near 3,500 characters, 90 links), not the page; some said
  they read only the first part of long extracts. The third reading saw the full rendered text.
- Several categories' judgement is close to the line between "the category's page" and "a page
  about the category" (a building permits page, a single board's minutes). The strict reading counts
  those against; the borderline count is in each benchmark file.
- The offline replay is the verifier on stored bytes; the live re-verification fetches again and
  may see a different page.
