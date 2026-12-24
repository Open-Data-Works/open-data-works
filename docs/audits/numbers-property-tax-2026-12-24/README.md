# Property tax card: blind check, 2026-12-24

**75 of 75 values right** (Wilson 95% interval 95.1% to 100%; the bar was 95% on at least 60). The rows are
in [`sample.json`](sample.json).

| Kind                                    | Values | Right |
| --------------------------------------- | -----: | ----: |
| New York                                |     12 |    12 |
| Texas                                   |     12 |    12 |
| Iowa                                    |     12 |    12 |
| Connecticut                             |     12 |    12 |
| Minnesota                               |     12 |    12 |
| New York town                           |      3 |     3 |
| year very different from the one before |      8 |     8 |
| zero in the file                        |      4 |     4 |

## The first sample found a fault of ours

A first sample (seed 20261231) was right on **76 of 77**. The miss was ours: Megargel, Texas has a rate of
0.77745, and the card showed $0.7774, not $0.7775. The code rounded some halves down. It touched 91 of the rates
we hold, 13 of them in a newest year, always in the last digit. It is fixed, all 4,025 newest rates were
recomputed with whole-number arithmetic and agree, and the sample above was drawn after the fix.

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20270101, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the rules and the states' 18
  files. Each sample had its own reader. Neither saw our matching or our values.
- **The comparison works:** every right answer was changed by the smallest step, and all 75 then failed.
- **Another program** read all 29,260 figures from the same files and agreed with ours, and compared about 1.9
  million cells of the every-column files with the raw files: no difference.

## What it does not show

- **Whether the state's figure is right.** Both readers noted Reagan County, Texas: its 2025 rate is a tenth of
  2024's, because the file gives only one of its funds. The card shows it as the file gives it, and says that the year
  is very different from the one before.
- **What a zero means.** Four sampled places have a zero in the state's file. It can be no tax, or no report.
