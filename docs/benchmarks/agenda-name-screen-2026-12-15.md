# Agenda title private-name screen, round 2 — benchmark (rules `names-v2`)

Task `odw-build-name-screen-2`. Counts only; no titles or names are in git (sample files stay outside
the repo). Method as in `agenda-name-screen-2026-12-14.md`: pools drawn from live `agenda_items`
(`superseded_at IS NULL`, platform not AgendaCenter, title ≤ 160 chars) by a fixed hash of the id;
each title judged blind by a separate Claude Opus agent (private individual or not; officials, staff,
businesses and famous people count as not private); the screen ran with no officials list. The judge
is a model, not a human.

## What changed (v1 → v2)

The trackers refresh found private names left in applicants, a letter writer and payroll lines.
New rules: payroll lines ("Add X to the payroll", resignations on a payroll line), label forms
(`Variance/Surname`, `Surname, J - Special Use Permit`, `Surname - Petition`, `Surname Residence`,
`(Name) Case`, `SURNAME, FIRST` after a case number, a title that is only a name, `Surname ET AL`),
letter, email and testimony writers, `request from`, `filed/submitted by`, `deed to`, `leave of
absence for`, `presented to`, decedents, and "X and Y are requesting". A final period no longer
joins the name.

## Results

Tuning sample (rules were written against its misses, so its v2 numbers are inflated):

| Pools                                                 | Titles | Judged private |      v1 recall |      v2 recall |
| ----------------------------------------------------- | -----: | -------------: | -------------: | -------------: |
| E, G uniform (hash 523, 777); F rich (hash%100 60–66) |  1,285 |             88 | 57% (50 of 88) | 83% (73 of 88) |

Holdout, drawn after the rules were frozen and scored once (U = uniform H hash 144 and J hash 905;
K = candidate-rich, hash%100 80–86, 450 titles):

| Set     | Titles | Judged private | v1 TP/FN | v2 TP/FN | v1 recall (95% CI) | v2 recall (95% CI) | v1 precision | v2 precision |
| ------- | -----: | -------------: | -------- | -------- | ------------------ | ------------------ | -----------: | -----------: |
| U (H+J) |    819 |             31 | 11 / 20  | 13 / 18  | 35%                | 42%                |     11 of 32 |     13 of 39 |
| K rich  |    450 |             87 | 49 / 38  | 59 / 28  | 56% (46–66%)       | 68% (57–77%)       |          71% |          69% |
| All     |  1,269 |            118 | 60 / 58  | 72 / 46  | 51% (42–60%)       | 61% (52–69%)       |          59% |          58% |

## Reading it

- On fresh data the new rules lift recall by about ten points (51% → 61%) at the same precision.
  The target shapes are now caught; what is left is a long tail of other shapes (a name after a
  case number or dash, "honoring X", personnel moves such as promotions and resignations, a name
  with no context word at all).
- This judge was stricter than round 1's (v1 scores 51% here against 76% there), so the two
  benchmarks are not comparable number to number. The 95% bar is not met; the v1 caveat on public
  surfaces ("some private names may still appear") still stands, and should say that most
  but not all are masked.
- Rule-by-rule gains are now small per rule; further recall needs a different approach (an AI
  reader under `.claude/rules/ai-readers.md` would need the chief's budget) rather than more rules.
- Redo after any rules change: bump `NAME_SCREEN_VERSION`, redraw fresh pools, re-judge.

## After the independent review

An independent review found the new rules over-masked businesses (single-word labels, "Letter from
Verizon Wireless", "et al" with pharma companies), officials (a title word taken as part of a name,
an appointment on a payroll line) and non-people on payroll lines. Fixes: official-title words are
never name words, appointment wording and "as Fire Chief"-style roles are exempt, label forms keep
only individual-case types (petition, letter, variance, driveway...), a title that is only a name
needs a known given name or a time slot, and more business words. The holdout was re-scored once
more afterwards (so it is no longer pristine): 70 of 118 private names masked (59%, 95% CI 50–68%),
precision 64% (70 of 110 masked titles; was 58%). Tuning sample: 82% recall.
