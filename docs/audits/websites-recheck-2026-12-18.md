# Websites found: re-check on 2026-12-18 data, after PRs #14 and #31

A fresh seeded hand check of `status = found` websites on the live directory, now that PR #14
(county-host contact cards, suspended hosting pages and aggregator hosts rejected at verification)
and PR #31 (county roster pages, association hosts, a second check before withdrawing an
unreachable site) are deployed. Read-only: no data changed. Counts and government ids only; the
judged sheet with reasons stays out of git. Benchmark file:
[`directory-websites-found-recheck-2026-12-18.json`](../benchmarks/directory-websites-found-recheck-2026-12-18.json).

## Sample

- Frame: 25,497 active governments with `government_websites.status = 'found'` on 2026-12-18.
- Seed 20261218, same key and size as the 2026-12-14 and 2026-12-15 re-checks. Earlier draws were
  not excluded: their sheets are not kept, and the expected overlap is under one row.
- Each URL fetched once with `projects/gap-map/scripts/check-fetch.mjs` (project user agent,
  robots.txt obeyed, at least 2 s per host). Walls and robots blocks were recorded, not worked
  around, and those rows were not judged.
- Two readers (AI assistants), blind to each other, judged every row; the rule is the one in
  [`directory-v1-2026-12-05.md`](../benchmarks/directory-v1-2026-12-05.md) (a page devoted to the
  government on its county's site counts) as PRs #14 and #31 refine it (a contact card, an
  officer list or a tax page alone does not). They agreed on 98 of 100 rows; the two
  disagreements were settled by a third reading against the stored page.
- Change of judgement: a page for a city on a neighbouring city's site is counted wrong under the
  strict standard (Desk ruling `odw-essentials-standard-strict`, applied by the chief on
  2026-12-18: a page on another government's site is not this government's official website).
  The 2026-12-05 audit counted that same page right under its devoted-page rule.

## Result

| Drawn | Judged | Correct |  Rate | Wilson 95% | Bar | Against the bar | Previous (seed 20261215) |
| ----: | -----: | ------: | ----: | ---------- | --: | --------------- | ------------------------ |
|   100 |     94 |      90 | 95.7% | 89.6–98.3  | 97% | below bar       | 94.4% (84/89), 87.5–97.6 |

- Not judged: 6 (2 no answer, 2 bot walls answering 403, 1 robots.txt crawl delay, 1 page that
  is a script shell with no readable text). If every one were wrong: 90/100 (82.6–94.5).
- Under the 2026-12-05 judgement (the neighbouring-city page counted right): 91/94 (96.8%,
  91.0–98.9). Still below the bar.
- Two correct rows are pages on their county's site that carry the government's own business
  (meetings, minutes, ordinances, forms). If the strict reading were extended to every page on
  another government's site, these would count wrong too: 88/94 (93.6%, 86.8–97.0).
- The point estimate rose again (91.7% → 94.4% → 95.7%); the intervals overlap, so this does not
  show a change. No sample so far clears 97%.

## Failures (4), and the fix for each

Each failing page was run through the current verifier (`assessHomepage`, core at origin/main)
offline, on the bytes fetched for this check.

| Kind                                                                                                                                                                        | Count | Current verifier                               | Fix                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| County page with location, meeting day and officer link only                                                                                                                |     1 | rejects it (`county_host_roster_page`, PR #31) | **Data.** Run the post-#31 requeue of found rows on county hosts (blocked on 2026-12-16, task `odw-reverify-followup`, requeued 0) so verification re-runs with #31's rules; the candidate rule withdraws it.                                                    |
| County page with a history paragraph and the office address                                                                                                                 |     1 | accepts it                                     | **Code.** `countyContactCard` misses a page whose only content beyond the address is history prose. Treat a county-host page with no civic business (meetings, minutes, budgets, ordinances, forms, services) as a contact card, then requeue as above.          |
| Page for a small city on a neighbouring city's site (contact, officers, meeting day; the site's agendas belong to the host city)                                            |     1 | accepts it                                     | **Code.** Counted wrong under the strict standard. The county-host rules only look at county hosts; apply the contact-card and roster rules (or reject outright) on any host that is another government's site.                                                  |
| Site built with a page generator (v0.app) that imitates a CivicPlus site; its agendas page lists meetings with no documents, and its contact details match no other listing |     1 | accepts it (score 1)                           | **Code + research.** Flag pages whose `generator` is a site builder and whose footer claims a vendor that did not serve it, as inconclusive, and send the government back to research (website-research skill, candidate rule) to establish who runs the domain. |

Data fixes go only through the candidate rule (requeue and re-verify), never by writing
`government_websites` directly. Nothing was fixed in this task.

## Limits

- Readers are AI assistants; the third reading was too. No human judged the rows.
- One fetch per row; only the home page (plus one page for one row) was read.
- Unweighted by population.
