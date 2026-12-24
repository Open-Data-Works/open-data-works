# Local pensions card: blind check, 2026-12-24

**80 of 80 values right** (Wilson 95% interval 95.4% to 100%; the bar was 95% on at least 60). The rows are in
[`sample.json`](sample.json). It was the only sample drawn. After an
independent review we drew it again with the same seed: the same places and the same values.

| Kind                        | Values | Right |
| --------------------------- | -----: | ----: |
| Pennsylvania, one plan      |     16 |    16 |
| Pennsylvania, several plans |     22 |    22 |
| Connecticut                 |     20 |    20 |
| California                  |     22 |    22 |

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20270201, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the rules and the states' five
  files. It did not see our matching or our values.
- **The comparison works:** every right answer was changed by the smallest step, and all 80 then failed.
- **Another program** read every government and year from the raw files and agreed with ours, and compared all 145,275 cells
  of the every-column files with the raw files: no difference.
- **California's column names are cut short in the file.** The Controller's own list of columns confirms which is the asset
  and which the liability.

## What it does not show

- **Whether the state's figure is right.** The reader noted a plan at 314% (Vernon Township, Pennsylvania) and plans at $0. The card
  shows them as filed, and says that a $0 can mean no amount was reported.
- **Whether a $0 is real.** Some plans with members are listed at $0. The card says so.
- **Whether every plan is in the file.** The card says when the number of plans is not the same every year.
