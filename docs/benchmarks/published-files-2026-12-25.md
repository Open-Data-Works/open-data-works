# Jobs, permits and water files: blind check of the 2026-12-25 build

`odw-jobs.csv`, `odw-permits.csv` and `odw-water.csv` had never been checked as files. Per file: a
seeded sample of 200 rows, every published column, two independent readers, the bar at 95%. Row keys,
counts and intervals per column: `published-file-{jobs,permits,water}-2026-12-25.json`.

## Result

| File    | Field                                    | First check, the file as published | Second check, rule written down, fresh rows |
| ------- | ---------------------------------------- | ---------------------------------- | ------------------------------------------- |
| Jobs    | Every column, the government included    | 200 of 200 (98.1 to 100%)          | not needed                                  |
| Permits | Names, dates, amounts, all other columns | 200 of 200 (98.1 to 100%)          | 200 of 200                                  |
| Permits | Right government                         | **186 of 200, 93.0%: fails**       | 199 of 200, 99.5% (97.2 to 99.9%)           |
| Water   | All columns except the two below         | 200 of 200 (98.1 to 100%)          | not drawn again                             |
| Water   | Source of the water                      | **152 of 200, 76.0%: fails**       | not drawn again, see below                  |
| Water   | Right government, empty cells included   | **182 of 200, 91.0%: fails**       | not scored this way again, see below        |
| Water   | Right government, where we name one      | 63 of 64, 98.4% (91.7 to 99.7%)    | 198 of 200, 99.0% (96.4 to 99.7%)           |

Intervals are Wilson, 95%.

## Why the three failed, and what changed

**Permits, right government.** We link an area outside any city or town to its county. The dictionary
did not say so, and the readers were told to leave such areas empty. That is 12 of the 14 rows. If
they count as right the result is 198 of 200 (99.0%). This second reading was settled after the
answers were seen, so 93.0% is the result. The other 2 rows are empty although a government exists:

- `2025/county/13/215`, Muscogee County, Georgia: county and city are one government, Columbus, which
  the Census list calls a city.
- `2026-10/place/27/161500`, Credit River, Minnesota: the permits file and the list of governments
  give the city two different place codes.

The dictionary and the Data page now state the rule and these gaps. The second check then drew 200 new
rows under the written rule. Its one miss is Honolulu, again a city and county in one.

**Water, source of the water.** We publish EPA's `GW_SW_CODE` (ground or surface water), and all 200
values equal it. The dictionary in the published zip listed the codes of another EPA field, which also
tells bought water. Read that way, 10,418 of the 49,342 systems differ. Pull request 302 had corrected
the dictionary before this check ended; the values did not change.

**Water, right government.** 17 systems are empty although a government owns them, and one is linked to
the wrong one: Detour, Michigan (`MI0001795`), to the township instead of the village. We link only a
system whose name is the government's, so an empty cell never meant "no government", but the dictionary
did not say that. It does now, with the rate: of 100 unlinked systems with a local or public-private
owner, 33 belong to a government (24.6 to 42.7%). So the second check asked two questions, fixed in
writing before the draw: is a link we show right (bar 95%), and how many do we miss (no bar). Judging
only the links is easier than the first question; by the first question the column still fails.
One link in the 80 extra ones of the first check is also wrong: `PA3480066`, Bath, Pennsylvania, whose
water belongs to a separate authority.

## Method

- Rows ordered by `sha256("<seed>|<file>|<row key>")`, first 200. Seed 20261225; the second check has
  seed 20261225-2 and leaves out the rows of the first. For water it drew 200 linked and 100 unlinked
  rows, mixed; the readers were not told.
- The originals were downloaded again and nine of ten are byte-identical to our stored copies (sha256
  in `source_snapshots`). Census has since changed one footnote in `pl2610c.txt`, so that one was read
  from our store.
- Readers got the row keys, the column definitions and the originals, never our values or code. The two
  readers of a file are different AI models and wrote their own parsers. They did not see each other's
  answers.
- First water check: a third AI reader, with web search, settled the disputed owners. Two of its
  answers are unsure (`ME0090700`, `PA6610040`). Second water check: the two rows the readers disagree
  on count as wrong, without a third reading.
- The session that ran the check looked at the disputed rows in the originals, and wrote the rubrics.

## What this does not show

- Whether Census or EPA are right, or whether their definitions fit a use.
- `lead_copper_violations_5y` counts EPA rule 350 only, as the dictionary says. Its successor, rule 351,
  has 51 more violations at 33 of the 200 systems, against 87 counted.
- Census calls its pay figures a 31-day March equivalent; our dictionary says "pay for March".
- EPA names no owning body. The readers judged from name, owner type, address and email domain.

## Run card

700 rows drawn (200 + 200 + 300 in the first check, extra water rows included), 500 in the second;
11 reader runs, about 1.66 million reader tokens. No paid model calls, no database writes. One slip: the
third reader asked one town website for a page in the same step as its robots.txt, which closes the site
to AI readers. It asked nothing more there and did not use the page.

Mechanize next: match a water system to a government by the email domain and address EPA publishes for
it, compared with the website and address we hold. It would settle most of the empty rows above.
