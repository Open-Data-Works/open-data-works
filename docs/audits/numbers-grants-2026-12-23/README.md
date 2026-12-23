# Federal grants card: blind check, 2026-12-23

**75 of 76 values right** (98.7%; Wilson 95% interval 92.9% to 99.8%; the bar was 95% on at least 60).
The rows are in [`sample.json`](sample.json).

| Kind                                | Values | Right |
| ----------------------------------- | -----: | ----: |
| county                              |     14 |    14 |
| city                                |     18 |    18 |
| township                            |     12 |    12 |
| large ($20 million or more)         |      8 |     7 |
| with departments under another name |      6 |     6 |
| below zero                          |     12 |    12 |
| net zero                            |      6 |     6 |

The miss: Gwinnett County, Georgia shows $40,595,925; the reader got $40,785,648 by counting the Gwinnett
County Board of Health. We leave boards out as separate bodies, and the reader noted that this one arguably is.

## How

- **Draw:** `scripts/numbers-check.mjs`, seed 20270111, from the final bundled file. The dataset was not
  deployed yet, so the script asked a local copy of the api's two check routes, run on the same core
  functions, with every government in the Census file.
- **Official side:** a second reader, on a different model, got only the questions, the matching rules
  and USAspending's two files. It searched the names itself and did its own sums.
- **Two earlier draws, each with its own reader:** 65 of 67 (seed 20261231) and 67 of 68 (seed 20270104). The
  first draw's misses were departments we did not recognize, Long Beach Airport ($24.3 million) and Pinellas
  County's human rights office, and led to rule fixes. The second's was "King County OIRM", a county
  office with a $141,000 cut, which we still miss. The third draw was made because totals of zero or
  less became public after the second; the data did not change between them.

## What it does not show

- The reader was told our rules on what counts as a separate body. It checked that we apply them, not
  that every reader would draw the line there.
- It draws only from matched governments, so it cannot find a government we missed entirely.
- Whether agencies reported their grants correctly to USAspending.
