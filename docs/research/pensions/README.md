# Local pensions by government, from three states' own files

**What this is:** what a county, city, town or township has promised in pensions, and what is set aside for them. It is the "Local pensions" card. Code: `core/src/pensions.ts`,
`core/src/state-file-match.ts`, `scripts/load-state-files.mjs`; data: `workers/api/src/data/pensions.json`.
The first test of these files is in [`../new-data-by-place`](../new-data-by-place/README.md).

## Sources

Fetched 2026-12-24 and 25. No key, and each site's robots.txt allows it. The address, time and sha256 of each of the
eight files are in the data file, under `files`.

| State        | Publisher                       | Files          | Years                       | What it gives                         |
| ------------ | ------------------------------- | -------------- | --------------------------- | ------------------------------------- |
| Pennsylvania | Auditor General                 | one a report   | reports of 2019, 2021, 2023 | promised and set aside, for each plan |
| California   | State Controller                | four           | budget years 2017 to 2025   | the difference only, by type of fund  |
| Connecticut  | Office of Policy and Management | one, all years | budget years 2020 to 2023   | promised and set aside, for each plan |

**Pennsylvania and Connecticut list plans.** California does not: it gives what each city or county reported, by type of fund. For many
governments that includes their part of a plan the state runs, such as CalPERS. **Counties: California only.** It has one pair of files for cities and one
for counties, each split at 2021, when the form changed. The files of Pennsylvania and Connecticut do not cover county governments; a county's page there
says so. San Francisco and Philadelphia are in as cities.

### What each publisher says about reuse

Opened 2026-12-24; the words are in the code (`PENSION_STATES`, `terms`) and in the first line of every-column files. This is a
reading, not legal advice.

| State        | Page opened                                                | What it says                                                                                    |
| ------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Pennsylvania | <https://www.paauditor.gov/privacy-policy/>                | Nothing on reuse. The site links no terms page, only this policy, and has a © line              |
| California   | <https://bythenumbers.sco.ca.gov/api/views/83vk-3ee7.json> | Public Domain, in the records of all four datasets (83vk-3ee7, iud7-8e6p, ry2k-kt2i, eby9-kyf9) |
| Connecticut  | <https://data.ct.gov/api/views/73q3-sgr8.json>             | Public Domain, in the dataset's own record                                                      |

## Result

**2,224 governments have a file entry:** 1,580 in Pennsylvania, 527 in California (470 cities and towns, all 57 counties), 117 in Connecticut. No row names a
person. Blind checks are in `docs/audits/numbers-pensions-2026-12-24/` and, for California's counties and older years,
`docs/audits/numbers-pensions-2026-12-25/`.

## Which government a row means

Matched on name, kind of place and, in Pennsylvania, county. Rules: `core/src/state-file-match.ts`.

- **Spellings we corrected (Pennsylvania):** "Latrobe" and "Latrobe City", "Bloomsburg Town Borough", "Harris Township
  Township" and "Lower Macungie" without its kind. Each would have lost its government a report year.
- **A new spelling stops the build.** A left-out name that looks like one of our governments is listed, never dropped in silence.
- **A row that stands twice** (York Township, 2019) is counted once.
- **Left out:** authorities, regional police, councils of governments, conservation districts and libraries. They are
  bodies of their own, even when they carry a government's name. Mountain House, California is newer than our list.

A place without a card says "Not matched. … Its workers may still have a pension, for example in a plan the state runs."

## Every column

For each state file there is a second file with **every row and every column**, and the government we matched beside
each row. It is in R2 only, under the source `state_pensions_rows`, and its note names the raw file it was built from.
We compared it with the raw files cell by cell using another program: 175,663 cells, no difference.

| State        | More than the card shows                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pennsylvania | active and retired members; the gap as a share of pay; the funded ratio; the form type; plans of authorities and regional bodies                                                                 |
| California   | assets and liabilities by fund, trust and custodial funds                                                                                                                                        |
| Connecticut  | who is covered; closed or open; members; discount rate; expected and actual return; date and method of the estimate; covered pay; contribution worked out, contribution paid, and the difference |

None of the three says what the money is invested in. That needs another source.

## Numbers

- **The government's total comes first,** then every plan as the state lists it, whatever its size.
- **A blank amount never makes a smaller total.** A year with a plan or fund left blank is left out, and the card shows the
  last complete year and says so. California cities and counties all have governmental funds, so a blank there counts as missing.
- **California's other blanks** are funds the place does not have, unless the fund's last amount before it in the same file is not zero, or it
  has an amount both before and after the blank in either file. Then the amount is missing: Kings County has no total for 2021 to 2023, Mammoth Lakes none
  for 2020 to 2023, Fowler none before 2021. An amount only in the older file does not count, because the form changed in 2021 and a fund may have closed:
  Hemet had $4.9 million in internal service funds in 2020 and a blank since. The card says that the types of fund differ by year.
- **A $0 can be a blank.** Some plans with members are listed at $0 and $0, such as one of Scranton's with 117. We cannot tell
  which they are, so the figure stays and the card says the total may leave something out.
- **Connecticut plans with nothing set aside** can have that cell blank. We show $0 only because the state's own difference
  equals the whole promise.
- **Amounts that jump** to over twice, or under half, of the year before get a note (94 governments). Washington, Connecticut
  goes from $4.1 million promised to $404,124, with one member fewer: probably a slip in the file.
- **The same amounts two years running** get a note too (71 governments, 14 of them for California's newest year).
- **Parts must add up.** The build stops when promised less set aside is not the difference the state gives.
- **Plans that share a letter** in one Pennsylvania report are numbered by us, to tell them apart.
- **Not the same plans every year.** Some Pennsylvania plans are missing from one report (Colebrookdale has two plans in
  2019 and 2023, one in 2021). The card says how many plans each year has, or that the kinds of plan or fund changed.
- **Equal amounts.** In many small plans promised and set aside are the same to the dollar. That is so when each
  worker has an account. The card says it.
- **$0 promised, with money set aside** (14 Pennsylvania governments, in at least one year): the plan may have no members, or no amount was reported.
- **California's difference** can move a lot in one year. The City of Los Angeles shows $11.3 billion for 2021, $3.6 million for 2022
  and $8.3 billion for 2023. It is shown as the file gives it.
- **"Promised" is an estimate,** made by each plan's actuary with its own assumptions.

## What the page cannot say

- **That one place is better prepared than another.** Plans assume different returns and life spans, and many places use a plan the
  state runs instead. A place is shown against its own past only. No grade.
- **That a pension will not be paid.** A gap is paid down over many years.

## Refresh

Once a year (Pennsylvania reports every two years). Add the new address to `FILES` in the script, then run it as
[property tax](../property-tax/README.md#refresh) does, with `--kind pensions` and folders of its own. Read `joins.csv`, and correct any spelling the build stops on.
