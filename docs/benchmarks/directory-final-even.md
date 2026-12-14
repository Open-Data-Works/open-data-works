# Directory final batch: all unresolved even-id governments (2026-12-13)

Desk `tasks/odw-directory-final-even`. Method of run 9a (`--v3` scripts first, Sonnet step 4) with the cuts in the
brief: every unresolved even id (309, plus 191102 Granville Twp ND, reopened by the chief), a 2-query step 4 for
governments with no candidate, escalation reason or earlier research history, 4 queries for the rest, the
township-city rule, and a full-depth blind check of 20 from the 2-query group. All researchers ran on Sonnet.
PR #410 (merged by the chief) lets a not found record `searches_run >= 2` only with the note "two-query tier".

## Counts (310 governments)

| Outcome                                                             | Count |
| ------------------------------------------------------------------- | ----- |
| Script settled (v3 + standard), proposed                            | 7     |
| Step-4 sites proposed (verifier decides)                            | 15    |
| Not found recorded, two-query tier (active governments)             | 134   |
| Not found recorded, full depth (active governments)                 | 108   |
| Inactive governments (`is_active = 0`): logged `unknown_government` | 48    |
| Not searched                                                        | 0     |
| Left open by the researchers (hacked / walled)                      | 0     |

- **Accepted by the verifier so far: 3** (Pontotoc MS, Kasaan AK by the script; Cheraw CO from step 4). Re-verified
  the 7 `unreachable`/`inconclusive` earlier candidates: 0 newly accepted besides Cheraw.
- **Proposed, still unresolved (verifier did not accept; the site is probably real, our fetch is the problem): 15** -
  Hyde NC (revize host redirect), Repton AL (title reads like a society), Mineral CO, Bell KY, Clinton KY, Yuma CO,
  Portland ME (http_526), Boise ID, Wolfe KY, Nowata OK, Lancaster NH, Quitman LA (municipalimpact page), Crowley CO
  (county-hosted section), Fayette MS (placeholder_page), St Johns MO (name_not_found, the place is "St. John"). These
  stay `unresolved` and need a look through the worker fetcher; not a research gap.
- **Inactive (48):** governments with `is_active = 0` (dissolved or disestablished: Blackey KY, Time IL, Madison WI,
  St Charles VA, Schrunk ND, Campbell WI -> French Island, Lyndonville VT, and others). `propose` logs them
  `unknown_government` and they are not in the research queue. They still show `unresolved` in `government_websites`:
  the status rule should treat inactive governments as out of scope (proposed next task).
- **Township-city:** every township whose only hit was a same-named city's site is recorded not found with
  `township_city_no_own_page` in the note (Cando ND, Longton KS, Wamego KS, Culver KS, Granville ND and others); none
  had its own page or section. Walls: 0. Dissolution: none recorded (no primary government source found; Blackey,
  Time, Mead ND are named in notes only).

## Blind check

20 governments drawn at random (seed 20261213) from the 161 two-query not founds, searched blind (name, type, county,
state only) by two fresh Sonnet researchers at 4 queries each: **20 of 20 not found, 0 sites. Passes** (fails at 2 or
more with a site). Caveat: the two checkers only searched; they opened no pages.

## Cost

| Measure                         | Result                                                                    |
| ------------------------------- | ------------------------------------------------------------------------- |
| Script                          | 42 min, 4,332 fetches, 309 governments, 10 at once                        |
| Step 4, 2 queries (163 govts)   | 1.71M tokens: **10.5k per government**, 13 lists, 2 waves                 |
| Step 4, 4 queries (completed)   | 1.98M over 117 govts: **17.0k per government**                            |
| Lost to search-limit collisions | about 0.8M tokens (B01-B03 partly searched, three zero-search first runs) |
| Blind check                     | 0.30M (15k per government)                                                |
| Wall time                       | about 110 min, script to last record                                      |

The 2-query tier was 38% cheaper per government than 4 queries and its blind check was clean. In the 2-query group
step 4 itself found 2 sites of 163 (Crowley CO, Quitman LA, both weak); the other 161 are not found.

## Not recorded as not_found

None: 242 not founds were stored (snapshots 339058-339061); the 3 zero-search first runs and the partly searched
lists were re-run in a later turn, never recorded as not found.

## One cost cut

The 200-search limit is per turn and shared by every agent: running a second wave in the same turn gave three
researchers zero searches (about 0.35M tokens, 0 results). Launch **one wave per turn** and cap full-depth lists at
12 governments (48 searches, 3 lists per wave = 144). That removes the whole 0.8M loss (22% of the run's step-4 spend).

## Proposed next tasks

- Fetch the 15 proposed sites through the worker (or re-verify after the revize/municipalimpact handling) so they leave `unresolved`.
- Treat `is_active = 0` governments as out of scope in the unresolved count.
- Fetch-check leads named by researchers: fairmountil.com (HTTP 500), cubakansas.com (empty page), cityofruby.com,
  alexandriane.com, jones.sdcounties.org, marshfieldvillagevt.gov (no answer here).

Not merged. No migration, no direct `website_url` write.
