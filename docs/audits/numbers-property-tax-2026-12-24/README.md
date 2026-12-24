# Property tax card: blind check, 2026-12-24

**78 of 78 values right** (Wilson 95% interval 95.3% to 100%; the bar was 95% on at least 60). The rows are
in [`sample.json`](sample.json).

| Kind                                    | Values | Right |
| --------------------------------------- | -----: | ----: |
| New York                                |     12 |    12 |
| Texas                                   |     12 |    12 |
| Iowa                                    |     12 |    12 |
| Connecticut                             |     12 |    12 |
| Minnesota                               |     12 |    12 |
| New York town                           |      6 |     6 |
| year very different from the one before |      8 |     8 |
| zero in the file                        |      4 |     4 |

## Two earlier samples, and what changed after each

| Sample | Seed     | Right        | Then                                                                 |
| ------ | -------- | ------------ | -------------------------------------------------------------------- |
| First  | 20261231 | **76 of 77** | A rounding fault of ours was fixed                                   |
| Second | 20270101 | **75 of 75** | An independent review found cards that could mislead; they are fixed |
| Third  | 20270102 | **78 of 78** | The sample above, drawn from the final file                          |

- **The miss was ours.** Megargel, Texas has a rate of 0.77745, and the card showed $0.7774, not $0.7775. The code
  rounded some halves down. It touched 91 of the rates we held then, 13 of them in a newest year, always in the last
  digit. All 4,028 newest rates are now recomputed with whole-number arithmetic and agree.
- **What a sample like this could not show.** It compares the card with the file, so it passes a figure the file has
  wrong. The review found that the Texas file counts part of the rate twice in some county years. Fort Bend County's
  2025 total read $1.17 billion. Seven such county years are now left out. It also found that New York City's figure includes
  school tax, which the card denied, and six names (five cities and the Town of Groton) we had not matched in full. The
  [source notes](../../research/property-tax/README.md) list all of it.

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20270102, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the rules and the states' 18
  files. Each sample had its own reader. None saw our matching or our values.
- **The comparison works:** every right answer was changed by the smallest step, and all 78 then failed.
- **Another program** found all 43,826 figures of the final file in the states' files, and compared about 1.9
  million cells of the every-column files with the raw files: no difference.

## What it does not show

- **Whether the state's figure is right.** Readers noted Reagan County, Texas, whose 2025 rate is a tenth of
  2024's because the file gives only one of its funds, and Rose City, Texas, whose 2024 rate looks like a decimal slip. The card shows each as the file gives it, and says that the year
  is very different from the one before.
- **What a zero means.** Four sampled places have a zero in the state's file. It can be no tax, or no report.
