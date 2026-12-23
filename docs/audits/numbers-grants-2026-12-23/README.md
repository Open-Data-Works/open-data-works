# Federal grants card: blind check, 2026-12-23

**77 of 80 values right** (96.3%; Wilson 95% interval 89.5% to 98.7%; the bar was 95% on at least 60).
The rows are in [`sample.json`](sample.json).

| Kind                                | Values | Right |
| ----------------------------------- | -----: | ----: |
| county                              |     14 |    14 |
| city                                |     18 |    18 |
| township                            |     12 |    12 |
| large ($20 million or more)         |     10 |     8 |
| with departments under another name |      8 |     7 |
| below zero                          |     12 |    12 |
| net zero                            |      6 |     6 |

The three misses are all about which offices belong to the government:

- **Boston:** the reader added the Boston Public Health Commission ($21.6 million), and noted it is legally
  separate. We leave it out.
- **Kansas City, Missouri:** the reader added the Board of Police Commissioners ($1.3 million), which
  the state appoints. We leave it out.
- **Adams County, Colorado:** the reader added the district attorney ($42,346). In Colorado that office
  serves a judicial district, not one county. We leave it out.

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20270201, from the bundled file, with every
  government in the Census file.
- **Official side:** a second reader, on a different model, got only the questions, the matching rules
  and USAspending's two files. It searched the names itself and did its own sums.

## What changed after the reader finished

- **Cents.** The page shows whole dollars; this reader answered in cents, so 26 right answers first
  counted as wrong. The comparison now allows 50 cents. A $1 difference still fails.
- **Three offices added.** The reader counted "KCMO Health Dept" for Kansas City, which we had missed.
  Adding it, and the Kern and Butte county district attorneys, changed three governments. The same seed
  then drew the same 80 questions, word for word, and the reader's answers were compared with the new values. Before
  that change the score was also 77 of 80, with Kansas City wrong by $590,834 more.

## Earlier draws

Each had its own reader: 65 of 67 (seed 20261231), 67 of 68 (seed 20270104) and 75 of 76 (seed
20270111, the first release). This fourth draw was made because 67 governments were added.

## What it does not show

- The reader was told our rules on what counts as a separate body. It checked that we apply them, not
  that every reader would draw the line there.
- It draws only from matched governments, so it cannot find one we missed. The sweep of unmatched
  names in `docs/research/federal-grants/README.md` looks for those.
- Whether agencies reported their grants correctly to USAspending.
