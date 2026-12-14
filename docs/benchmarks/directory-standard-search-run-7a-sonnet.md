# Directory standard search: live run 7a, Sonnet (500 governments, odd ids, v2)

Desk `tasks/odw-directory-standard-search-run-7a-sonnet`. Same method as run 6a
(`directory-standard-search-run-6a-sonnet.md`): standard search v2, step-4 rules, `step4-waves.json`.
The session, every step-4 researcher and both blind checkers ran on Sonnet. An even-id worker (run 6b)
ran in parallel. Rulings applied: `hacked-official-sites`, `lapsed-domains`, walled-stay-walled. The
township-city rule (PR #407) was live in the verifier; a township whose only candidate was a
same-named city's or village's site was left open, not settled.

## Run (worker, 2026-12-12)

- Governments: the first 500 odd ids of the research queue (read 14:55 UTC, queue 1,700 deep), less
  every id named in the run 2a-6a write-ups. Last pick at queue position 1,514.
- Before the batch: `dissolve.mjs` for 187861 Glen Lyn VA (snapshot 339023): Giles County circuit
  court order annulled the charter effective 2025-02-01 (town vote Dec 2024; charter repealed 2026
  c. 13; Virginia Code charter page). Successor: Giles County.
- Script: `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now`, 7,002 fetches,
  69 min. **The first run (14:54 UTC) was killed when this worker's process restarted; it was run again
  from scratch (17:11 to 18:21 UTC)**, so wall time is not the script's cost.
- Step 4: Sonnet researchers, 39 lists of at most 14 (499 governments; one was settled by the script),
  **2 researchers per wave, one wave per session turn** (20 waves). The 200-search budget is per
  turn and shared, not per wave: waves 3 to 4 (lists 05, 07, 08) hit it when two waves ran in one turn
  (2 governments in list 05 and all of lists 07 and 08 came back `not_searched`, 0 searches). Those 29
  were re-run in later turns (lists 07 and 08 whole; 163479 and 165407 as an extra list) with 4 of 4
  searches each. No government is `not_searched` in the file sent.
- Blind check: Sonnet, 20 not founds (10 chosen by hedged note wording, 10 random, seed 20261212),
  name, type, county and state only, 2 checkers of 10, each searching for itself.

| Measure             | Result                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| Elapsed             | script 69 min (plus a lost first run), step 4 about 55 min (22 turns, 1-2 min of research each), check 2       |
| Settled by script   | 1 of 500 (website lead, source `standard_search`); 0 wall skips                                                |
| Step-4 tokens       | 8.22M for 40 researcher runs (about 205k each; 0.24M of it the two zero-search runs): **16.4k per government** |
| Blind check         | 226k for 20 (0.5k per government of the 500)                                                                   |
| Model tokens, total | 8.45M: **16.9k per government of 500** (6a: 16.3k; 5a: 15.6k)                                                  |
| Step-4 searches/gov | 4.0 (4 each for every government researched; 1,852 recorded on the 463 not found)                              |
| Outcomes (500)      | websites 12, none 0, not found 463, left open 25, not searched 0                                               |
| Blind check         | **20 of 20 agree: passes** (no site found for all 20; fails at 2 or more with a site)                          |

## Outcomes

- **Websites (12 proposed):** script 1 (snapshot 339031); step 4 11 (snapshot 339032), of which 10
  accepted on the day and 1 unreachable. The 12 candidates (133852-133863) were verified at once:
  11 accepted, 1 unreachable. Step-4 sites: 204213 Climax GA `cityofclimaxga.org`, 130253 Maxwell NE
  (`maxwell.municipalimpact.com`), 126869 Pawnee Rock KS `pawneerock-ks.org`, 136417 Cairo WV
  (`local.wv.gov/cairo`), 162539 North Henderson IL (`.myruralwater.com`), 110255 Donnybrook ND and
  172591 Belmore OH (both Google Sites; accepted as `research_confirmed` and `title_phrase`),
  204603 Upton ME `upton-maine.com`, 177877 Bairoil WY `townofbairoil.com`, 211737 West Forks Plt ME
  `westforks.org`, and 109647 Benson NY (`townbenson.digitaltowpath.org:10813`, **unreachable**,
  http_510; reachable only through the worker).
- **Not found: 463**, `website_research` flow runs, snapshots 339032-339036.
- **Left open, not recorded (25):**
  - township_city (9): 162865 Paris Twp IL, 125129 Clay City Twp IL, 163011 Scales Mound Twp IL,
    110335 Gilby Twp ND, 165067 Oberlin Twp KS, 172163 Berthold ND, 134701 Wessington Springs Twp SD,
    167275 Zilwaukee Twp MI, 110427 Rutland Twp ND.
  - walled (1): 115501 Hartville WY (`hartvillewyoming.com` 403; earlier probe flagged it
    foreign-language, possibly hacked).
  - dissolved, not yet recorded (3): 131769 East Laurinburg NC (LGC vote 2021-12-08, no longer a
    municipality after 2022-06-30; nctreasurer.gov release), 161967 Sunny Side GA (HB 542 of 2023
    repealed the charter, effective 2024-01-01; assets to Spalding County), 101427 Hartman CO (state
    declared it abandoned 2026-07-28; sources are news only). Not recorded: the brief allowed only
    Glen Lyn. 131725 Speed NC (charter to be relinquished by 2026-06-30) was recorded not found.
  - near miss (12): 184301 Madrid AL, 126955 Geneseo KS, 130005 Ryegate MT, 128773 Meire Grove MN,
    124931 Rockbridge IL, 138601 Wendell MN, 225705 Pleasant Valley Twp SD, 128897 Logan Twp MN,
    204593 Hersey ME (a section of Patten's shared site), 128797 Beaver Twp MN, 166959 West Branch
    Twp MI, 169797 Marshall Twp NE (county minutes say it was terminated).
  - hacked: none.
- Researcher judgement calls to check: Cairo WV (state platform page), Maxwell NE (MunicipalImpact
  subdomain), Donnybrook ND and Belmore OH (Google Sites; Belmore's county directory lists a different
  office address), Cleghorn IA (`cleghorniowa.com` answers with a community-center calendar only; not
  recorded), Wardensville WV and Hitterdal MN (candidate sites returned 503/522; retry),
  Volga IA (listed domain now a chamber tourism site).

## Notes for the next run

- Sonnet cost 16.9k tokens per government, in line with 5a and 6a; yield (12 of 500) is still small
  on this slice, again nearly all townships and tiny places.
- The 200-search budget is per session turn, so a run needs one wave per turn; two waves in one turn
  silently produce `not_searched`. The worker cannot start its own turns without a wakeup
  (`ScheduleWakeup`) or a notification.
- A process restart kills the background script; keep its output folder and rerun rather than resume.
- Next: dissolve.mjs for 131769 and 161967 (and 101427 after a government source); township-city pass on
  the 9; a retry of Wardensville, Hitterdal, Wendell and Ryegate; look at Benson through the worker.
