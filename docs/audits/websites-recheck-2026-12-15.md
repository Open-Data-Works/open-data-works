# Websites found: re-check after PR #14, 2026-12-15

A fresh seeded hand check of `status = found` websites, run after PR #14 (county-host contact
cards, suspended hosting pages and aggregator hosts rejected at verification) went live and 8
listing-page sites were withdrawn. Read-only: no data changed. Counts only; the check sheet
with names stays out of git.

## Sample

- Frame: 25,522 active governments with status `found` on 2026-12-15.
- Seed 20261215, same key and size as the 2026-12-14 re-check (PR #12), with that draw's 100
  rows excluded, so the two samples are disjoint.
- Each URL fetched once with `projects/gap-map/scripts/check-fetch.mjs` (project user agent,
  robots.txt obeyed, at least 2 s per host). Walls and robots blocks were recorded, not worked
  around, and those rows were not judged.

## Result

| Drawn | Judged | Correct |  Rate | Wilson 95% | Bar | Against the bar | Previous (seed 20261214) |
| ----: | -----: | ------: | ----: | ---------- | --: | --------------- | ------------------------ |
|   100 |     89 |      84 | 94.4% | 87.5–97.6  | 97% | below bar       | 91.7% (77/84), 83.8–95.9 |

- Not judged: 11 (5 bot walls answering 403, 2 robots.txt, 2 no answer, 2 other walls). If
  every one were wrong: 84/100.
- Strict reading: one Kansas township's URL is the county election office's page for it, holding
  the township's budgets, annual reports and officers. Judged correct (it is more than a contact
  card, the line PR #14 draws); counted wrong it gives 83/89 (93.3%, 86.1–96.9).

## Failures (5)

| Kind                                             | Count |
| ------------------------------------------------ | ----: |
| County page listing the township's officers only |     2 |
| County page that is a contact card               |     1 |
| County property-tax page for a town              |     1 |
| State association of counties directory page     |     1 |

All five were accepted between 2026-10-08 and 2026-10-15 and have not been re-verified since. PR
#14's guards run at verification, so they never saw these rows. Same failure kinds as seed
20261214: county-host pages and aggregators are still the whole error.

## How to read it

- The point estimate rose from 91.7% to 94.4%. The intervals overlap; this does not show a
  change. Neither sample clears 97%.
- PR #14 stops new bad rows but does not remove old ones. A re-verify pass over found rows on
  county hosts and known aggregator hosts, with PR #14's rules, targets every failure seen in
  both samples.

## Limits

- One reader, an AI assistant; verdicts not re-judged by a second reader.
- One fetch per row; a page that was down briefly is counted as not judged.
- Unweighted by population.
