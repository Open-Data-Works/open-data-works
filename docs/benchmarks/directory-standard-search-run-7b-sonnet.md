# Directory standard search, live run 7b: 500 governments with even ids (v2, all Sonnet)

Desk `tasks/odw-directory-standard-search-run-7b-sonnet` (worker, 2026-12-12). Same method as run 6b
(`directory-standard-search-run-6b-sonnet.md`): standard search v2, `step4-waves.json` lists, two
researchers per wave, one wave per orchestrator turn. The session, every step-4 researcher and both
blind checkers ran on Sonnet. An odd-id worker (run 7a) ran in parallel. Rulings applied:
`hacked-official-sites`, `lapsed-domains`, walled stay walled.

## Run

- **Governments:** the first 500 even ids in research-queue pages 0-1,799 (read 2026-12-12 17:22 UTC),
  less 68 ids that the run 2a-6b write-ups name (run 7a had no write-up yet). 310 township, 190
  municipal. D1 showed no `website_research` flow run since 2026-12-01 for any of them.
- **Script:** `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now` (6,906
  fetches, 69 min). It settled 0 and skipped 2 on a wall (160744, 208064; not recorded, the api
  ignores `skipped`). 498 went to step 4.
- **Step 4:** 39 lists (38 of 13, one of 4), Sonnet, 2 per wave (the last wave ran 3). Each
  researcher appended one JSON line per government as it went. No list was cut; no 5-hour stop.
- **Township-city audit before recording:** researchers marked 17 `township_city` (all townships whose
  only candidate is a same-state city's, village's or town's site). Rule from 6b: same-named place in
  the same state = left open; another state = not found. A scan of the not-found notes found 7 more
  townships where the researcher named and dismissed a same-state same-named city or village site
  (Logan KS, Rogers MN, Scandia MN, Gladstone ND, Ray ND, Turtle Lake ND, Kingston WI). They moved to
  left open. Lincoln Center KS (a different name) and other-state lookalikes stayed not found.
- **Recording:** `research.mjs propose`: 7 step-4 sites as `ai` (snapshot 339037), 458 not founds
  (339038-339042). Candidates 133864-133870. The first attempts failed: D1 and the api returned 500/503
  on every request (about 19:00-19:24 UTC); nothing was written; recording was retried after it came back.
- **Blind check:** Sonnet, names and places only: the 10 least certain not founds (notes naming a
  parked, lapsed, redirected, walled or "not available" address) and 10 random (seed 20261212), 2
  checkers.

## Numbers

| Measure             | Result                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------- |
| Active time         | about 2 h: script 69 min, step 4 about 40 (waves of 2-3 min), record, check, audit about 15 |
| Stop                | none on usage; about 20 min waiting on a D1 outage before recording                         |
| Settled by script   | 0 of 500, 2 wall skips                                                                      |
| Step-4 tokens       | 7,773,722 for 498 across 39 researcher runs: **15.6k per government** (about 200k per list) |
| Blind check tokens  | 267,090 for 20 (0.5k per government of the 500)                                             |
| Model tokens, total | about 8.04M: **16.1k per government** (excludes the orchestrator's own context)             |
| Step-4 searches     | 1,992 (**4.0 per government**, none cut short) plus 55 in the check (30 + 25)               |
| Step-4 time         | 1-3 min per researcher, 2,800 tool calls                                                    |

Outcomes (500): **website 7 proposed** (script 0, step 4 7), **none 0**, **not found 458 recorded**,
**not searched 0**, **left open 33** (not recorded), **wall skips 2** (not recorded).

## Verifier verdicts (candidates 133864-133870)

**6 accepted:** Mount Carmel IN (`in.gov/towns/mountcarmel`), Causey NM (`causeynm.com`), Sargeant MN
(`sargeantmn.com`, page title "Home | My Site", accepted on host name and civic words: a reviewer
should confirm), Brighton Plantation ME (`brighton.maine.gov`), Flaxville MT (`flaxvillemt.com`), Brant
Lake SD (`brantlakecity.com`, the site calls itself a city; the state PUC lists a town). **1
unreachable:** Old Appleton MO (`oldappleton.com`, HTTP 520): retry.

## Left open (33 plus 2 wall skips), by group

- **Township, same-named city's or village's site, same state (24):** 125196 Colona IL, 207884 Arcola IL,
  125100 Payson IL, 162956 Annawan IL, 168164 Adams MN, 107022 Spring Grove MN, 187510 Alpena SD, 167842
  Felton MN, 168204 Hendrum MN, 171626 Buffalo ND, 175486 Sisseton SD, 110430 McClusky ND, 113028 Wolsey
  SD, 191118 Galesburg ND, 225706 Leola SD, 175260 Bristol SD, 110394 Lakota ND, and the 7 moved by the
  audit: 127098 Logan KS, 190564 Rogers MN, 168300 Scandia MN, 191100 Gladstone ND, 171832 Ray ND,
  171898 Turtle Lake ND, 136692 Kingston WI (a town, with a same-named village). Several have the
  city in another county (Rogers, Scandia, Gladstone, Ray, Logan, Kingston): the township-city rule decides.
- **Near misses (8):** 131906 Pekin ND (nd.gov names `pekinnd.com`, answered 503), 175106 Corona SD
  ("Launching Soon" placeholder), 165116 Sherman Twp KS (`shermantownship.org`, no state or county on
  it), 217920 Long Lost Lake Twp MN (county lists officer emails on `longlostlake-twp-mn.org`, placeholder
  page), 169028 Arkoe MO (blogspot site titled Town of Arkoe), 160948 Wiederkehr Village AR (CISA
  `.gov` answers an empty page), 130208 Wood Lake NE, 132546 Holiday City OH (visitors-bureau site).
- **Dissolved? (1):** 126668 Swan IA (council voted April 2025, special election 2025-09-09): for a check
  before `dissolve.mjs`.
- **Wall skips (2, script):** 160744 (AK), 208064 Kirkman.
- Walled: 0 beyond those. Unloadable: 0. Hacked: 0.

## Blind check: 20 of 20 agree, so the batch passes the gate

Neither checker found a live site for any of the 20. Checker A (the 10 least certain) ran 3 searches
per place, checker B (random) 2-3. Neither opened a page, because no candidate surfaced. Both
reported ignoring text addressed to an AI in results (Burchard NE, Quinn SD, and in step 4 Foosland IL).

## Granville Twp ND (191102)

Run 6b recorded it not found; its blind checker named `granvillend.net` (the City of Granville). The
stored record (snapshot 339029, flow run 1513337) says the researcher found no site and does not
mention the city site, so the city site was not the reason for the record. No normal script reopens a
`not_found` run, and the brief forbids SQL for it. Left as it is. A reopen tool, or the township-city
rule applied to existing records, would settle it.

## Notes for the next run

- A same-named city is still the common trap: 24 of 33 left open. Researchers dismissed a same-state
  city's site in notes without marking `township_city`; the audit scan caught 7. Make the brief ask for
  the marker whenever the note names such a site.
- Sonnet researchers followed the rules, ignored AI-addressed text, and kept to 4 searches each.
- Step-4 cost matches 6b (15.9k) and 5a (15.6k): 15.6k per government.
- A D1 outage stops recording (the research queue read also failed). Results files stay in the scratchpad
  until it returns; `propose` stores nothing twice on a re-run.
- Verifier: retry Old Appleton MO; hand-check Sargeant MN.
