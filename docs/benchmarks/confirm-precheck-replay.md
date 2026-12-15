# Confirming pass without a model: replay on the 2026-12-14 cohort

Counts only (no names). Code: `projects/gap-map/core/src/confirm-precheck.ts`; ops query
`ops/queries/60-confirm-precheck.sql`; script `scripts/confirm-precheck.mjs`.

## The cohort

On 2026-12-14 a stronger model confirmed 429 governments (`website_absences` rows, publisher
`research`, note "confirming pass, stronger model"), about $127, so about $0.30 each. Every one
already had a standard-search `not_found` (v2, four queries) and at least one directory or probe
voice saying "no website"; 410 became `confirmed_none`, 19 stayed `none_found`.

## Stage 1 replay (stored checks, from D1, 2026-12-15)

The cohort re-run through the stored checks as if the research absence were not there. The SQL
emulates the note word rules with `LIKE` (the code's rules are word-bounded and exact); the
independent review (before this replay was rerun) found the first version of the rules too loose
and added the withdrawn/reopened check and the walls/robots/blocked/parked words.

| Check                                                               | Governments |
| ------------------------------------------------------------------- | ----------: |
| In the cohort                                                       |         429 |
| No independent directory/probe voice                                |           1 |
| A pending/inconclusive/accepted or unreachable candidate            |          26 |
| An earlier none or not_found withdrawn or reopened                  |          64 |
| `not_found` note mentions a wall, block, robots or challenge        |          71 |
| ...a lapsed, parked or expired address                              |           8 |
| ...a hack, a dissolved or merged government, a near miss, and so on |           4 |
| Fewer than four queries                                             |           0 |
| **Clearly none by the stored checks**                               |     **266** |
| Needs a model                                                       |   163 (38%) |

(Checks overlap, so the rows do not sum to 163.)

## Expected cost

A seeded 10% (at least 10) of the clearly-none go to a blind stronger-model check, and those
confirmations are recorded the ordinary way. For this cohort: 163 + 27 = 190 governments to a model
instead of 429. At the same average cost per government (about $0.30): $56 instead of $127,
**a 56% reduction (about $71)**, before the fresh stage.

## What this does not show

- Stage 2 (a fresh scripted re-check, `directory-dossier.mjs --standard`) needs live fetching and
  was not replayed. It can only move governments from clearly-none to needs-model, so the saving
  above is an upper bound; each 33 governments it rejects costs about $10.
- The replay cannot measure precision: the 429 model confirmations were not recorded as agreeing or
  disagreeing with the stored search, so how often a model would have found a site that the stored
  evidence missed is unknown. The audit sample measures it from the first real run: two or more
  sites found in a sample fails the batch (rulings/directory-not-found, section 3) and no scripted
  none from it is recorded.
- A scripted none rests on the stored search (a model's four searches) plus the directory voices
  and a fresh scripted check. It adds no new web search. That is weaker than an independent
  re-search, which is why it is limited to the cases above and audited.
