# Directory standard search, live run 2a: 500 governments with even ids

Desk `tasks/odw-directory-standard-search-run-2a` (worker, 2026-12-10). This is the method of live
run 1 (`directory-standard-search.md`, branch `claude/directory-standard-search-run-1`) at 500
governments. A second worker took the odd ids at the same time.

## Run

- **Governments:** the first 500 even government ids in the research queue (pages 0-1499, read
  09:40 UTC). Two walls that run 1 skipped were left out (165616, 172722). Population ranged from
  1,535 down to 282. 37 states; the most were IL 66, MN 46, MO 43, KS 40 and IN 37.
- **Script:** `directory-dossier.mjs --standard --concurrency 10 --ids <file> --before now`.
- **Step 4:** 33 Sonnet researchers of 15 governments each (7 in the last), three at a time. Each
  got the same short brief: the four queries, at most 2 pages opened per government, and the
  dead-site rule.
- **Recording:** `research.mjs propose`, one batch file at a time. The script's leads went in as
  source `standard_search` and step-4 results as source `ai`. `not_found` entries carry the
  script's per-step record plus `web_search`.
- **Blind check:** one Opus checker saw names and places only. The sample was the 10 least
  certain not founds plus 10 drawn at random (seed 20261210). "Least certain" means a fetched
  page named the government and its state or county, or an earlier site did not answer. The
  sample also included 167802, because its researcher reported a search result carrying
  instructions aimed at AI models; the result was ignored.

## Numbers

| Measure             | Result                                                                            |
| ------------------- | --------------------------------------------------------------------------------- |
| Wall time, 500      | **about 96 min**: script 70 min (7,565 fetches), step 4 19 min, blind check 6 min |
| Settled by script   | 12 website leads (2.4%), 1 wall skip                                              |
| Step-4 tokens       | 7,066,693 for 487: **14.5k per government** (147k-224k per researcher)            |
| Blind check tokens  | 200,860 for 20 (0.4k per government of the 500)                                   |
| Model tokens, total | 7.27M: **14.5k per government**                                                   |
| Posts               | 35 requests, 0 failures, 0 retries                                                |

Outcomes (500): **website 42 proposed** (script 12, step 4 28, blind check 2), **none 0**, **not
found 455 recorded**, **skipped 5** (3 walls, 2 dissolved). 2 of the 455 not founds later got a
site from the blind check (169592, 207776). Their flow runs say not_found; the accepted candidate
is the newer fact.

Verifier verdicts on the 42 (same day):

- **Accepted: 27.** That is 25 of the first 40, plus both blind-check sites.
- **Inconclusive: 3.** 131228 and 208848 got `sibling_mismatch`; 111892 got 429.
- **Rejected: 6.**
  - 163554 got `spam_content`: a hacked official site.
  - 165850 got `content_farm`.
  - 168650 got `placeholder_page` (503).
  - 174086 got `parked_domain`.
  - 194686 and 161962 got `audit:same_site_as`.
- **Unreachable: 6.** 208142 and 132516 (520), 204892 (404), 112196 and 177632 (timeout), 176710
  (500).

## Problem groups

- **Hacked sites (left open, not recorded as not found):** 163554 Spiceland IN
  (`spicelandtown.org`, `spam_content`).
- **Walls (skipped, not recorded):**
  - 172292 Polk: `villageofpolk.com`, robots; the script skipped it.
  - 207740 Young Harris GA: `youngharrisga.net`, 403.
  - 112964 Jones County SD: `jones.sdcounties.org`, 403.
- **Dissolved (skipped; for `dissolve.mjs` after a check):**
  - 138456 Poplar Hills KY.
  - 165964 Vicco KY, dissolved by DLG on 2025-05-20.

## Blind check: 18 of 20 agree, so the batch fails the gate (it fails at 2)

- **169592 North Bend NE: our miss.** Registries and directories name `northbendne.org`, which is
  now an unrelated blog. The city's content (mayor, council, clerk, code, utility pay) is on
  `northbendne.com`, a site it shares with the chamber of commerce. Proposed with the checker's
  evidence; accepted.
- **207776 Humboldt IL: a borderline call, counted as a miss.** `villageofhumboldt.com` is titled
  "Village of Humboldt Water Department". It is on the village's own domain and hosts the 2026
  Village Code, village ordinances and the village board's monthly meeting schedule. The step-4
  brief excludes utility sites. The checker said "unsure". Counted under the utility exclusion,
  the batch passes 19 of 20. Proposed; accepted (`research_confirmed`).
- **The checker confirmed traps the researchers had avoided:** Gackle ND's listed domain is now an
  unaffiliated heritage site. Equality IL's `.gov` is parked. Three other governments' search
  results named same-named townships in other counties.

## Found while running

- **The script's "no answer" can be transient.** Nashua MT (208680): the Wikipedia infobox names
  `townofnashuamt.org`. The script got no answer, so step 4 recorded not found. The site loaded
  from the worker and from the container minutes later (council minutes, Valley County). It was
  moved to website before recording and accepted. A re-check of the 72 earlier-candidate URLs that
  gave no answer, for 60 not-found governments, found 2 more that answer. murdosd.com is the
  chamber's site, which is not a website. roscoetx.com (176322) answered once, then timed out from
  both the container and the worker, so it is unconfirmed.
- **Step 4 misses a site when the registry address has moved** (North Bend), and when a
  department-branded site is in fact the government's only site (Humboldt).
