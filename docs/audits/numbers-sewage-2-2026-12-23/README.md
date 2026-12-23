# Sewage plants card: second blind check, 2026-12-23

**118 of 120 values right** (Wilson 95% interval 94.1% to 99.5%; the bar is 95%). This is the first
score, with every difference counted against us. A second blind reader then read the differences and
agreed with the first reader on all of them, so the score after that step is the same: **118 of 120**.

The check was run again because 22 permits were changed after [the check before it](../numbers-sewage-2026-12-23/README.md).
It reads the file that is live. The rules were written down before the draw: [`protocol.md`](protocol.md).

| What was read                                     | Result                               | Rows                           |
| ------------------------------------------------- | ------------------------------------ | ------------------------------ |
| 120 values shown on pages, seed 20261227          | 118 right                            | [`sample.json`](sample.json)   |
| All 22 permits changed after the check before     | 22 right                             | [`permits.json`](permits.json) |
| 60 of the 6,075 permits we match to no government | 2 belong to one, so we miss about 3% | [`permits.json`](permits.json) |
| 20 matched permits, to hide which group was which | 20 right                             | [`permits.json`](permits.json) |

The interval on the missed permits is wide: 0.9% to 11.4%.

## The four errors

- **Holmes County, Ohio** (plants over a limit: shown 2, read 6) and **Logan County, Ohio** (shown 1, read
  2). The holder is "Holmes County Sewer District". We left such districts out as separate bodies. In Ohio
  the county's commissioners set them up and may own and run their plants (Ohio Revised Code 6117.01), so
  they are the county's.
- **Lincoln, Kansas:** Census calls the city Lincoln Center.
- **Stroud, Oklahoma:** the city's utilities authority holds the permit, written "STROUD UA".

All four show too little, never another government's plant. They are not fixed here: the fix is for each
kind, not these rows, and needs a new build with every changed permit read.

## How

- **Readers:** three, on a different model from the card's author, each with only the questions, the
  matching rules and the official EPA and Census files. Their commands were checked afterwards: none
  opened our data, the site or the network.
- **Same plants, not only the same count:** on all 118 right values the reader named the same permits as we do.
- **Test of the comparison:** every right answer was changed first, and all 120 changed answers failed.
- **Single permits:** the reader got one mixed list of 102 and was not told that it held three groups.

## Two slips, both before anyone read

- The first draw gave 116 values, because four governments were drawn twice. The city group was extended
  on the same seed.
- That second draw was run without the list of official files, so the readers' instructions carried EPA
  links naming some matched permits. They were removed. `numbers-check.mjs draw --local` now refuses to
  run without `--files`.

## What it does not show

- The readers were told our rules on what counts as a separate body. They checked that we apply them, not
  that everyone would draw the line there.
- The unmatched permits come from the lists on county pages. Permits we could place in no county are not
  in them.
- Whether plants reported correctly to EPA.
