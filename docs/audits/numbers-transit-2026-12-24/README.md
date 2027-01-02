# Public transit card: blind check, 2026-12-24

**92 of 93 values right** (98.9%; Wilson 95% interval 94.2% to 99.8%; the bar was 95% on at least
60). The rows are in [`sample.json`](sample.json).

| Kind               | Values | Right |
| ------------------ | -----: | ----: |
| city               |     18 |    18 |
| small city service |     18 |    18 |
| county             |     20 |    20 |
| town or township   |     10 |    10 |
| read one by one    |      9 |     8 |
| money              |     10 |    10 |
| years before       |      8 |     8 |

**The miss:** "Shelby Public Transit" in Sidney, Ohio. The reader could not tell from the files whose it is and said
missing. The web address FTA lists for it is the city of Sidney's. We counted it as a miss.

## Three samples

Each had its own seed, governments and reader; every reader was on a different model from the builder and got only
the questions, the rules, FTA's two files and the Census list of governments.

| Seed     |    Right | What happened                                                                                                                                                                                                      |
| -------- | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 20261231 | 92 of 92 | Before the review's changes.                                                                                                                                                                                       |
| 20270101 | 85 of 93 | **Did not pass.** All 8 misses were the "years before": the reader gave the trips of 2025 where the question asked for 2022 or 2024. The card equals FTA's file in all 8, and equals the reader's number for 2025. |
| 20270102 | 92 of 93 | The record. The rules were not changed; only the reader was told to read each question in full.                                                                                                                    |

**The comparison works:** every right answer was changed by the smallest step, and all 93 then failed.

## The review

A separate reviewer recomputed every number of every agency with its own code: no difference. It read all 1,051
matches of that build and found no wrong government. Fixed after it:

- Trips of 2022 to 2024 that FTA marks as questionable or waived now carry the mark (Montgomery County, Maryland).
- Two agencies we had left out are matched: McDowell County, North Carolina, and CyRide of Ames, Iowa.
- The text on the fiscal year, on missing numbers and on waived numbers says no more than the file does.

## What it does not show

- **Whether the agency's own report is right.**
- **How many agencies we left out by mistake.** The sample is drawn from the governments with a card. The 44 agencies
  we do not match outside Puerto Rico are listed in `docs/research/city-transit/README.md`.
