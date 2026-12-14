# Directory standard search: live run 8a, Sonnet (500 governments, odd ids, v2)

Desk `tasks/odw-directory-standard-search-run-8a-sonnet`. Same method as run 7a
(`directory-standard-search-run-7a-sonnet.md`): standard search v2, step-4 rules, `step4-waves.json`.
The session, every step-4 researcher and both blind checkers ran on Sonnet. An even-id worker (run 7b)
ran in parallel. Rulings applied: `hacked-official-sites`, `lapsed-domains`, walled-stay-walled. The
township-city rule (PR #407) was live in the verifier; a township whose only candidate was a
same-named city's site was left open, not settled.

## Run (worker, 2026-12-12 to 12-13)

- Governments: the first 500 odd ids of the research queue (read 19:25 UTC, 1,300 deep when read; 645 odd
  ids eligible), less every id named in the run 2a-7a and 6b write-ups (209 ids) and the two dissolved
  places. Last pick at queue position 1,016.
- Before the batch: `dissolve.mjs` for two places, both dissolved by a government source (snapshot 339043):
  131769 East Laurinburg NC (Local Government Commission vote 2021-12-08, charter dissolved effective
  2022-06-30, assets to Scotland County; nctreasurer.gov release) and 161967 Sunny Side GA (HB 542 of 2023,
  signed 2023-05-03, charter repealed effective 2024-01-01, duties to Spalding County; governor's
  signed-legislation PDF).
- Script: `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now`, 6,838 fetches,
  69 min (19:27 to 20:36 UTC), no restart.
- Step 4: Sonnet researchers, 39 lists of at most 13 (499 governments; one settled by the script),
  **3 researchers per wave, one wave per session turn** (13 waves, 148 to 160 searches each, no
  `not_searched` from the search budget). Wave 13 hit the account's 5-hour usage limit: two researchers
  stopped with 15 governments `not_searched` (8 and 7). They were re-run in two fresh lists after the
  limit reset (all four queries again), and 171939 Melvin ND, which a wave-8 researcher left out of its
  file, was researched alone. All 500 are accounted for; none is `not_searched`.
- Blind check: Sonnet, 20 not founds (10 chosen by hedged note wording, 10 random, seed 20261213), name,
  type, county and state only, 2 checkers of 10, each searching for itself.

| Measure             | Result                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Elapsed             | script 69 min; step 4 about 35 min of research over 16 waves/turns; a 5-hour usage-limit pause in wave 13          |
| Settled by script   | 1 of 500 (a township-city case, see below); 0 wall skips                                                           |
| Step-4 tokens       | 7.67M for 41 researcher runs that reported (two stopped by the limit are not counted): **15.3k per government**    |
| Blind check         | 211k for 20 (0.4k per government of the 500)                                                                       |
| Model tokens, total | at least 7.88M: **at least 15.8k per government of 500** (7a: 16.9k; 6a: 16.3k; 5a: 15.6k)                         |
| Step-4 searches/gov | 4.0 (1,896 recorded on the 474 not found; 4 each for every government researched)                                  |
| Outcomes (500)      | websites proposed 6, none 0, not found 474, left open 20, script lead refused by verifier 1 (open), not searched 0 |
| Blind check         | **20 of 20 agree: passes** (no site found for all 20; fails at 2 or more with a site)                              |

## Outcomes

- **Websites (6 proposed, 3 accepted):** script 1 (snapshot 339044), step 4 5 (snapshot 339045), verified
  at once by id. Accepted: 125263 Alden Twp IL `aldentownship.org`, 204969 Fabius NY
  `villageoffabius.com`, 166317 The Forks Plt ME `theforksplt.org`. Inconclusive: 172499 De Graff OH
  `degraffoh.com` (school-flavoured title; the researcher saw minutes, ordinances and the address),
  132033 Cooperstown Twp ND (below). Unreachable: 100229 Emmonak AK `cityofemmonak.org`.
- **Not found: 474**, `website_research` flow runs, snapshots 339045-339049.
- **Cooperstown Twp ND (132033):** the script settled `cooperstownnd.com`; the verifier answered
  `inconclusive` with `sibling_mismatch:city of cooperstown`. It is the city's site. The government stays
  without a website: a township-city case that step 3 of the script should refuse before proposing.
- **Left open, not recorded (20):**
  - township_city (2): 177527 Darlington Twp WI, 172037 Forman Twp ND (and Cooperstown above).
  - walled (7): 212121 Menard TX, 174379 Grugan Twp PA, 172191 Bilodeau Twp ND, 108113 Neihart MT,
    107103 Winchester Twp MN, 104801 Calhoun Twp KS, 110349 Kennedy Twp ND. The last six were filed as
    not found by their researchers; I moved them here because a 403 or robots block was never ruled
    out and no search tied the address to the government (walled-stay-walled).
  - dissolved, not recorded (2): 172417 Aquilla Village OH (voters, Nov 2024; news only) and 164393
    Randalia IA (state board, effective 2024-06-30; Wikipedia and news). The brief named only two
    dissolutions for this run.
  - near miss (9): 131915 Dunseith ND, 201731 West Baden Springs IN, 176487 Holden UT, 135811 Plymouth
    UT, 166345 Roque Bluffs ME, 110055 Mooresboro NC, 191765 Northport WA, 134623 Liberty Twp SD,
    171595 North Star Twp ND.
  - hacked: none.
- Researcher judgement calls to check: Alden IL (recorded `aldentownship.org`; the county and
  Wikipedia name `alden-township.org`, which timed out), Fabius NY (accepted on matching clerk, mayor
  and phone; no source printed the URL), Emmonak AK (not yet reachable), Chester ME (listed
  `chesterme.org` redirects to a spam site; recorded as lapsed, the town's real domain not found),
  Willow Springs WI (a page on the county's site may carry the town's agendas; unconfirmed, a blind
  checker got 403), Finley ND `finleynd.net` and Bluff City KS `bluffcity.org` (probe-only, never
  fetched by a researcher), Harrison Twp KS (three `harrison*` domains unfetched), Sherman ND and
  Sherman KS (`shermantownship.net`, empty or placeholder).
- Prompt injection: several search result pages carried text addressed to an AI; every researcher
  ignored it and said so in the note.

## Notes for the next run

- Sonnet cost about 15.8k tokens per government, a little under 7a; yield (3 accepted of 500) is again
  tiny on this slice, nearly all townships and tiny places.
- One wave per turn held again; 3 researchers per wave (156 searches) fit the 200-search budget.
- A usage-limit stop is silent for the researcher: it returns `not_searched` for every government it
  could not search, so the file is safe to propose, but the governments must be re-run. Check each
  output file covers its whole list: one researcher dropped a government from its file.
- `results_read` is a nominal 40 in nearly every record; the search tool returns 13 to 25 links a query.
- Next: township-city pass on Cooperstown, Darlington and Forman; retry De Graff, Emmonak, Dunseith,
  Holden, Plymouth, Mooresboro and Northport through the worker; look at the walled seven; dissolve.mjs
  for Aquilla and Randalia after a government source; fix the script so a settled lead with a
  same-named sibling is not proposed.
