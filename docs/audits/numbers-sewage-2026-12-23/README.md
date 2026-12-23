# Sewage plants card: blind check, 2026-12-23

**81 of 83 values right** (Wilson 95% interval 91.6% to 99.3%; the bar was 95% on at least 60). The
rows are in [`sample.json`](sample.json).

## How

- **Draw:** `scripts/numbers-check.mjs draw --local`, seed 20261226, from the built file: cities,
  counties, townships, governments whose utility holds the permit, and governments with several plants.
- **Official side:** a second reader got only the questions, the matching rules and the official EPA
  and Census files. It searched the names itself and did its own counts.
- **Test of the comparison:** every right answer was changed first, and all 83 changed answers failed.
- **Every permit, not only the sample:** `docs/research/wastewater/recount.py` recounted all 17,301
  permits on the page from EPA's raw files, with none of the loader's code: 0 differences.

## The two misses, both too low

- **Fairfield County, Ohio** (shown 4, read 5): "Fairfield Co Utilities" was left out because EPA gives
  the plant an unusual owner code.
- **Bucks County, Pennsylvania** (shown 3, read 5): the county's water and sewer authority also holds two
  plants outside the county.

Both were fixed after the check, with the other permits of the same two kinds. The first fix for Fairfield
did not work, though this page said it did; a second code review caught it. Its other findings
added 15 plants, moved one to another government and took five off (four drinking water plants, one shared
authority). Each change was read by hand. The score above is from before all of these and was not raised.

## Two earlier draws

- **Seed 20261224, thrown away.** The first reader questioned how we chose a permit's current version. It
  was right: EPA numbers the current version 0, and higher numbers are past terms. The rule was fixed and
  the data rebuilt, so those answers were never compared.
- **Seed 20261225, 83 of 83, replaced.** A separate review of the code then found about 30 permits on the
  wrong government or not for sewage: places of one name in a county EPA had wrong, a city and a town
  of one name, drinking water plants, a zoo. That draw could not catch the county errors, because
  its reader was told to trust EPA's county. The matching was fixed, and this draw's reader was told to
  check the county against the ZIP code and city.

## What the reader doubted

- **Charles County, Maryland:** two public plants whose permits name only the plant. Not counted, so the
  county's figure is probably low.
- **Leavenworth and Marshall Counties, Kansas:** sewer districts' plants, held by the county now or on
  earlier permits. Counted.
- **Huron County, Ohio:** the county airport's plant. Counted; an airport authority may be separate.
- **Grant County, Kentucky:** the permit says only "Grant County STP". Counted.

## What it does not show

- The reader was told our rules on what counts as a separate body. It checked that we apply them, not
  that every reader would draw the line there.
- It draws only from matched governments, so it cannot find one we missed. See the unmatched names in
  `docs/research/wastewater/README.md`.
- Whether plants reported correctly to EPA.
