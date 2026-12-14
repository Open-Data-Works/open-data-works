# Directory standard search: live run 9a, `--v3` scripts + Sonnet step 4 (500 governments)

Desk `tasks/odw-directory-standard-search-run-9a-v3`. Method of run 8a (`directory-standard-search-run-8a-sonnet.md`) with two
changes: (1) `directory-dossier.mjs --standard --v3` (PR #408; `directory-step4-v2-ab.md`); (2) the
cost cut of `rulings/get-smarter-every-batch`: a government with no escalation reason and no earlier candidate got a
short brief (name, type, county, state, pop, the four queries, the rules once per list), not its dossier.
Session, every step-4 researcher and both blind checkers ran on Sonnet. Rulings applied: `hacked-official-sites`,
`lapsed-domains`, walled-stay-walled, township-city left open, v3 portal-page risk (state/county page inconclusive).

## Run (worker, 2026-12-13)

- Governments: the first 500 in the research queue (1,400 deep; any id parity), less the 374 ids named in the run 2a-8a
  write-ups (incl. 6b, 7b). Queue positions 0-~620; ids 167740 to 175241 at the ends.
- Script: `--standard --v3 --concurrency 10 --ids <500> --before now`, 6,998 fetches, **71 min** (06:47-07:58 UTC), no restart.
  **v3 settled free: 3 of 500** (175170 Frederick SD, 170412 Folsom NM, 132082 Lee Twp ND; `settled.json`, snapshot 339050;
  verifier accepted all 3). 0 wall skips. Step-4 routes (v3): `haiku_search` 344, `haiku_escalation` 153, settled 3.
- Step 4: 497 governments, 39 lists of at most 13, 3 researchers per wave, 13 waves, one wave per turn. 329 governments
  (the 26 short lists) = `haiku_search` with no earlier candidate; 168 (13 lists) = escalation reason or a candidate: full dossier.
  No list hit the search limit; every output file covers its whole list (checked by id: 497 of 497, 0 missing, 0 duplicates).
- Blind check: 20 not founds (7 by hedged note wording, 13 random), name, type, county, state only, two checkers of 10 (the
  first draw gave 17; 3 more random added; the B checker was re-run after one search each).

| Measure                                                         | Result                                                                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Script                                                          | 71 min, 6,998 fetches                                                                                                       |
| Settled free by v3                                              | **3 of 500** (0.6%), 3 accepted; v2 settled 0-1 per batch                                                                   |
| Step-4 tokens, short brief (329 govts, 25 lists of 13 + 1 of 4) | 4.48M: **13.6k per government**                                                                                             |
| Step-4 tokens, full dossier (168 govts, 13 lists)               | 2.59M: **15.4k per government**                                                                                             |
| Step-4 tokens, all 497                                          | 7.08M: **14.2k per government** (8a: 15.3k; 7a: 16.4k)                                                                      |
| Blind check                                                     | 326k (A 104k; B 100k first run; B2 re-run 122k): 0.7k per government                                                        |
| Step-4 searches / govt                                          | 4.0 (1,988 searches; see "Limits")                                                                                          |
| Step-4 time                                                     | each researcher 40-75 s of tool time; 13 waves, about 14 min of research, plus launch turns                                 |
| Outcomes (500)                                                  | websites proposed 4 (3 script, 1 step 4), all 4 accepted; none 0; not found 486; left open 10; not searched 0; wall skips 0 |
| Blind check                                                     | **20 of 20 agree: passes** (no site found for any; fails at 2 or more with a site)                                          |

## Outcomes

- **Websites (4, all accepted by the verifier at once):** script: 175170 Frederick SD `fredericksd.com`, 170412 Folsom NM
  `folsomvillage.com`, 132082 Lee Twp ND `leetownship.com`. Step 4 (short brief): 166295 Kingsbury Plantation ME
  `kingsburyplantation.com` (own domain, town reports, warrant, meetings; the page does not name Maine, the tie came from search
  results). Candidates 133877-133880.
- **Not found: 486** (`website_research` flow runs, snapshots 339051-339055).
- **Left open, not recorded (10):**
  - township_city (7): 110478 Sykeston Twp ND, 131986 Page Twp ND, 171844 Anamoose Twp ND, 131936 Reeder Twp ND (weak: only
    cited on Wikipedia, unverified), 132076 Plaza Twp ND, 171536 Leeds Twp ND, 171586 Bowbells Twp ND.
  - dissolved, not recorded (1): 162074 Oxford ID (Franklin County moved to disincorporate it, Dec 2024; a news article and
    Wikipedia only, an EPA document still lists it; run `dissolve.mjs` only after a government source).
  - near miss (2), moved from not_found by me: 175400 Interior Twp SD (`interiortownship.com`, page says "Interior Township",
    state not on the page; the researcher's confirming fetch got a 403), 171510 Baldwin Twp ND (`baldwintownship.com`, page
    names the township, state not confirmed, empty to the researcher). Both need a look through the worker.
  - hacked 0; walled 0.
- Judgement calls to check: Kingsbury (accepted by the verifier; tie rests on search results); 175612 Union Twp SD (Spink)
  and Logan Twp KS (Decatur) reused three identical query results from a same-named sibling in the same list (the queries
  are the same strings, the places differ only by county): their `searches_run` is 4 but the hits were shared.
- Prompt injection: several result pages carried text addressed to an AI (Balta, Tolstoy and others); every researcher
  ignored it and said so.

## What the cost cut did

- The short brief cut **12%** per government (13.6k vs 15.4k), not the third the A/B estimated. A researcher's tokens are
  mostly its searches: 52 searches per list cost about 170k whatever the brief (about 3.3k tokens per search). The dossier
  adds about 2k per government; the searches are the rest.
- The routing was not a good predictor of yield: the 168 full-dossier governments found 0 sites, the 329 short-brief
  governments found 1 (Kingsbury). The 3 script settles came from governments that would otherwise have cost 3 x 14k.
- v3 free settles are 0.6% of this batch (a slice of tiny townships), not the 34% of known sites in the A/B (those 32
  were sites already found). Expect more on slices with towns.

## One cost cut for the next batch

**Run two queries, not four, for the short-brief group** (no escalation reason, no earlier candidate; 66% of governments):
query 1 (`<name> <type> <state>`) and query 2 (`... <county> County <state> official website`). Searches are the cost
(about 3.3k tokens each), so this takes the group from about 13.6k to about 7k per government, 6.5k saved on two thirds of
the batch (about 30% off the batch). Not measured: which of the four queries found each site (the researchers did not log
it). Before it goes default, log the winning query for every site in the next batch and run the blind check of 20 on the
short group alone; keep four queries for the escalation group. The standing alternative is a search API (draft section 2b).

## Limits

- One batch; 4 sites, so the cost cut's recall is not measured on this slice.
- Checker A ran one search per government and opened no pages; checker B2 two. Both found 0 of 10. This is a shallower
  check than 8a's (2 checkers searching for themselves); the pass is weak evidence.
- Step-4 time is tool time per researcher, not wall time between turns, which was not logged.
- The blind check cost 326k tokens in total, including the discarded first B run.
- Not merged; nothing outside the candidate rule was written (no migration, no direct `website_url` write).
