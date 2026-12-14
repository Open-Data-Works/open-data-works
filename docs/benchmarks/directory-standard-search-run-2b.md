# Directory standard search: live run 2b (500 governments, odd ids)

Desk `tasks/odw-directory-standard-search-run-2b`, same method as live run 1
(`directory-standard-search.md`, branch `claude/directory-standard-search-run-1`). Another worker
took the even ids.

## Run (worker, 2026-12-10)

- Governments: the first 500 odd ids in the research queue (pages 0-1,499, read at 09:40 UTC).
- Script: `directory-dossier.mjs --standard --concurrency 10 --ids <500 ids> --before now`.
- Step 4: Sonnet researchers of 13-15 governments, three at a time (see "Search limit").
- Near misses: one Opus pass on 8 live sites that lacked an independent source.
- Blind check: Opus, 20 not founds (10 least certain, 10 random, seed 20261210), names and places
  only.

| Measure             | Result                                                                    |
| ------------------- | ------------------------------------------------------------------------- |
| Wall time, 500      | **97 min** end to end: script 69m (7,442 fetches), step 4 ~26 min, rest 2 |
| Settled by script   | 16 of 500 (website leads, source `standard_search`)                       |
| Step-4 tokens       | 7.73M for 484 (**16.0k per government**, 136k-215k per researcher)        |
| Near-miss pass      | 119k for 8                                                                |
| Blind check         | 150k for 20 (0.3k per government of the 500)                              |
| Model tokens, total | 8.09M: **16.2k per government**                                           |
| Outcomes (500)      | website leads 26, none 0, not found 441, left open 33                     |
| Blind check         | **20 of 20 agree: passes**                                                |

## Outcomes

- **Websites (26 proposed):** script 16, step 4 9, near-miss pass 1 (110791 Payne OH). Verifier on
  the day: 18 accepted, 4 unreachable (177577, 162685, 114545 Cloudflare 520; 187689 timeout),
  2 inconclusive (209135 `county_mismatch`, 204979 `sibling_mismatch`, both script settles), 2
  rejected (100037 `placeholder_page`, 166623 `spam_content`).
- **Not found: 441**, 5 `website_research` flow runs, snapshots 338965-338969.
- **Left open, not recorded (33):**
  - hacked-sites (13 + 166623 above): 176625, 112313, 174031, 173489, 168649, 124963, 133525,
    166271, 128751, 124457, 163519, 126919, 165973. Each government's listed site now serves
    gambling or casino spam. All but 166623 look like lapsed domains taken over whole, not real sites
    with injected links; held under the ruling anyway.
  - walled (8): 212121, 191865, 115213, 191765, 177527, 107409, 127571, 207855. The likely site or
    the county's page for the town answers 403 or robots (Lafayette County WI hosts town pages behind
    a wall).
  - unloadable leads (5): 125263 (timeout), 131915 (522), 176487 (526), 135811 (525), 110055 (526).
    Sources name the site but it fails with a Cloudflare or TLS error; candidates for the
    "unloadable" rule.
  - near misses (5): 172499, 201731, 204969, 166345, 100229. The site loads and names the
    government; no independent source found.
  - dissolved (1): 172417 Aquilla OH (dissolved 2024-11-19, now Claridon Township).
  - none held (1): 133507 Daisytown PA (the PA open-records listing says it keeps no website). A
    first pass never records a none.

## Search limit

WebSearch allows about 200 searches per turn, shared by every agent running in it. The first six
researchers (88 governments, 352 searches) ran out after about 200; 44 governments had no or partial
searches. They were re-run, and later waves ran three researchers (about 170 searches) at a time.
The rerun cost is in the step-4 tokens. At three per wave, step 4 runs about 18 governments a
minute.

## Notes for the next run

- Most step-4 "auto: model" leads were same-named places in other states or counties; researchers
  read the stored probe pages instead of refetching.
- WebFetch in the container often fails (503, DNS) where `gapmap_fetch_url` gets an answer; check a
  dead site through the worker before calling it dead.
- `results_read` in the records is the researcher's estimate, not a count.
