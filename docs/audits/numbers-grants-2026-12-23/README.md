# Federal grants card: blind check, 2026-12-23

**67 of 68 values right** (98.5%; Wilson 95% interval 92.1% to 99.7%; the bar was 95% on at least 60).
The rows are in [`sample.json`](sample.json).

| Kind                                | Values | Right |
| ----------------------------------- | -----: | ----: |
| county                              |     16 |    15 |
| city                                |     20 |    20 |
| township                            |     14 |    14 |
| large                               |      9 |     9 |
| with departments under another name |      9 |     9 |

The miss: King County, Washington shows $359,928,919; the reader got $359,787,919. We do not recognize
"King County OIRM", a county office with a $141,000 cut. The card says such departments may be missing.

## How

- **Draw:** `scripts/numbers-check.mjs`, seed 20270104, from the final bundled file. The dataset was not
  deployed yet, so the script asked a local copy of the api's two check routes, run on the same core
  functions, with every government in the Census file.
- **Official side:** a second reader, on a different model, got only the questions, the matching rules
  and USAspending's two files. It searched the names itself and did its own sums.
- **An earlier draw** (seed 20261231) gave 65 of 67. Both misses were departments we did not
  recognize: Long Beach Airport ($24.3 million) and Pinellas County's human rights office. The rules were
  fixed, and this record is a new draw read by a new reader. One government is in both draws.

## What it does not show

- The reader was told our rules on what counts as a separate body. It checked that we apply them, not
  that every reader would draw the line there. It named the closest calls: Cherokee County, Georgia's
  health department (counted, since the county is its recorded parent) and the Road Commission for
  Oakland County, Michigan (not counted).
- It draws only from governments that show a total, so it cannot find a government we missed entirely.
- Whether agencies reported their grants correctly to USAspending.
