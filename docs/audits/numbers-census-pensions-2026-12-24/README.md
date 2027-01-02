# Pension investments card: blind check, 2026-12-24

**80 of 80 values right** (Wilson 95% interval 95.4% to 100%; the bar was 95% on at least 60). The rows are in [`sample.json`](sample.json).

| Kind                             | Values |
| -------------------------------- | -----: |
| one plan, every figure given     |     24 |
| one plan, some figures missing   |     30 |
| several plans                    |     18 |
| only the plan of a separate body |      8 |

## Two samples were drawn, and this is the second

**The first** (seed 20261224) came out at 76 of 80, which misses the bar. Its reader and an independent review found real faults:

- a school board's plan counted as the town's (Guilford, Connecticut), and long-term amounts of 2017 and 2018 shown as "Not reported" though the
  plan's total and cash give them;
- totals that other figures of the same plan contradict, plans counted twice, plans under the wrong place, and a line on kinds of investment that
  rested on Census's estimates.

One of the four was the reader's: a 0 without flags is an unanswered line, which our instructions had not said. They also named three item codes wrongly; the
reader followed Census's layout instead. The codes in the instructions now come from the code itself. All faults were fixed and the whole file built again.

**The second** (seed 20270418) was drawn after the fixes and read by another reader, who had seen neither the first sample nor our matching. It had
the questions, the rules and Census's files only.

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, from the bundled file.
- **The comparison works:** every right answer was changed by the smallest step, and all 80 then failed.
- **Another program,** the reviewer's, read the first build from the raw files: 4,051 of 4,077 plans agreed on every year, and the other 26 were the ones
  matched by name.

## What it does not show

- **That the survey is right.** The check compares the card with the survey, not with the plans' own reports.
- **That every plan of a place is in the survey.** The rules for which plans count are ours, and the reader was given them.
- **One case is doubtful by our own rule:** a net position of $1 makes us leave out a total of $12,685,744 that is probably right.
