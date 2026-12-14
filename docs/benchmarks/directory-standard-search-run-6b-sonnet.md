# Directory standard search, live run 6b: 500 governments with even ids (v2, all Sonnet)

Desk `tasks/odw-directory-standard-search-run-6b-sonnet` (worker, 2026-12-12). Same method as run 5b
(`directory-standard-search-run-5b.md`) and run 5a-sonnet: standard search v2, `step4-waves.json`
lists, two researchers per wave, one wave per orchestrator turn. The session, every step-4 researcher
and both blind checkers ran on Sonnet. An odd-id worker (run 6a) ran in parallel. Rulings applied:
`hacked-official-sites`, `lapsed-domains`, walled stay walled.

## Run

- **Governments:** the first 500 even ids in research-queue pages 0-1,499 (read 2026-12-12 13:20 UTC),
  less ids that any earlier write-up names. 276 township, 224 municipal. D1 showed no
  `website_research` flow run since 2026-12-01 for any of them.
- **Script:** `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now` (7,037
  fetches, 69 min). It settled 1 (Hillsboro ND, a probe) and skipped none.
- **Step 4:** 39 lists (38 of 13, one of 5), Sonnet, 2 per wave. Each researcher read one list file and
  appended one JSON line per government to a results file as it went (the fix from run 5b: a cut
  researcher leaves its finished governments). The 5-hour limit cut wave 18 (L35, L36) at about
  15:25 UTC: L35 had recorded all 13 as `not_searched` and L36 wrote nothing. Both were re-run in
  full after the reset (L35's 13 as list L40, L36 as itself).
- **Township-city audit before recording:** townships whose only candidate is a same-named city's or
  village's site stay open. Researchers marked 19 township_city; 5 were another state's place (Roseville
  ND, Hickory KS, Hillsdale ND, Orland SD, North Prairie ND) and went to not found. 6 recorded
  not-founds had a same-state city's site as the only candidate (Independence KS, Cimarron KS, Fairview
  KS, Bowling Green MO, New Rockford ND, Garfield MN) and were moved to left open. Rule used: same-named
  place in the same state = left open; another state = not found. Nothing is recorded for left open.
- **Recording:** `research.mjs propose`: 1 settle as `standard_search` (snapshot 339024), 14 step-4
  sites as `ai` (339025), 447 not founds (339026-339030). Candidates 133837-133851.
- **Blind check:** Sonnet, names and places only: the 10 least certain not founds (notes naming a lapsed,
  parked, redirected or directory-"not available" address) and 10 random (seed 20261212), 2 checkers.

## Numbers

| Measure             | Result                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| Active time         | about 135 min: script 69, step 4 about 55 (waves of 1-3 min each), record, check and audit about 10  |
| Stop                | about 1 h 45 min on the 5-hour limit (15:25 to 17:11 UTC; the limit reset at 16:40)                  |
| Settled by script   | 1 of 500 (0.2%), 0 wall skips                                                                        |
| Step-4 tokens       | 7,909,842 for 499 across 39 researcher runs: **15.9k per government** (196k-221k per full list)      |
| Blind check tokens  | 228,248 for 20 (0.5k per government of the 500)                                                      |
| Model tokens, total | about 8.14M: **16.3k per government** (excludes the 2 cut runs' tokens and the orchestrator context) |
| Step-4 searches     | 1,996 in step 4 (**4.0 per government**, none cut short after the re-run) plus about 39 in the check |
| Step-4 time         | 1.5-4 min per researcher, 2,807 tool calls                                                           |

Outcomes (500): **website 15 proposed** (script 1, step 4 14), **none 0**, **not found 447 recorded**,
**not searched 0**, **left open 38** (not recorded).

## Verifier verdicts (candidates 133837-133851)

**11 accepted:** Ovid CO, Arcadia KS, Lincoln WI, Dubberly LA, Gainesville NY, Buffalo KS, Morrill KS,
White City IL, Gann OH (brinkhaven.gov, `research_confirmed`), Broadwater NE, and Holly Township MN.
**2 unreachable:** Hope ID (`hope-idaho.org`, timeout), Granger WY (`grangerwyoming.com`, 502): retry.
**2 inconclusive:** Hillsboro ND (`hillsboro-nd.com`, `sibling_mismatch`: the page says "City of
Hillsboro"; the government is the city, so check the name before rejecting) and Rozel KS
(`empty_page`, a JavaScript site; the researcher confirmed city content through `gapmap_fetch_url`).
Holly Township MN was accepted on `research_confirmed` although the page title names another
government: its URL is the Murray County page devoted to the township. A reviewer should look at it. No
township was accepted on a city's site, so the audit had nothing to reject.

## Left open (38), by group

- **Township, same-named city's site, same state (20):** 110400 Walhalla ND, 110426 Milnor ND, 126986
  Eureka KS, 127084 Kingman KS, 129124 Wolverton MN, 129644 Bowling Green MO, 132088 LaMoure ND,
  132148 Cando ND, 164944 Fairview KS, 165650 Fairview KS, 165708 Independence KS, 167772 Ortonville MN,
  168052 Garfield MN, 171638 Leonard ND, 171712 New Rockford ND, 171796 New England ND, 172234 Tioga ND,
  175236 Henry SD, 175616 Colome SD, 104908 Cimarron KS. For the township-city rule. Not every one has a
  city in the same county (132088, 126986, 164944, 165708, 104908, 129644 do not): the rule decides.
- **Dissolved? (6):** 127592 Bonnieville KY, 209758 Henderson WV, 165962 Monterey KY, 124468 Ranger GA,
  105360 Blandville KY, 161006 Allport AR. For a check before `dissolve.mjs`.
- **Near misses (5):** 176768 Newsoms VA, 166172 Allagash ME, 167600 Villard MN, 167554 Flensburg MN,
  135248 Powell TX.
- **Walled (4):** 191084 Hoople ND, 193124 Cheraw CO, 107458 Crosby MS, 193332 Niotaze KS.
- **Unloadable (3):** 162656 Alvan IL, 131902 Zap ND, 211302 Ellenton GA.
- Hacked: 0.

## Blind check: 20 of 20 agree, so the batch passes the gate

Neither checker found a live site for any of the 20. Checker 1 ran one search per place instead of the
2-3 asked, so its 10 are weaker evidence than the other 10. Parrott GA's listed `parrottga.com`
redirects to a spam domain. One of the second checker's 20 (Granville Township ND, 191102) names
`granvillend.net`, the City of Granville: by the same-state rule it should have been left open, not
recorded as not found. It was recorded before that was noticed. Leave it; the township-city rule
will sort it.

## Notes for the next run

- **A same-named city is the common trap.** 20 of 38 left open. A rule that says whether the city must
  be in the same county decides about 6 of them.
- Sonnet researchers followed the rules and ignored AI-addressed text in results (Wikiwand mirrors).
  They mislabelled 5 wrong-state lookalikes as township_city in one list (L28), fixed in the audit.
- One researcher left all its governments `not_searched` when the limit hit; nothing was lost, and the
  per-government results file made the re-run exact.
- Step-4 cost matches Opus 5b (16.1k per government) and Sonnet 5a (15.6k): 15.9k.
- Verifier: retry Hope ID and Granger WY; check Hillsboro ND and Rozel KS by hand.
