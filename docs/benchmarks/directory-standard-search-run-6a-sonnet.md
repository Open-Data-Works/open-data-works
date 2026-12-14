# Directory standard search: live run 6a, Sonnet (500 governments, odd ids, v2)

Desk `tasks/odw-directory-standard-search-run-6a-sonnet`. Same method as run 5a
(`directory-standard-search-run-5a-sonnet.md`): standard search v2, step-4 rules, `step4-waves.json`.
The session, every step-4 researcher and both blind checkers ran on Sonnet. Even ids ran in parallel
(run 5b). Rulings applied: `hacked-official-sites`, `lapsed-domains`, walled-stay-walled. New this run:
a township or town whose only candidate is a same-named city's or village's site stays open
(`township_city`), not settled.

## Run (worker, 2026-12-12)

- Governments: the first 500 odd ids of the research queue (read 13:10 UTC), less every id named in
  the run 2a-5a write-ups (their left-open cases, which stay in the queue). Last pick at queue
  position 1,628. 130317 and 169131 were left out (see below).
- Before the batch: `dissolve.mjs` for 169131 Glen Echo Park MO (consolidated into Normandy,
  effective 2024-02-08; city notice; snapshot 339008). **130317 School Creek is Nebraska, not
  Minnesota** (Clay County NE). The July 2026 county minutes say only that its "Township Board
  dissolved"; that is not plainly a dissolved government, so it was not recorded and stays open.
- Script: `directory-dossier.mjs --standard --concurrency 10`, 7,105 fetches, 69 min.
- Step 4: Sonnet researchers, 39 lists of at most 13, **2 researchers per wave, one wave per
  orchestrator turn** (20 waves); no limit hit, no list cut.
- Blind check: Sonnet, 20 not founds (10 least certain by note wording, 10 random, seed 20261212),
  name, type, county and state only, 2 checkers of 10.

| Measure             | Result                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------- |
| Elapsed             | 13:16 to 14:50 UTC (94 min): script 69, step 4 about 22 (20 waves, 1-1.5 min each), check 2 |
| Settled by script   | 5 of 500 (website leads, source `standard_search`); 0 wall skips                            |
| Step-4 tokens       | 7.91M for 495 (**16.0k per government**, 199k-220k per researcher; the last list held 1)    |
| Blind check         | 225k for 20 (0.5k per government of the 500)                                                |
| Model tokens, total | 8.13M: **16.3k per government of 500** (5a: 15.6k; 4b: 15.3k)                               |
| Step-4 searches/gov | 4.0 (1,972 in step 4; two lists of 12 ran 48) plus 31 in the blind check                    |
| Outcomes (500)      | website leads 7, none 0, not found 480, left open 13, not searched 0                        |
| Blind check         | **20 of 20 agree: passes** (no site found for all 20; fails at 2 or more with a site)       |

## Outcomes

- **Websites (7 proposed):** script 5 (snapshot 339017), step 4 2 (snapshot 339018: 162585 Eddyville
  IL `eddyvilleil.gov`, 166037 Jamestown LA `jamestownla.gov`, both CISA-listed, `.gov`). Verifier on
  the day (candidates 133830-133836): 5 accepted, 2 inconclusive: 168203 Halstad and 175293 Ipswich SD
  (`sibling_mismatch`: the script settled on a site that names the same-named city; both look like
  township-city cases, so a look is due).
- **Not found: 480**, `website_research` flow runs, snapshots 339018-339022.
- **Left open, not recorded (13):**
  - township_city (8): 175155 Elkton Twp SD, 172131 Buxton Twp ND, 172029 Wyndmere Twp ND, 176563
    Newfane VT, 171627 Casselton Twp ND, 168037 Hallock Twp MN, 175137 White Lake Twp SD, 193373
    Blue Rapids Twp KS.
  - walled (2): 177531 White Oak Springs WI (county town page), 131977 Amenia ND (county page 403).
  - near miss (1): 211855 Midland SD (listed midlandsd.com now serves an unrelated page; a candidate
    was found but not confirmed).
  - dissolved (2): 187861 Glen Lyn VA (charter dissolved by vote in Dec 2024; court order), 164921
    North Rich Twp KS (dissolved 2017 into Rich Township; Wikipedia only, so the source needs a
    second look before `dissolve.mjs`).
  - hacked: none.
- Researcher judgement calls to check: 171683 Riverdale Twp ND was recorded not found because the
  only candidate is the City of Riverdale in another county; 172143 Dundee Twp ND's lead looked like
  another state's township (DNS failed).

## Notes for the next run

- Sonnet matched Opus on cost and on the blind check; step-4 yield was 2 (5a: 4, 4b: 8) on a slice
  that turned out nearly all townships and tiny places. Small samples.
- The township_city rule worked as briefed: 8 cases held instead of settled or not found.
- The 5-hour limit did not interrupt this run. The worker cannot read the meter; `usage/now` was last
  read at 13:07 UTC (2%). Five-hour meter points used: not measured.
- Next: dissolve.mjs for 187861 (and 164921 after a second source); look at 168203 and 175293;
  township-city pass on the 8 once the rule lands.
