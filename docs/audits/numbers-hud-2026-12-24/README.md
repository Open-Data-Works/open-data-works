# HUD lines on the Federal grants card: blind check, 2026-12-24

**101 of 101 values right** (Wilson 95% interval 96.3% to 100%; the bar was 95% on at least 60). The rows
are in [`sample.json`](sample.json).

| Kind                               | Values | Right |
| ---------------------------------- | -----: | ----: |
| county, total                      |     14 |    14 |
| city, total                        |     18 |    18 |
| town, total                        |     16 |    16 |
| no 2025 grants total, HUD's total  |      5 |     5 |
| block grant                        |      8 |     8 |
| HOME                               |      8 |     8 |
| HOME money is a group's            |     14 |    14 |
| HOME money is its own              |     10 |    10 |
| homelessness, and housing for AIDS |      8 |     8 |

## How

- **Draw:** `scripts/numbers-check.mjs draw --local --only HUD`, seed 20261228, from the bundled file. The
  card's own total has its own check (`numbers-grants-2026-12-23`).
- **Official side:** a second reader, on a different model, got only the questions, the matching rules,
  HUD's file (with a CSV copy of its one sheet) and the Census list of governments.
- **The comparison works:** every right answer was changed by the smallest step, and all 101 then failed.

## Before this sample

A first sample (seed 20261227) was right on 80 of 80, but did not ask whose the HOME money is. A separate
review then matched all 1,240 grantees with its own code and found no wrong government or amount. It did find that
a group's money was not marked in the citation or the data file. That was fixed, the question was added,
and this new sample was drawn.

## What it does not show

- **What a government will really get.** These are amounts HUD set aside.
- **How a group splits its money.** Halifax County, North Carolina is listed only as the lead of a group.
  HUD's file does not name the members.
