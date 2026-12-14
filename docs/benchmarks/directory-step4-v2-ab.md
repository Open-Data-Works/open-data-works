# Directory step 4 v2/v3: scripts first + Haiku, A/B on 100 known answers

Desk `tasks/odw-step4-haiku-ab`, 2026-12-13. Code: branch `chief/odw-step4-haiku-ab`
(`core/src/standard-search-v3.ts`, `--v3` on `directory-dossier.mjs`; v2 stays the default). Reads only: no D1
candidate or `government_websites` write, no new governments. Proposal being tested: `drafts/odw-cheaper-step4-v2`.

## What was built

- **Step 3 addresses (`v3Leads`):** `<name>.<state>.gov`, state platform paths (`local.wv.gov/<name>`,
  `in.gov/towns/<name>`), vendor subdomains (`villageof<name>.myruralwater.com`, `<name>.municipalimpact.com`).
  Resolved first, fetched through the polite fetcher (robots, honest User-Agent, no wall workarounds).
- **Unique-name gate:** a guessed page need not name the county when no other Census government of that state
  (any type) has the name (`uniqueNameIds`). The page must still name the state and pass the homepage rules; township-city,
  hacked, lapsed, walled and stale rules and the verifier are unchanged. Not done: the draft's extra
  `/contact` page fetch for state evidence.
- **Routing (`routeStepFour`):** settled, skip, `haiku_escalation` (one of 7 closed reasons, `ESCALATION_REASONS`), or
  `haiku_search` (scripts left no answer). Nothing goes to Sonnet.
- **Bug found by the A/B:** the dossier script fetched `platform` pages (step 5) but never read them, so v2 could not
  settle a platform or vendor address. Under `--v3` they are read. v2 behaviour is unchanged.

## Sample

100 governments decided in runs 6a-8a: all 32 accepted AI sites (`website_candidates` source `ai`, found 2026-12-12
13:45 UTC onward) and 68 seeded random `not_found` governments (same window, seed 20261213). Replayed with
`--ids --before 2026-12-12T13:45Z`, so no replay saw a run's own answer. Not drawn: left-open governments (no
recorded answer).

## Results

| Arm                           | Sites found (of 32 known) | Wrong sites | Missed | Tokens                  |
| ----------------------------- | ------------------------- | ----------- | ------ | ----------------------- |
| v2 scripts (baseline)         | 0                         | 0           | 32     | 0                       |
| **Arm 1: v3 scripts only**    | **11**                    | **0**       | 21     | 0                       |
| **Arm 2: v3 scripts + Haiku** | **25** (11 + 14)          | **1**       | **6**  | 1.78M Haiku (see below) |

- **Arm 1 passes the wrong-site bar** (0 wrong; none of the 68 recorded not-founds settled) and settles 11 of 32 with no
  tokens: Eddyville, Jamestown, Arcadia, Climax, Bairoil, Upton, Broadwater (`.nebraska.gov`), Cairo WV (`local.wv.gov`),
  Mount Carmel IN (`in.gov/towns`), Dubberly and White City (`myruralwater.com`). It misses 21 by design (they go to Haiku).
  The v2 gate settled 0 of 100 on the same pages.
- **Arm 2 fails.** Misses: 6 of 32 (about 3.75 per 20; the blind-check standard fails at 2 or more per 20): Lincoln WI,
  Donnybrook ND, Causey NM, Sargeant MN, Fabius NY, The Forks ME. Wrong: Riga Township ND `rigatownship.com`, recorded
  not found. It is a stale (newest minutes 2013) probe page that never names the state; the stale rule says it is not
  the site, and Haiku proposed it anyway ("searches did not surface it"). The verifier would likely refuse it, but a
  proposal that differs from the record is counted as wrong.
- **Holly Township MN:** Haiku gave `hollytownship.gov` (not opened, from a probe title); the recorded site is the county's
  `murray-countymn.com/.../holly.php`. Counted as found, flagged unverified. Morrill KS, Gann OH and Belmore OH were also
  proposed from the brief's page titles rather than from searches, so they match the record but Haiku did not find them.
- **By route (89 Haiku governments):** `haiku_escalation` 44 governments: 12 of 17 known sites found, 26 of 27 recorded
  not-founds confirmed (1 wrong = Riga). `haiku_search` 45 governments: 3 of 4 known sites found, 41 of 41 not-founds
  confirmed.
- **Tokens (Haiku):** 1,781,911 total over 10 researcher runs (3 in wave 1, 3 in wave 2, 4 in wave 3). Wave 2 (455,040 tokens) was cut short by the 200-search-per-turn limit shared with wave 1; its 40 unsearched
  governments were re-run in wave 3 (703,606). Net of that waste: about 1.33M for 89 searched governments = **14.9k per
  searched government**, 13.3k per government of the 100; gross 17.8k. Today's Sonnet figure is about 16k. **Haiku cuts
  the price per token but not the number of tokens**: each researcher reads about 57 KB of dossier for 13 governments
  and runs 52 searches. No saving in tokens without a different design.

## Review and routing fixes

An independent review (Opus, diff only) found real defects; fixed after the A/B ran: `shared_host_or_renamed`,
`empty_or_js_page` and `dissolution_hint` fired too widely (failed county links, guessed blank pages, any "annex" title);
a site demoted by `settleAll` for two governments was routed as no-answer; Indiana's town path was also tried for
townships; v3 records still said state pages were not checked. `routeStepFour` now requires the settlement. Re-routing
the same 100 dossiers offline gives 41 escalations and 48 `haiku_search` (the Haiku runs above used the earlier split of
44 / 45); the settled 11 and every answer are unchanged. Open risk, not fixed: `local.wv.gov` and `in.gov` always
resolve, so a portal page that lists a town could pass the relaxed test for a one-government run; the template
fetches only settle a page that passes the homepage rules and names the state.

## Verdict

- **Arm 1 (scripts, no tokens): pass** on wrong sites; it is a free, safe first pass (34% of known sites).
- **Arm 2 (+ Haiku): fail** (6 misses, 1 wrong). Not safe to replace the Sonnet step 4 as it stands.
- **Do not merge as the default.** v3 can merge behind `--v3` (arm 1 behaviour is safe); keep Sonnet for step 4 until
  a Haiku brief that enforces the stale and state rules passes the same 100.

## One cost cut for the next batch

**Stop reading a full dossier for a `haiku_search` government.** 45 of 89 Haiku governments had no escalation reason, so
their dossier is failed-probe lines (4.4 KB each, about 1.1k tokens) the researcher re-reads on each of its 4 searches.
Give them a 2-line brief (name, county, state, the 4 queries) and keep full dossiers only for the 44 escalations. Estimate
(not measured): about a third of Haiku tokens. Dropping the web search for `haiku_search` governments entirely would save
half, but it loses 3 of the 32 known sites (9%) and is refused here. The big cut still needs a search API
(draft section 2b): 41 of 45 `haiku_search` searches paid for empty results.

## Limits

- 32 known sites; the new templates were fitted to nine of them (Broadwater, Cairo, Mount Carmel, Dubberly, White City
  and others), so arm 1's 11 is an upper bound for new batches.
- Haiku researchers run inside Claude Code's WebSearch, not the standard-search harness; their per-query hits were not
  logged, so which query found a site is unmeasured.
- The not-found recorded answers are the Sonnet researchers' own; about 3 sites may hide among the 68.
- Token counts are the researcher agents' reported totals, including the brief file read.
