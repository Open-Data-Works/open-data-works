# Directory final batch, odd ids: v3 scripts, Sonnet step 4, two-query tier

Desk `tasks/odw-directory-final-odd`. Method of run 9a (`directory-standard-search-run-9a-v3.md`) with the
chief's changes: `--standard --v3` scripts first; step 4 on Sonnet; the two-query tier (queries 1 and 2 only,
stop when both are empty; four queries on a candidate) for governments with no escalation reason and no earlier
candidate; the full four queries for the rest. Session `session_01Y9op6ZxAE1rKSvMk3XyCbG`.

## Scope

- Every government in the research queue with an odd id: **482** (the brief estimated ~329). The queue holds
  every unresolved government not researched in the last 365 days, so earlier left-open cases are in it.
- Script: `--standard --v3 --concurrency 10`, 6,761 fetches, about 38 min. Settled free: **3** (Dunseith ND, Griffin IN,
  Bowdon ND; snapshot 339062), 1 auto skip (wall), 478 to step 4.

## Step 4

- 478 governments: **304** two-query tier (12 lists of 26), **174** full tier (14 lists of at most 13: 149 escalation,
  25 with an earlier candidate). Lists were rebuilt by tier, not taken from `step4-waves.json`.
- Researchers: Sonnet, 3 per wave, one wave per turn, 9 waves plus one blind-check wave. No list hit the search limit;
  every list covers every id (478 of 478, 0 missing, 0 duplicates).
- Tokens (researcher totals): two-query tier about 6.9k per government; full tier about 16.5k; all 478 about 10.5k
  (run 9a: 14.2k). Blind check about 15k per government (full depth).

## Outcomes (482)

| Outcome                 | Count                                                  |
| ----------------------- | ------------------------------------------------------ |
| Websites proposed       | 11 (3 script, 8 step 4); **7 accepted**, 4 unreachable |
| Not found recorded      | **452** (292 two-query tier, 160 full)                 |
| Left open, not recorded | 18 (9 dissolved?, 9 near misses)                       |
| Auto skip (wall)        | 1                                                      |
| Not searched            | 0                                                      |

Verifier (candidates 133901-133911): accepted Dunseith, Griffin IN, Bowdon ND, Pleasant Valley SD, West Baden
Springs IN, Roque Bluffs ME, Concord NE. **Unreachable** (stay pending a retry, not recorded as none): Holden UT,
Plymouth UT, Mooresboro NC, Ryegate MT; their proposals rest on search results and county or state documents.
Dunseith's page title reads "Alumni"; the verifier accepted it, worth a look.

Left open (not recorded):

- Dissolved or deorganized, from search results only, no government source: 101427, 130207 Lamar NE, 164393,
  164921, 168913 Corning MO, 169797 Marshall Twp NE, 172417, 193449 Codyville, 251235. Run `dissolve.mjs` only after a
  government source. Also noted but recorded not found: 169203 Harwood MO and Hillsview SD (said to be
  disincorporating).
- Near misses (need a look through the worker): 115501 Hartville (walled), 126955, 162865 Paris Twp IL
  (`paris-township.com`, no state), 184301, 191765, 191833, 211855 Midland SD (stale blogspot), 212121 Menard TX
  (walled wikidata candidate), 217001 Huntsdale MO (two directory domains, unreachable from here).

## Blind check (full depth, fresh Sonnet checkers)

20 drawn at random (seeded) from the 292 two-query not-founds; two checkers of 10, 4 searches each, given name, type,
county, state only. **0 of 20 found a site: passes** (gate: fails at 2 or more with a site). Only then were the
two-query not-founds recorded (note "two-query tier", `searches_run` 2). The 3 two-query-group governments that
ran 4 queries were recorded at 4.

## Limits

- The two-query tier's recall is measured by one blind check of 20 with 0 sites; of 292 it found 1 site (A01 Pleasant
  Valley) and the full tier found 7 of 174, so the tier's saving is real but its miss rate is not tightly bounded.
- Winning query per site was not logged.
- A researcher's `results_read` is an estimate (about 10 per search).
- Not merged; nothing outside the candidate rule was written (no migration, no direct `website_url` write).

## One cost cut

Full-tier lists cost 16.5k per government for 7 sites in 174; 25 of them only had a candidate. Route a government
with a candidate but no other escalation reason through the two-query tier plus a fetch of the candidate.
