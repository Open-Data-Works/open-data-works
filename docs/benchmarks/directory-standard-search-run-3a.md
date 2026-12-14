# Directory standard search, live run 3a: 500 governments with even ids (v2)

Desk `tasks/odw-directory-standard-search-run-3a` (worker, 2026-12-10). This is the first run on
standard search v2 (PR #406): `step4-waves.json` pacing, and the lapsed-domain, utility-site and
not-searched rules. A second worker took odd ids at the same time.

## Run

- **Governments:** the first 500 even ids in the research queue (pages 0-1,599, read at 12:00 UTC).
  Eight ids that earlier runs held back were left out: walls 165616, 172722, 207740, 112964 and 172292;
  dissolved 138456 and 165964; hacked 163554. None of the 500 had a `website_research` flow run since
  2026-12-01.
- **Script:** `directory-dossier.mjs --standard --concurrency 10 --ids <500> --before now`.
- **Step 4:** Sonnet researchers on the `step4-waves.json` lists (13 governments each), three at a
  time, **one wave per orchestrator turn** (see "Search limit"). Each researcher got the
  `step4.md` rules word for word and a fixed brief: the four queries, at most 2 pages opened per
  government, `gapmap_fetch_url` before calling a site dead.
- **Recording:** `research.mjs propose`. `settled.json` went in as source `standard_search` and
  step-4 sites as `ai`. Not founds carry the script's per-step record plus `web_search`.
- **Blind check:** one Opus checker saw names and places only. The sample was the 10 least
  certain not founds (a fetched page named the government, or the note records a lapsed, dead or
  parked lead) plus 10 drawn at random (seed 20261210).

## Numbers

| Measure             | Result                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Wall time           | **about 101 min active**: script 71 min (7,412 fetches), step 4 25 min, record and blind check 5 min (plus a 51 min pause for the 5-hour limit) |
| Settled by script   | 4 website leads (0.8%), 0 wall skips                                                                                                            |
| Step-4 tokens       | 8,250,234 for 496 across 42 researchers: **16.6k per government** (112k-217k per researcher)                                                    |
| Blind check tokens  | 154,261 for 20 (0.3k per government of the 500)                                                                                                 |
| Model tokens, total | 8.40M: **16.8k per government**                                                                                                                 |
| Posts               | 7 requests (snapshots 338982-338988), 0 failures, 0 retries                                                                                     |

Outcomes (500): **website 13 proposed** (script 4, step 4 9), **none 0**, **not found 461
recorded**, **left open 26** (not recorded).

Verifier verdicts on the 13 (same minute): **11 accepted**. Repton AL (122520) was
`inconclusive` (`non_government_title`: a community and restoration-society site the state's
municipality page lists as the town website). Dover KY (165942) was `unreachable` (a
godaddysites.com timeout). Two accepted sites are worth a look: Elmer City WA (114638) is accepted
at 0.9 with a template title "Fishing Charter Single-Page", and Bloomfield VT (140626) is a page on
`essexcountyvermont.gov` (Vermont counties have no county government; the page is a profile of the
town).

## Left open (26), by group

- **Near misses (14):** live and naming the government, but no independent source, or not clearly
  its site: 176768, 128826, 126884, 177320, 127572 (state lists a 1998-2006 tourism page), 190402
  and 162508 (myruralwater.com vendor hosts), 100040, 166172 (placeholder), 170688, 167600 (under
  maintenance), 126978, 138352, 167554 (JavaScript shell).
- **Walled (6):** 190546, 189734, 212000, 191084, 193124, 107458: 403 or a challenge on the likely
  site.
- **Unloadable leads (3):** 162656 (`villageofalvin.com`), 131902 (`wrtc.com/zapnd`, named by
  nd.gov), 211302 (`ellentonga.com`). Named by sources but 5xx or timeout on every path; candidates for
  the "unloadable" rule.
- **Dissolved (3):** 127592 Bonnieville KY (KY SOS, dissolved by the 2024-11-05 election), 176012
  Millican TX (2006 Texas AG opinion), 209758 Henderson WV (unincorporated 2022). For
  `dissolve.mjs` after a check.
- Hacked: 0. Two listed domains now serve gambling spam with no government content (Portersville
  PA, Birch Creek); per `rulings/lapsed-domains` they are lapsed, recorded as not found.

## Blind check: 20 of 20 agree, so the batch passes the gate

The checker ran 35 searches and found no site for any of the 20. The traps it named were the
same ones the researchers avoided: Chester AR, Florida NY and Forest City NC (same-named places in
other states), and `marshfieldvt.gov`, the separate Town of Marshfield.

## Search limit

The v2 waves are sized to the 200-search limit, but the limit is per orchestrator turn, not per
wave. Waves 1 and 2 ran in the same turn: wave 1 used 156 searches, and wave 2 ran out after
about 44, leaving 28 governments `not_searched`. From wave 3 on, each wave ran in its own turn
(the orchestrator ended its turn and resumed on a background-task notification), and no search
was refused again. The 28 were re-run as a 14th wave (10, 9 and 9) and all finished.

## Notes for the next run

- Run one wave per orchestrator turn; a wave of three researchers at 13 governments uses 156 of
  the 200 searches.
- `research-queue` answers 500 from offset 1,600 (twice). Pages 0-1,599 were enough here.
- The script's Wikipedia fetches got 58 HTTP 429s while the odd-id run fetched at the same time.
- `results_read` in the records is the researcher's nominal 40 (marked `results_read_is_estimate`),
  not a count.
- Wikiwand mirrors in search results often carry text addressed to AI models; researchers ignored
  it and said so.
