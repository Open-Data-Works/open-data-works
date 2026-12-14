# Directory standard search, live run 5b: 500 governments with even ids (v2, Opus orchestrator)

Desk `tasks/odw-directory-standard-search-run-5b` (worker, 2026-12-12). Same method as run 4a
(`directory-standard-search-run-4a.md`): standard search v2, Sonnet researchers on the
`step4-waves.json` lists, 2 at a time, one wave per orchestrator turn. An odd-id worker (run 5a) ran
at the same time.

## Run

- **Governments:** the first 500 even ids in research-queue pages 0-1,066 (read 2026-12-12 09:00
  UTC, pages of 100; offsets past 1,500 answered 500 intermittently and were retried), minus 47 ids
  that any earlier write-up names (held, left open or recorded). 255 township, 245 municipal. D1
  showed no `website_research` flow run since 2026-12-01 for any of them.
- **Script:** `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now`, after
  `pnpm turbo build --filter=@gap-map/core`.
- **Township-city screen before recording (new):** the script settled 5. Three were townships on
  another government's site: Groton Township SD (134622) on `397news.com`, the Groton Daily
  Independent newspaper (via `grotonsd.net`); Ellendale Township ND (171674) on `ellendalend.gov`
  ("City of Ellendale"); Fullerton Township NE (190822) on `fullerton-ne.com` ("City of
  Fullerton"). They were not proposed. On the chief's word they are left open for
  `tasks/odw-township-city-rule`. So nothing had to be rejected by audit after the fact.
- **Step 4:** 38 lists of 13 and one of 1, Sonnet, two at a time. The brief added run 4a's lessons:
  open a name-matching site before ruling, and "a page that calls itself City of X is not Township
  of X".
- **Orchestrator follow-ups (fetches, no searches):** Brookfield Township MN's
  `brookfieldtownship.com` is Brookfield Township, Eaton County, Michigan (moved from left open to
  not found); Venedocia OH's `venedocia.org` now serves a heritage blog with no village business (lapsed,
  not found); Woodlawn Park OK's probe `woodlawnpark.org` is a church in Maryland; Grayson OK's
  `cityofgrayson.org` is Grayson GA; Edgerton WY's and Hingham MT's sites carry ordinances and
  council business (kept); Palmer IA's root answers 404, so its agendas page was proposed. Searsburg
  VT's "none" (a regional commission listing says "Website: none") went to not found, because a
  first pass never records a none. Orient ME and Brunswick NE (404 or no DNS) went to not found,
  because a dead address is not "unloadable".
- **Recording:** `research.mjs propose`: `settled-final.json` (2) as `standard_search`, step 4 as `ai`.
- **Blind check:** one Opus checker saw names and places only: the 10 least certain not founds
  (notes naming lapsed, dead, parked or redirected addresses) and 10 at random (seed 20261212).

## Numbers

| Measure             | Result                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| Wall time           | **about 106 min active**: script 69 min (7,161 fetches), step 4 about 31 min, record and check about 6 min |
| Pause               | 2 h 38 min: the 5-hour limit cut wave 10 (L19, L20) at 10:29 UTC; resumed 13:07                            |
| Settled by script   | 5 leads (1.0%): 2 proposed, 3 held (township on a city's or newspaper's site), 0 wall skips                |
| Step-4 tokens       | 7,865,472 for 498 across 39 researcher runs: **15.8k per government**                                      |
| Blind check tokens  | 179,475 for 20 (0.4k per government of the 500)                                                            |
| Model tokens, total | about 8.04M: **16.1k per government** (excludes the orchestrator's own context)                            |
| Posts               | 6 requests (snapshots 339009-339014), 0 failures, 0 retries                                                |

L19 and L20 re-ran all their searches after the stop (they could not tell which had run), so their
pre-stop tokens are not in the total.

Outcomes (500): **website 11 proposed** (script 2, step 4 9), **none 0**, **not found 477
recorded**, **not searched 0**, **left open 12** (not recorded).

Verifier verdicts (candidates 133819-133829, same minutes): **10 accepted**: Jordan Valley OR,
Monument OR (script); Lake View Plantation ME, Grass Valley OR (`research_confirmed`, 403 to the
worker), Edgerton WY (`research_confirmed`, 403), Town of Pamplin VA (its section on
`appomattoxcountyva.gov`), Palmer IA, Coplin Plantation ME, Hingham MT (`hingham.myruralwater.com`),
Murtaugh ID (a Google Site). **1 unreachable**: Old Bennington VT (`oldbennington.org` timed out to
the worker; it answered 200 through `gapmap_fetch_url` during step 4). No township was among the
accepted, so the township audit had nothing to reject.

## Left open (12), by group

- **Township on a city's site (3):** 134622 Groton Twp SD, 171674 Ellendale Twp ND, 190822
  Fullerton Twp NE (above). For the township-city rule.
- **Unloadable leads (3):** 209742 Index WA (`indexwa.org`, 520/522), 208192 Quitman LA
  (`villageofquitman.com`, Wikipedia infobox, 526), 168702 Glendora MS (`glendorams.com`, timeout).
- **Walled (3):** 126944 Kirwin KS (`cityofkirwin.com` challenge; the county links `cityofkirwin.net`,
  520), 171130 Lansing NC (`lansingnc.us`, Wikipedia infobox, Cloudflare challenge), 211720 Lincoln
  IA (a Tama County page for the city answers 403).
- **Near misses (2):** 164856 Cuba KS (`cubakansas.com`, Wikipedia infobox, redirects to a Cuba 150th
  community WordPress with no city business), 134454 Blenheim SC (`townofblenheim.com`, maintenance
  page, placeholder phone, no source).
- **Dissolved? (1):** 127634 Raywick KY: Wikipedia says dissolved by court order in 2024; a 2026
  candidate listing disagrees. For a check before `dissolve.mjs`.
- Hacked: 0. Lapsed listed domains recorded as not found under `rulings/lapsed-domains`: Grenola KS,
  Kensal ND, Brooks MN, Stark City MO, Ruby AK, Selfridge ND, Venedocia OH, among others.

## Blind check: 20 of 20 agree, so the batch passes the gate

The checker ran 36 searches and found no live site for any of the 20. Seven had a listed address
that is now dead or lapsed (Alexandria NE, Orient ME, Grenola KS, Kensal ND, Brooks MN, Venedocia
OH, La Grange TN). It flagged **La Grange TN** (175736) to recheck soon: MTAS lists
`lagrangetn.com` and the site posted a June 2026 agenda, but it now serves a GoDaddy parking page,
which may be a missed renewal. Traps it named: La Grange WI and Concord MI.

## Notes for the next run

- **Screen the script's township settles before recording.** 3 of 5 settles here (and 2 of 6 in run
  4a) were a township on a city's site or a newspaper. Until the township-city rule lands, an
  orchestrator should read every township settle's title before `propose`.
- **The 5-hour limit cut the run again.** Waves 1-9 (234 governments) ran in 15 minutes, then wave 10
  was refused. The resumed researchers re-ran all four searches, because nothing recorded which had
  run. Have researchers write their results file after each government, so a resume can skip the
  finished ones.
- Researchers still often used Bash to write their JSON (9 of 39), despite the brief. The
  content was fine.
- La Grange TN is worth a recheck in a month (a lapsed renewal can come back).
