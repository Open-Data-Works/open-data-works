# Voters and turnout card: blind check, 2026-12-23

**110 of 110 values right** (Wilson 95% interval 96.6% to 100%; the bar was 95% on at least 60). The
rows are in [`sample.json`](sample.json).

| Kind                                       | Values | Right |
| ------------------------------------------ | -----: | ----: |
| county                                     |     20 |    20 |
| city                                       |     24 |    24 |
| town                                       |     30 |    30 |
| inactive voters                            |     14 |    14 |
| own election board, and its county         |      8 |     8 |
| rows added up (wards, New York's boroughs) |      8 |     8 |
| merged city and county                     |      6 |     6 |

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20261224, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the matching rules,
  the EAC's 2024 file and codebook, and the Census list of governments. It found each row itself.
- **The comparison works:** every right answer was changed by the smallest step, and all 110 then failed.

## What changed after the reader finished

The reader noticed that Danville, Illinois reports exactly 9,000 voters, and that its office wrote it
could not match its data. Reading all such notes gave 29 that are about the totals, and the card now
quotes them.

An independent review then joined the file again with its own code: no row was on a wrong government and
every sum matched. It found one missed village (Yorkville, Wisconsin), seven more counts to hold back, a
wrong note for Montana, and merged cities that did not say whose voters they count. All are fixed. No
other count changed: the same seed drew the same 110 questions, word for word.

## What it does not show

- **Whether the file is right.** The reader copied the file, as the card does. How we look for counts
  that do not fit is in `docs/research/voter-turnout/README.md`.
- **The 60 governments with a count held back** are not drawn.
- **A government we missed.** The 49 rows without a government were read one by one instead.
