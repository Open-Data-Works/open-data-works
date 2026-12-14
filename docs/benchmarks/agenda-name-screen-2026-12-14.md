# Agenda title private-name screen — benchmark (rules `names-v1`)

Task `odw-build-name-screen`. Counts only; no titles or names are stored in git (the sample files
stay outside the repo).

## Method

- Pools drawn from live `agenda_items` (not superseded, not AgendaCenter, title ≤ 160 chars) by a
  fixed hash of the id, so they can be redrawn: uniform pools `(id*7919)%1000 = 17` (A) and `= 311`
  (C); candidate-rich pools (title mentions appeal, claim, variance, applicant, owner, honoring,
  memory, petition, permit, resident or "from") with `(id*7919)%100 < 8` (B) and `BETWEEN 40 AND 47`
  (D). 1,611 titles in all.
- Each title was judged blind (without the screen's output) by a separate Claude Opus agent: does
  it name a private individual? Officials, appointees, staff presenters, businesses, places and
  famous people count as not private. The judge is a model, not a human; a human re-judge of a
  subsample is still open.
- The rules were tuned on pools A and B only. C and D are a holdout, scored once.
- The screen ran with no officials list (rosters were not loaded for the benchmark), so an
  official named in a title counts against precision here but not in production.

## Results

| Pool                | Titles | Judged private |  TP |  FP |  FN |
| ------------------- | -----: | -------------: | --: | --: | --: |
| A uniform (tuned)   |    401 |             18 |  15 |   4 |   3 |
| B rich (tuned)      |    400 |             31 |  27 |  23 |   4 |
| C uniform (holdout) |    410 |              7 |   4 |  14 |   3 |
| D rich (holdout)    |    400 |             35 |  28 |  18 |   7 |

| Set                               |           Precision |              Recall |
| --------------------------------- | ------------------: | ------------------: |
| Holdout C+D (32 TP, 32 FP, 10 FN) | 50% (95% CI 38–62%) | 76% (95% CI 61–87%) |
| Tuned A+B (42 TP, 27 FP, 7 FN)    | 61% (95% CI 49–72%) | 86% (95% CI 73–93%) |

Pools C and D are enriched for likely names, so precision there is not the rate over all titles;
in the uniform pools about 1 title in 22 is masked (19 of 401 and 18 of 410). Recall is among titles judged private.

## Reading it

- Roughly a quarter of private names in the holdout are not masked, and half of what is masked is
  not a private person (mostly a vendor, program or staff name). The screen errs toward masking;
  the cost is withheld text, the risk is the missed quarter.
- It does not clear a 95% bar. Titles can still name members of the public, and the v1 caveat says so.
- Known misses: a lone surname with no first name and no context ("Setback Variance" after a
  surname), names inside parentheses, ALL-CAPS "SURNAME, FIRST" after labels, first names not on
  the list.
- Redo after any rules change: bump `NAME_SCREEN_VERSION`, redraw fresh pools, re-judge.

## Decision (chief, 2026-12-14)

- Accepted for v1 at about 76% recall without a human re-judge: masking three in four private names
  beats none, over-masking costs only readability. The public v1 caveat states that some private
  names may still appear.
- `export-v1.mjs` refuses to export agenda items while any item is unscreened (pending > 0).
- After the PR merges: run `agenda-name-screen.mjs --apply`, then report.
