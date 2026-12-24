# Electric utility card: blind check, 2026-12-24

**96 of 97 values right** (99.0%; Wilson 95% interval 94.4% to 99.8%; the bar was 95% on at least 60). The
rows are in [`sample.json`](sample.json).

| Kind                       | Values | Right |
| -------------------------- | -----: | ----: |
| city                       |     14 |    14 |
| small city (short form)    |     18 |    18 |
| county or town             |     16 |    16 |
| utility under another name |     15 |    15 |
| matched by hand            |      6 |     6 |
| homes and average bill     |     12 |    12 |
| price and revenue          |      8 |     8 |
| minutes without power      |      8 |     7 |

**The miss:** for Lansing, Michigan the reader gave 92 minutes, the file's figure without major storms. With
them it is 422, which the card shows. We counted it as a miss.

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20261230, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the rules, EIA's four
  sheets and the Census list of governments. It used general knowledge for two well-known names (JEA and
  Jonesboro's City Water and Light).
- **The comparison works:** every right answer was changed by the smallest step, and all 97 then failed.

## Before this sample

A first sample (seed 20261229) was right on 94 of 95. The miss was Sevier County, Tennessee: the utility may
be the city of Sevierville's. A separate review checked all 1,818 utilities with its own code. It found no
wrong namesake and no wrong amount, but these faults, all fixed before this sample:

- Tennessee utilities that are now authorities of their own stood under their city. Thirteen were taken out.
- Nashville showed 0 minutes without power and Milan 12,532, both mistakes in the file.
- Cerritos and Corona, California showed a price that leaves out delivery.

## What it does not show

- **Who owns a utility, beyond its name and counties.** The survey does not say. An authority that EIA files
  under a city's name can still stand under that city outside Tennessee.
- **Whether the utility's own report is right.**
