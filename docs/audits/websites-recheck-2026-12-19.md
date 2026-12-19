# Websites found: re-check on 2026-12-19 data, after PR #38

A fresh seeded hand check of `status = found` websites on the live directory, after PR #38 (county
history/contact cards, AI site-builder look-alikes and pages on a peer government's site rejected
at verification), the re-verification of 853 county-host, aggregator and peer-host websites it
triggered, and a retry of the 43 of those that were unreachable at that re-check. Read-only: no
data changed by the check. Counts and government ids only; the judged sheet with reasons stays
out of git. Benchmark file:
[`directory-websites-found-recheck-2026-12-19.json`](../benchmarks/directory-websites-found-recheck-2026-12-19.json).

## Before the check: retry of the unreachable re-checks

The 2026-12-18 requeue withdrew 853 websites for re-verification; 43 came back `unreachable`
(33 timeouts from Cloudflare's network, 9 Cloudflare 526 answers from one county host, one 530,
one 480), most within a few minutes on the same county hosts. Each was checked again on
2026-12-19 through the candidate path (`POST /admin/websites/verify {candidate_ids}`, the cron's
rules; then `verify-external.mjs --ids` from outside Cloudflare for those still unreachable). The
requeue route (`requeue.mjs`) was not usable: it only takes accepted candidates.

| Retried | Accepted | Rejected (`county_host_roster_page`) | Inconclusive | Still unreachable |
| ------: | -------: | -----------------------------------: | -----------: | ----------------: |
|      43 |       36 |                                    6 |            0 |                 1 |

35 governments got their website back (one accepted candidate is an alternate: its government
already had a website). The one still unreachable answers HTTP 480 and is not in the external
checker's queue. So most of those failures were passing outages, not dead sites. `/v1/coverage`
websites: 25,207 (2026-12-18) → 25,241 before the draw, a net gain of 34: the cron's own
verifications in between account for the difference of one.

## Sample

- Frame: 25,241 active governments with `government_websites.status = 'found'` on 2026-12-19.
- Seed 20261219, same key and size as the 2026-12-14, 2026-12-15 and 2026-12-18 re-checks (hash of
  `governments.rowid`; the 2026-12-18 draw was reproduced with this query before drawing).
  Earlier draws were not excluded.
- Each URL fetched once with `projects/gap-map/scripts/check-fetch.mjs` (project user agent,
  robots.txt obeyed, at least 2 s per host). Walls were recorded, not worked around, and those rows
  were not judged.
- Two readers (AI assistants), blind to each other, judged every row from the stored page under
  the rule of the 2026-12-18 check: a page devoted to the government on its county's site counts
  when it carries the government's own business; a contact card, officer list or tax page alone
  does not; a page on a peer government's site does not (Desk ruling
  `odw-essentials-standard-strict`). They agreed on 99 of 100 rows; the one disagreement was
  settled by a third reading against the stored page.

## Result

| Drawn | Judged | Correct |  Rate | Wilson 95% | Bar | Against the bar | Previous (seed 20261218) |
| ----: | -----: | ------: | ----: | ---------- | --: | --------------- | ------------------------ |
|   100 |     89 |      86 | 96.6% | 90.6–98.8  | 97% | below bar       | 95.7% (90/94), 89.6–98.3 |

- Not judged: 11 (6 bot walls answering 403, one each answering 429, 202 and a 200 challenge, 1 no
  answer, 1 page that is a script shell with no readable text). If every one were wrong: 86/100
  (77.9–91.5).
- No sampled row was a page on a peer government's site, an aggregator or a generated look-alike:
  none of the 2026-12-18 failure kinds recurred.
- The point estimate rose again (91.7% → 94.4% → 95.7% → 96.6%); the intervals overlap, so this
  does not show a change. No sample so far clears 97%.

## Failures (3), and the fix for each

Each failing page was run through the current verifier (`assessHomepage`, core at origin/main
eed66fc) offline, on the bytes fetched for this check, and its stored verdict read from
`website_candidates`. Nothing was fixed in this task.

| Kind                                                                                 | Count | Current verifier                                                                                                                   | Fix                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | ----: | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| County page for a small city: clerk's email, council roster and the meeting day only |     1 | accepts it (re-verified 2026-12-18 under PR #38's rules)                                                                           | **Code.** `countyNoBusinessCard` counts any "meeting" word as the government's business, so a roster with a meeting time survives. Count only business the page carries (agendas, minutes, budgets, ordinances, forms, notices as links or documents), not a meeting schedule line; then requeue county-host websites. |
| Festival and tourism site run by a community association, sharing the town's name    |     1 | page alone: inconclusive (`no_government_evidence`); stored: accepted because a state directory lists the URL (`directory_listed`) | **Code.** A listing should not vouch for a page that names another operator (an association, chamber or business as the site's owner or only contact); send the government back to research instead.                                                                                                                   |
| Hotel and wedding venue whose name is the village's name                             |     1 | accepts it (score 1: the place name is in the title and the host)                                                                  | **Code.** A page whose title is about a commercial venue (weddings, hotel, lodging, events) and that carries no civic words is not accepted on a name match alone: inconclusive, back to research.                                                                                                                     |

Data fixes go only through the candidate rule (requeue and re-verify, or an audit rejection),
never by writing `government_websites` directly.

## Limits

- Readers are AI assistants; the third reading was too. No human judged the rows.
- One fetch per row; only the home page was read.
- Unweighted by population.
