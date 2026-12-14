# Directory standard search: live run 4b (500 governments, odd ids, v2)

Desk `tasks/odw-directory-standard-search-run-4b`. Same method as run 3b
(`directory-standard-search-run-3b.md`): standard search v2 (PR #406, main `35b82bb`), the step-4
rules and `step4-waves.json` lists. Another worker took the even ids. Rulings applied:
`hacked-official-sites`, `lapsed-domains`.

## Run (worker, 2026-12-10 to 2026-12-12)

- Governments: the first 500 odd ids in the research queue (pages 0-2,999 read at 14:31 UTC on
  12-10), less the 49 that runs 2b and 3b left open. Last pick sat at queue position 1,572.
- Script: `directory-dossier.mjs --standard --concurrency 10 --ids <500 ids> --before <start>`.
- Step 4: Sonnet researchers, 38 lists of at most 13 governments (`step4-waves.json`), **2
  researchers per wave and one wave per orchestrator turn** (the chief's ruling for this run: the
  5-hour window is shared, and the ~200-search limit is per orchestrator turn).
- Blind check: Opus, 20 not founds (10 least certain, 10 random, seed 20261210), names and places
  only.

| Measure             | Result                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Wall time, 500      | **about 110 min** working: script 70m (7,132 fetches), step 4 ~35m, blind check 3m; plus a 40h stop (5-hour limit) |
| Settled by script   | 9 of 500 (website leads, source `standard_search`); 1 wall skip (176879)                                           |
| Step-4 tokens       | 7.48M for 490 (**15.3k per government**, 170k-220k per researcher; two researchers cut by the limit not counted)   |
| Blind check         | 179k for 20 (0.4k per government of the 500)                                                                       |
| Model tokens, total | 7.66M: **15.3k per government**                                                                                    |
| Searches            | about 1,964 in step 4 (4 per government, 1 extra, 3 in a cut list) + 46 in the blind check; no search-limit hits   |
| Outcomes (500)      | website leads 17, none 0, not found 466, left open 16, wall skip 1, not searched 0                                 |
| Blind check         | **20 of 20 agree: passes** (18 no site found, 2 with the Iowa League saying "Website unavailable")                 |

## Outcomes

- **Websites (17 proposed):** script 9 (snapshot 338989), step 4 8 (snapshot 338990). Verifier on
  the day: 16 accepted (134553 Columbia SD as `research_confirmed`), 1 inconclusive: 132543 Mount
  Eaton OH, `empty_page` (the site renders in JavaScript; the worker fetch saw council and ordinance
  pages). 175639 Centerville SD was settled by the script on `visitcentervillesd.com`, whose
  homepage the rules accept; worth a look, as the name reads like a tourism site.
- **Not found: 466**, `website_research` flow runs, snapshots 338991-338995. Two were step-4 leads
  whose listed address has no DNS record today: 169057 Edgar Springs MO (`edgarspringsmo.gov`, CISA
  registry; no A record, worker gets Cloudflare 1016) and 133201 Richland OR (`thecityofrichland.com`,
  NXDOMAIN). Both are recorded not found with the address in the note.
- **Left open, not recorded (16):**
  - near misses (9): 124931 Rockbridge IL, 126869 Pawnee Rock KS (live `.org` with ordinances and
    minutes; sources name the dead `.gov`), 128773 Meire Grove MN, 136417 Cairo WV (local.wv.gov
    page, officials and meeting times only), 162539 North Henderson IL (myruralwater.com site with
    minutes), 185383 Volga IA, 189841 Register GA ("coming soon" placeholder), 192101 Murray
    Township MN (county page for the one township, no documents), 225705 Pleasant Valley Township
    SD (Google Site with agendas and minutes).
  - unloadable (4): 129285 Pachuta MS (526), 138601 Wendell MN (526), 167435 Hitterdal MN (521),
    190239 Norcatur KS (520). DNS resolves for all four; each lacks a second source or an indexed
    page, so the unloadable rule is not met.
  - dissolved (1): 161967 Sunny Side GA (disincorporated by HB 542, effective 2024-01-01, now
    Spalding County).
  - unorganized (1): 131975 Sterling Township ND (Burleigh County's 2025 handbook calls it
    unorganized, run by the county commission). A case for `dissolve.mjs` or the chief.
  - none held (1): 164821 Bern KS (K-State 2022 community report: "No city website"). A first pass
    never records a none.
  - hacked: none in this slice.
- 173853 Cassandra PA (not found): voted in November 2026 to merge with Portage Township; no
  effective date seen yet.

## Notes for the next run

- The 5-hour limit cut wave 6 (both researchers) at 15:54 UTC on 12-10. One had written 11 of 13
  with the last 2 under `not_searched`; the other wrote nothing. On resume they were re-run as a
  fresh list (r12) and a 15-government list (the 2 leftovers plus list 13). Scratch files survived
  the 40h gap.
- Two researchers per wave took 1-2.5 minutes each (52 searches each); one wave per turn kept the
  search count far under the limit.
- `research-queue` caps `limit` at 100; read it in pages of 100 (all 30 pages to offset 2,900
  answered, after retrying a few that failed when read six at a time).
- Wikiwand results carried text addressed to an AI in about a third of the lists; researchers ignored
  it.
- Most auto-flagged "names it" probes were same-named townships in Michigan, Ohio or Pennsylvania,
  or the city of the same name as a township.
- `results_read` in the records is the researcher's estimate, not a count.
