# Directory standard search: live run 3b (500 governments, odd ids, v2)

Desk `tasks/odw-directory-standard-search-run-3b`. Standard search v2 (PR #406, main `35b82bb`), the
step-4 rules and `step4-waves.json` pacing. Another worker took the even ids. Rulings applied:
`hacked-official-sites`, `lapsed-domains`.

## Run (worker, 2026-12-10)

- Governments: the first 500 odd ids in the research queue (pages 0-2,499 read at 12:03 UTC), less
  the 33 run 2b left open. Last pick sat at queue position 1,084.
- Script: `directory-dossier.mjs --standard --concurrency 10 --ids <500 ids> --before <start>`.
- Step 4: Sonnet researchers, 13 waves of at most 3 (`step4-waves.json`, 10-14 governments each),
  a wave started only when the one before it had finished.
- Blind check: Opus, 20 not founds (10 least certain, 10 random, seed 20261210), names and places
  only.

| Measure             | Result                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Wall time, 500      | **about 100 min** working: script 70m (7,308 fetches), step 4 ~25m, rest ~5m; plus a 35m pause for the 5-hour limit |
| Settled by script   | 9 of 500 (website leads, source `standard_search`)                                                                  |
| Step-4 tokens       | 7.59M for 491 (**15.5k per government**, 172k-215k per researcher)                                                  |
| Blind check         | 161k for 20 (0.3k per government of the 500)                                                                        |
| Model tokens, total | 7.76M: **15.5k per government**                                                                                     |
| Searches            | 1,964 (4 per government, none cut short); no search-limit hits                                                      |
| Outcomes (500)      | website leads 20, none 0, not found 464, left open 16, not searched 0                                               |
| Blind check         | **20 of 20 agree: passes**                                                                                          |

## Outcomes

- **Websites (20 proposed):** script 9, step 4 11. Verifier on the day: 16 accepted, 2 rejected by
  the audit as a site already held by another government (201995 Eitzen MN `same_site_as:105154`,
  169653 Stapleton NE `same_site_as:84647`), 2 inconclusive (176497 Fayette UT 403, 209011 Anamoose
  ND `empty_page`).
- **Not found: 464**, `website_research` flow runs, snapshots 338972-338976 (script leads: 338971).
  Nine of them were step-4 "unloadable" calls whose listed host has no DNS record today (130219,
  131749, 205475, 122589, 215761, 139091, 166047, 172507) or answers only Cloudflare 526 and is only
  an email domain (187145). A dead address is not a website and the unloadable rule needs DNS, so
  they were recorded not found with the address in the note.
- **Left open, not recorded (16):**
  - unloadable (6): 187955 Wardensville WV (522), 131741 Oak City NC (526), 130005 Ryegate MT (.gov,
    no apex record, www 530), 186009 Storden MN (522), 107415 Coahoma MS and 108387 Wynot NE (DNS
    SERVFAIL, may be transient).
  - near misses (8): 204213, 136745, 184301, 130253, 104361, 126955; 100029 Fruithurst AL (county
    page with officers and contact only: contact-card rule); 109647 Benson NY (live
    digitaltowpath site, no source independent of the site).
  - none held (1): 133647 Railroad PA (PA right-to-know record: no website). A first pass never
    records a none.
  - dissolved (1): 131769 East Laurinburg NC (dissolved 2022, now Scotland County).
  - hacked: none in this slice.

## Notes for the next run

- The 5-hour limit stopped wave 1 at launch; the researchers resumed after the reset with no lost
  work. Read `usage/now` before starting step 4.
- Researchers used `gapmap_fetch_url` when WebFetch failed (DNS or refused port), and it decided
  Benson NY (port 10813) and several 52x cases. Container DNS failures are not proof a site is dead.
- Two Wikiwand search results carried instructions addressed to an AI; the researchers ignored them.
- `results_read` in the records is the researcher's estimate, not a count.
- The dossier for 168439 and 106905 was about 280 kB each: a county-host link text captured a
  page's inline script (content.civicplus.com asset link). Briefs cut lines at 500 characters.
