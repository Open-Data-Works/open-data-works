# Pension investments card with California's own figures: blind check, 2026-12-25

**All 65 values from the state's files are right** (Wilson 95% interval 94.4% to 100%). **With the federal survey's part of the card it is 141 of 145**
(93.1% to 98.9%); the bar was 95% on at least 60. The rows are in [`sample.json`](sample.json), the four misses included.

| Kind                                             | Right | Read |
| ------------------------------------------------ | ----: | ---: |
| California: newest returns and costs, 35 places  |    35 |   35 |
| California: return in 2012, from the older file  |    30 |   30 |
| Federal survey: one plan, every figure given     |    22 |   24 |
| Federal survey: one plan, some figures missing   |    28 |   30 |
| Federal survey: several plans                    |    18 |   18 |
| Federal survey: only the plan of a separate body |     8 |    8 |

**The four misses** are investment costs of $0 in the federal survey (Montgomery Township, Pennsylvania; Oklahoma County; Greenbush, Minnesota; Plains,
Montana). The survey flags these as reported, so the card shows $0. The reader gave "not reported", because our rules said a cost of 0 is a blank
without saying clearly that this holds for the state's files only. The rules are clearer now. The four stay counted as wrong.

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20270317, from the bundled files.
- **Reader:** another model, with the questions, the rules and the official files only. It had not seen the code or our matching.
- **The comparison works:** every right answer was changed by the smallest step, and all 145 then failed.
- **A second program** read the four state files again: all 5,355 values of the 58 plans are the same. The nine stored files with every column equal the
  raw ones in all 1,008,176 cells.

## Changed after the check

An independent review recomputed every value and found no difference, but found cards that could mislead. So Alameda and El Cerrito, which file a 1% return
without any investment income, no longer have a card from these files, and returns that do not fit together carry a note. The other 143 sampled values
are shown exactly as they were read; the two of these cities ("Not reported") are no longer on a card. The sample was not drawn again.

## What it does not show

- **31 of the 65 state values are "Not reported".** They test that we do not fill a gap; the other 34 test an amount or a rate. The second program covers all.
- **That the state's figures are right.** The check compares the card with the state's files, not with the plans' own reports.
