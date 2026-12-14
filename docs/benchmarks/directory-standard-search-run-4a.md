# Directory standard search, live run 4a: 500 governments with even ids (v2)

Desk `tasks/odw-directory-standard-search-run-4a` (worker, 2026-12-10 to 2026-12-12). Same method
as run 3a (`directory-standard-search-run-3a.md`): standard search v2, `step4-waves.json` lists,
one step-4 wave per orchestrator turn. New here: **2 researchers per wave** (the chief's pacing for
the 5-hour limit), and the run paused 40 hours for that limit between waves 2 and 3. An odd-id
worker (run 4b) ran at the same time.

## Run

- **Governments:** the first 500 even ids in research-queue pages 0-1,599 (read 2026-12-10 14:39
  UTC), minus 33 ids earlier write-ups held back or left open (walls, dissolved, hacked, run 3a's 26
  left open). 242 municipal, 258 township. None had a `website_research` flow run since 2026-12-01,
  and none had one recorded by anyone else before this run recorded (checked in D1 at 09:00 UTC on
  12-12).
- **Script:** `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now`. The
  first attempt failed at once (`@gap-map/core` was not built in the fresh container); build core
  first.
- **Step 4:** Sonnet researchers, one `step4-waves.json` list of 13 each, **2 at a time**, one wave
  per orchestrator turn (104 searches a wave). Each got a fixed brief with the three
  `STEP_FOUR_RULES` word for word: the four queries, at most 2 pages opened, `gapmap_fetch_url`
  before calling a site dead. From wave 6 the brief also said: open a site whose title or address
  carries the government's name before ruling on it.
- **Orchestrator follow-ups:** 5 leads researchers noted but did not open were checked by fetch
  (no searches): Alden MN (`aldentownship.org` is Alden Township, Harvard IL), Waverly SD
  (`waverlytwp.com` is Waverly Township, Lackawanna County PA), St. Charles NE (the probe sites are
  Kane County IL and Michigan), Moose River ME (the regional council page is 404), and Decatur City
  IA (the Iowa League's `decatur.municipalcms.com` answers 403: moved to left open, walled).
- **Recording:** `research.mjs propose`: `settled.json` as source `standard_search`, step-4 sites
  as `ai`, not founds with the script's per-step record plus `web_search`.
- **Blind check:** one Opus checker saw names and places only. The sample: the 10 least certain
  not founds (notes naming a lapsed, parked, expired or redirected address, or a directory saying
  "no website"), plus 10 drawn at random (seed 20261210).

## Numbers

| Measure             | Result                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Wall time           | **about 108 min active**: script 68 min (6,990 fetches), step 4 about 36 min, record and blind check about 4 min   |
| Pause               | about 40 h: the 5-hour limit refused searches in wave 3 (12-10 15:53 UTC); resumed 12-12 08:26 on the chief's word |
| Settled by script   | 6 website leads (1.2%), 0 wall skips                                                                               |
| Step-4 tokens       | 7,961,913 for 494 across 39 researcher runs: **16.1k per government** (190k-230k per full researcher)              |
| Blind check tokens  | 197,579 for 20 (0.4k per government of the 500)                                                                    |
| Model tokens, total | about 8.16M: **16.3k per government**                                                                              |
| Posts               | 6 requests (snapshots 338996-339001), 0 failures, 0 retries                                                        |

The step-4 total includes the wave-3 run that the limit cut short (115k for 1 search) and excludes
the other cut run (L06), whose count the harness did not report.

Outcomes (500): **website 9 proposed** (script 6, step 4 3), **none 0**, **not found 477
recorded**, **not searched 0**, **left open 14** (not recorded).

Proposed (candidates 133803-133811): script settles Culloden GA (`cityofculloden.com`), Glenview
Manor KY, Bushton KS (a Google Site), Hendricks Township MN (`hendricksmn.net`), Red Lake Falls
Township MN (`redlakefalls.com`), Burke NY; step 4 Keo AR (`keoar.com`, Wikipedia infobox), Trenton
SC (`townoftrentonsc.gov`, the MASC listing's `.com` redirects there), Island Park ID
(`islandparkid.govoffice2.com`, Wikipedia infobox).

Verifier verdicts (same minute): **8 accepted, 1 inconclusive** (Burke NY, `sibling_mismatch`: the
site is the Town of Burke; the government is the Village). **Two of the 8 were wrong, and were
rejected by audit** (`reject.mjs --reason city-site-for-township`, websites withdrawn): Hendricks
Township MN got `hendricksmn.net` and Red Lake Falls Township MN got `redlakefalls.com`, both the
**cities'** sites ("City of Hendricks", "Welcome to the City of Red Lake Falls"). The script settled
them because the page names "Hendricks" and "Minnesota"; the verifier's `title_name`/`host_name`
rules accepted the bare place name for a township. Net: **6 websites accepted** (Culloden GA,
Glenview Manor KY, Bushton KS, Keo AR, Trenton SC, Island Park ID). The two townships have a
`proposed` flow run, so they are out of the queue until re-queued.

## Left open (14), by group

- **Near misses (5):** 104362 Washta IA (`washta.com`, a blank JavaScript shell), 122898 Pyatt AR
  (`pyatt.net`, named by Wikipedia, but a community portal with no ordinances, meetings or
  officials), 164686 Robinson KS (`cityofrobinsonks.org`, address and email match the county's
  officials list, but no source names the URL; probably right), 127838 Bonita LA
  (`bonita.municipalimpact.com`, login only), 138606 Warba MN (`cityofwarba.org`, stale Wix, no
  independent source).
- **Walled (3):** 170398 San Jon NM (a directory's `hub.biz` page behind a challenge), 171390
  Sheyenne ND (a Google Site under a school workspace, sign-in only), 164366 Decatur City IA (above).
- **Unloadable leads (5):** 130200 Craig NE (`villageofcraig.us`, Wikipedia, 526), 171482 Edinburg
  ND (`edinburgnd.com`, nd.gov list, 522), 171448 Sherwood ND (`sherwoodnd.com`, nd.gov list, 520),
  134568 Toronto SD (`www2.torontosd.com`, no DNS; the bare host loops), 161916 Kite GA
  (`kite.georgia.gov`, Wikipedia, no DNS). Only the three 52x ones can meet the "unloadable" rule.
- **Dissolved (1):** 202060 Anniston MO voted to dissolve on 2024-04-02 (Standard-Democrat,
  Wikipedia); Mississippi County governs it. Effective date not confirmed. For `dissolve.mjs` after
  a check.
- Hacked: 0. Lapsed listed domains recorded as not found under `rulings/lapsed-domains`: Bartow GA
  (redirects to a hospital), Regent ND (expired), Ensign KS (Wix "connect your domain"), Prestonville
  KY and Hubbard NE (gambling spam), Holbrook NE, Earl, Medon TN, Livingston KY, among others.
- Worth a later look: Mead Township NE (169920) is recorded not found; 2025 Merrick County minutes
  say it handed over its books "due to wanting to dissolve".

## Blind check: 20 of 20 agree, so the batch passes the gate

The checker ran 40 searches and found no site for any of the 20. Its least certain calls were the
same as the researchers': Bartow GA and Regent ND, whose official listings point at lapsed domains.
It also named the same traps: Pulaski VA for Pulaski GA, Elba NY for Elba NE, and Rutland Township
in Kane County IL for Rutland SD.

## Notes for the next run

- **The 5-hour limit is the account's, shared with other lanes.** Waves 1-2 ran in 4 minutes, then
  wave 3 was refused because the window was already spent. After the reset, 17 waves of 2 ran back
  to back in 30 minutes without a refused search.
- **Bug to fix:** a township settles to (and is accepted on) a same-named city's site when the
  page names only the place, not "Township" (Hendricks, Red Lake Falls). Both the script's settle
  and the verifier need a rule: a page that calls itself "City of X" is not "Township of X".
- Build `@gap-map/core` before the script in a fresh container.
- Researchers often noted a name-matching site without opening it (5 cases). The brief line "open
  a site whose title or address carries the government's name before ruling" cut that from wave 6
  on; put it in the standard brief.
- Several researchers wrote throwaway scripts to `/tmp` despite the brief; ask for the Write tool
  explicitly.
- `results_read` is the researcher's estimate (marked `results_read_is_estimate`), not a count.
- Search results again carried text addressed to AI models (Wikiwand mirrors); researchers ignored
  it and said so.
