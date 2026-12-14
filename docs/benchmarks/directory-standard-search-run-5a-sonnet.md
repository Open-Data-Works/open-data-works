# Directory standard search: live run 5a, Sonnet test (500 governments, odd ids, v2)

Desk `tasks/odw-directory-standard-search-run-5a-sonnet`. Same method as run 4b
(`directory-standard-search-run-4b.md`): standard search v2 (PR #406, main `35b82bb`), the step-4
rules, `step4-waves.json`. Principal approved a Sonnet test on 2026-12-12: the session, every step-4
researcher and the blind check ran on Sonnet (4b's blind check ran on Opus). Even ids ran in parallel
(run 4a). Rulings applied: `hacked-official-sites`, `lapsed-domains`.

## Run (worker, 2026-12-12)

- Governments: the first 500 odd ids in the research queue (pages 0-2,099 read at 08:57 UTC), less
  the 65 ids that runs 2b, 3b and 4b left open. Last pick sat at queue position 1,630.
- Script: `directory-dossier.mjs --standard --concurrency 10 --ids <500 ids> --before <start>`.
- Step 4: Sonnet researchers, 39 lists of at most 13 governments, **2 researchers per wave and one
  wave per orchestrator turn** (same ruling as 4b). The 5-hour limit cut wave 18 (both researchers
  wrote nothing); both were re-run in full after the reset.
- Blind check: Sonnet, 20 not founds (10 least certain by note wording, 10 random, seed 20261212),
  names and places only, 2 checkers of 10.

| Measure             | Result                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Wall time           | script 68 min (7,839 fetches); step 4: 39 researchers of 1-1.5 min each, 20 waves; blind check ~1 min                   |
| Elapsed, start-end  | 08:57 to 13:15 UTC, with a stop on the 5-hour limit (about 11:35 to 13:00 UTC)                                          |
| Settled by script   | 3 of 500 (website leads, source `standard_search`); 2 wall skips (176879, 105435)                                       |
| Step-4 tokens       | 7.59M for 495 (**15.3k per government**, 96k-202k per researcher; the 96k list held 1 government)                       |
| Blind check         | 227k for 20 (0.5k per government of the 500)                                                                            |
| Model tokens, total | 7.82M: **15.6k per government** (researchers and checkers; the 2 cut researchers' tokens not counted)                   |
| Searches            | 1,980 in step 4 (4 per government, none cut short) + 32 in the blind check; no search-limit hits                        |
| Step-4 searches/gov | 4.0 (52 per list of 13)                                                                                                 |
| Outcomes (500)      | website leads 7, none 0, not found 477, left open 14, wall skip 2, not searched 0                                       |
| Blind check         | **20 of 20 agree: passes** (no site found for all 20; Crossnore's crossnorenc.com answered 503, unverified, so no site) |

Comparison with Opus runs: 4b 15.3k tokens per government, 3b 15.5k, 3a 16.8k. Sonnet matched them
(15.3k at step 4 alone). Step-4 yield was lower than 4b's 8 (here 4). Five-hour meter points used:
**not measured**. The worker cannot read the account meter, `usage/now` was last read at 08:25 UTC
(2%), and the window was shared with run 4a and other lanes; the window ran out about 2.6 h after
this run started.

## Outcomes

- **Websites (7 proposed):** script 3 (snapshot 339002: 169777 Oakland NE, 130229 Ohiowa NE,
  194271 Clearmont WY), step 4 4 (snapshot 339003: 162069 Elk River ID, 173631 Barlow OR, 163549
  Greensboro IN, 212015 White Cloud KS). Verifier on the day (candidates 133812-133818): 6 accepted,
  1 inconclusive: 163549 Greensboro IN, `empty_page` (townofgreensboro.in.gov answers 200 but renders
  in JavaScript; the researcher's fetch got 403 and search results show its minutes and clerk pages).
  212015 White Cloud KS is a county-hosted page (dpcountyks.com/city/white-cloud/) with the city's own
  content; an earlier candidate on it had been rejected as parked.
- **Not found: 477**, `website_research` flow runs, snapshots 339003-339007. 21 notes mention a
  dead, lapsed or placeholder address.
- **Left open, not recorded (14):**
  - near misses (9): 130237 Hyannis NE (GoDaddy "Launching Soon"), 169285 Harrison Twp MO (three
    "Home - Harrison Township" domains, state unconfirmed), 126073 Griffin IN (in.gov/towns page),
    111945 Woodcock Borough PA (403), 212085 Bowdon ND (bowdonnd.org), 164429 Chester IA (a tourism
    site named by two directories), 190793 Concord NE (Google Site), 191833 Woodman WI (woodmanwi.net),
    138671 Cameron Twp MN (county page devoted to the township).
  - unloadable (3): 208007 Weldon IA (county page 403), 134599 Artesian SD (artesiansd.com 503),
    176041 Cuney TX (county page 5xx). Each lacks the second source or indexed page the unloadable
    rule needs.
  - dissolved (2): 130317 School Creek MN (Clay County minutes, July 2026: township board dissolved),
    169131 Glen Echo Park MO (merged into Normandy, effective 2024-02-08).
  - hacked: none in this slice.
- Wall skips (2): 176879 Latah WA, 105435 (nncda.com, wall_403). The api ignores skips; they stay in
  the queue.

## Notes for the next run

- Sonnet researchers followed the rules and ignored AI-addressed text in results (Wikiwand and one
  more mirror, in about a third of the lists). They put near misses and dissolved cases into
  `left_open` as briefed, and caught many same-named places in other states.
- `results_read` in the records is a nominal estimate (most researchers wrote 40).
- Two researchers per wave took 1-1.5 minutes each (52 searches each). One wave per turn kept the
  search count far under the limit; it also made the run long in turns (20 waves).
- Two checkers ran 16 searches each, under the 2-3 per government asked.
- Next: dissolve.mjs for 130317 and 169131; near-miss pass on the 9; re-check 163549 once the
  verifier can read JavaScript pages.
