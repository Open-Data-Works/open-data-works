# Local pensions card, with California's counties and older years: blind check, 2026-12-25

**138 of 138 values right** (Wilson 95% interval 97.3% to 100%; the bar was 95% on at least 60). The rows are in
[`sample.json`](sample.json). After an
independent review we changed how blanks are read and drew again with the same seed. 137 of the 138 questions were the same, and
their answers were kept. Fowler dropped out, because its 2018 has no total any more; Vallejo took its place and the reader
answered that question fresh. The first draw was also 138 of 138.

| Kind                                 | Values | Right |
| ------------------------------------ | -----: | ----: |
| California, city, newest year        |     20 |    20 |
| California, county, newest year      |     20 |    20 |
| California, city, budget year 2018   |     20 |    20 |
| California, county, budget year 2018 |     20 |    20 |
| Pennsylvania, one plan               |     16 |    16 |
| Pennsylvania, several plans          |     22 |    22 |
| Connecticut                          |     20 |    20 |

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20270311, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the rules and the states' eight
  files. It did not see our matching or our values.
- **The comparison works:** every right answer was changed by the smallest step, and all 138 then failed.
- **Another program** read all four California files and got the same 9,779 amounts for the governments we matched, and compared their 68,916 cells with
  the every-column files: no difference.
- **What was shown before:** every year of the 2,167 governments already on the card has the same figures, except Mammoth Lakes. Its
  2021 and 2022 have no total any more, because the older file shows that the blank internal service funds are missing amounts.

## What it does not show

- **What the review found, not this check:** Fowler's totals before 2021 and Kings County's for 2022 and 2023 left out a fund. A reader who adds up
  the file's amounts gets the same sum, so a check of values cannot see it: Fowler was in the first draw and passed. Both are fixed, and a test covers them.
- **Whether the state's figure is right.** The reader noted Sonoma County, whose 2025 amount is almost all under internal service funds.
  The card shows it as filed.
- **Totals in the state's older files** can include trust funds. The card adds up the three other types of fund and says so.
- **Mountain House,** a new city, is in the state's file but not in our list of governments. It has no card.
