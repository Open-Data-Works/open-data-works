# Public libraries card: blind check, 2026-12-24

**93 of 93 values right** (Wilson 95% interval 96% to 100%; the bar was 95% on at least 60). The rows are
in [`sample.json`](sample.json).

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20261226, from the bundled file.
- **Official side:** a second reader, on a different model, got only the questions, the matching rules,
  the survey's 2024 file and guide, and the Census list of governments. It found each library itself and
  was told to refuse one that looks like another government's.
- **The comparison works:** every right answer was changed by the smallest step, and all 93 then failed.

## This is the second check

The first (seed 20261225) was 86 of 86. **It missed wrong matches that an independent review then found**
by joining the file again with its own code:

- Rochester Hills' library was under Rochester, and the City of Milan's under Milan Township (Michigan).
- A library serving two counties was under one of them (Dallam and Hartley, Texas).
- 30 county library districts, most in Ohio, were shown as the county's.
- Two closed libraries showed 0 buildings instead of "Not reported".

The rules were changed, and 70 fewer libraries are matched. The review also recomputed every number of
the matches it was given and found no difference. The sample was then drawn again with a new seed.

## What the reader doubted

- **Cuyahoga County, Ohio:** the survey lists it as a county library, but its area is a school district's.
  It may have a board of its own. The card says that can be so.
- **Lamb County, Texas:** the survey also lists Olton's library as a county one. We leave that one out.
- **Shepherdstown, West Virginia:** a city library that serves the whole county.
- **Wilson County, Tennessee:** its two libraries may be run together with the cities.
- **Hanover, New Hampshire:** both of its libraries were taken as the town's.

## What it does not show

- **Whether the library's own report is right.** The reader copied the file, as the card does.
- **Every wrong match.** A sample this size can miss a rare kind of error, as the first one did.
