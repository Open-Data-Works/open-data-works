# Bridges card: blind check, 2026-12-23

**79 of 79 values right** (Wilson 95% interval 95.4% to 100%; the bar was 95% on at least 60). The rows are in [`sample.json`](sample.json).

| Kind                                     | Values | Right |
| ---------------------------------------- | -----: | ----: |
| county                                   |     14 |    14 |
| city                                     |     16 |    16 |
| township                                 |     14 |    14 |
| many bridges (100 or more, not a county) |      6 |     6 |
| poor                                     |      7 |     7 |
| closed                                   |      8 |     8 |
| "at least" (matched in part)             |      8 |     8 |
| merged city and county                   |      6 |     6 |

## How

- **Draw:** `scripts/numbers-check.mjs`, seed 20261227, from the bundled file. The dataset was not deployed yet, so the script asked a local copy of the api's two check routes, run on the same core functions, with all 38,736 governments from the Census file.
- **Official side:** a second reader, on a different model, got the questions, the National Bridge Inventory file and Census's 2020 code lists. It found each government's codes from its name and wrote its own parser. Its command log shows it did not open our values or code.
- An earlier draw (seed 20261226), before partly matched governments were included, gave 70 of 70. The same reader did both, so it knew the file the second time.

## What it does not show

- The reader was told our rules for owner codes, merged governments and unclear owners. It checked that we apply them, not that they are right. Those rules were tested against state bridge lists and the bridges' coordinates: `docs/research/nbi-bridges/README.md`.
- Whether the state gave the right owner or condition to the federal inventory.
- The kinds are chosen to be hard, so this is not a rate for the whole country.
