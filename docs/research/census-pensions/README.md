# How local pension money is invested, from a federal survey

**What this is:** the "Pension investments" card: what a government's own pension plans hold, how much of it is in cash, what it earned in
the year, what investing it cost and the return the plan counts on. Code: `core/src/census-pensions.ts`,
`scripts/load-census-pensions.mjs`; data: `workers/api/src/data/census-pensions.json`. What a plan has _promised_ is another card:
[`../pensions`](../pensions/README.md).

## Source

The Annual Survey of Public Pensions of the U.S. Census Bureau, one row for each plan and item, 1993 to 2025. Fetched 2026-12-24, no key,
robots.txt allows it. The Bureau asks to be cited as the source of the data only
(<https://www.census.gov/about/policies/citation.html>). The address, time and sha256 of each file are in the data file.

**In years that end in 2 or 7 it asks every plan; in other years a sample.** A year covers budget years that ended between July of the year
before and June.

## Result

**2,793 governments have a card,** with 4,775 plans. 2,765 have a total for their own plans; 28 have only the plan of a separate body, such as
a hospital. A blind check is in `docs/audits/numbers-census-pensions-2026-12-24/`.

| At least one of its own plans reports | Governments |
| ------------------------------------- | ----------: |
| total                                 |       2,765 |
| cash and short-term                   |       2,494 |
| investment costs                      |       1,390 |
| the return the plan counts on         |       1,207 |
| the year's return                     |         918 |

## Reported values only

- **Census fills gaps with estimates** and flags them. We never show those as the plan's own: the card says "Not reported" and how many are
  missing. The flags are kept in the every-column files.
- **A sum can hide an estimate.** A total added up by Census counts only when both of its parts are reported and make it up.
- **The year shown** is the newest one, from the last full count on, in which the largest share of the government's plans gave a total. If no year
  since 2022 has one, an older year is shown, and the card says so.
- **A total its own row contradicts is left out,** and the card says so: $0, or under half or over twice of the plan's net position in the same
  year. Easton, Pennsylvania has $0 for 2025 beside $39,173,845. Nothing says which of the two is the slip. A $0 of a plan that gives an amount in
  another year is left out too.
- **$0 may mean no amount was given.** 107 cards show $0, because the survey has nothing else for them. A few totals look as if they were given in
  thousands, and a few rates are odd (0.07, or 675). They stay as the survey has them, with a note. A discount rate of 0 is taken as not answered.
- **The same total twice in one year** is counted once, because it may be one fund (Lake Mary, Florida: police and fire). The card says so.
- **One plan under two numbers** is read as one (Cartersville, Georgia; La Grange Park, Illinois; and two more).

## Whose plan it is

A plan's number is Census's own. Its lists of plans for 2012 to 2019 give each plan's government, and no plan changes government
between them. **26 plans added since are in no list;** they are matched by name, where only one government of the state and kind fits.

- **Read by hand,** because the name does not say it: Upper Perk Police (Pennsylvania) is a joint force, and Newtown, Connecticut's "Selectmen &
  Board of Ed" plan is the town's own.
- **A person in a plan's name is cut** ("... C/O" and a name, one plan). The survey's own file has it, and so do our files in R2, a private store that keeps
  them as published. **Before any every-column file is published, that part of the plan's name must be cut** (`withoutPerson`).
- **Separate bodies** (hospital, utility, transit, library, school board, authority) stand under their own name, never in the government's total.
- **Left out, 65 plans:** joint plans of several governments, such as a regional police force; plans in no list whose name fits no one
  government; plans of a government not in our list (Cahokia and Centreville, Illinois, now merged; Allingtown, Connecticut); and those
  where the id and the name disagree:

| Plan (as the survey writes it)          | Census's list files it under    |
| --------------------------------------- | ------------------------------- |
| St Clair Employees                      | St. Clair Shores, Michigan      |
| Marion County Sheriffs Department       | Indianapolis, Indiana           |
| Marion Co Police                        | City of Marion, Indiana         |
| Williamson County Firefighters          | Village of Williamson, Illinois |
| Trout Lake Fire Relief                  | Coleraine, Minnesota            |
| Greenway Fire Relief                    | Calumet, Minnesota              |
| Washington Suburban Sanitary Commission | Montgomery County, Maryland     |
| Grosse Pointe Shores Employees          | Grosse Pointe Shores, Michigan  |
| Old Forge Borough Police                | Moscow, Pennsylvania            |
| Newton Township, two plans              | Newtown Township, Pennsylvania  |
| West Pottsgrove Township Police         | West Norriton, Pennsylvania     |
| Pharr Firemen                           | Alamo, Texas                    |
| Clifton Fire Relief                     | Duluth Township, Minnesota      |
| Lake Kabetogama Fire Relief             | Kabetogama Township, Minnesota  |
| Gallatin Department of Electricity      | Knoxville, Tennessee            |
| Westport Non-Union                      | Fairfield, Connecticut          |

`build --left-out FILE` writes the whole list. Some of these are probably right (Grosse Pointe Shores); leaving one out costs less than a
wrong one.

## The files change over time

| Years     | What to know                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1993-2011 | 35 characters a row; plans carry a 14-digit government id; amounts in thousands. 2003 to 2005 are without estimates                                                |
| 2012-2016 | 39 characters; a new plan number; whole dollars; one flag. **The last years with kinds of investment** (stocks, bonds and so on)                                   |
| 2017-2025 | separated by bars; new codes; two flags. Only cash and long-term. 2017 and 2018 came out in an older form first; we use the later one                              |
| 2020      | **the text file is a copy of 2019's, byte for byte.** The Excel file is the real one: of the amounts both years have, 14% are the same. We use the Excel file only |

### Kinds of investment are not on the card

**The flag of 2012 to 2016 means the opposite of what its layout says.** It calls R "reported" and I "imputed". But of the 2013 totals flagged R that
can be compared with 2012, 498 of 502 are exactly 1.0264 times as large; for 2014, 595 of 608 are 1.0472 times; for 2016, 405 of 407 are 0.9744 times.
That is how estimates are made. The largest plans are all flagged I. A first version of the card took R as reported, and an independent review found
it. The rows are kept, with this warning in the first line of each file. Anyone who uses them should read I as reported.

### From 2017 on the flags mean what they say

The same test on every year the card uses: of the totals also in the year before, how many changed by the single most common factor (to four
decimals, "no change" included)? A plan's own totals almost never share one; estimates do. Totals that Census summed up look like reported ones too:
at most 3 share a factor in any year.

| Year | Reported totals | Totals Census estimated |
| ---- | --------------- | ----------------------- |
| 2017 | 4 of 989        | 375 of 378              |
| 2018 | 9 of 760        | 609 of 615              |
| 2019 | 4 of 478        | 141 of 408              |
| 2020 | 4 of 640        | 113 of 674              |
| 2021 | 5 of 707        | 103 of 547              |
| 2022 | 7 of 567        | 76 of 279               |
| 2023 | 4 of 735        | 80 of 363               |
| 2024 | 8 of 536        | 59 of 316               |
| 2025 | 8 of 618        | 21 of 385               |

Cash (2017 to 2025) and investment costs (2020 to 2025) show the same split in every year. Estimates also repeat: 294 plans have the total $429,952 in 2017, and 140 have
$747,038 in 2022, while no reported total stands more than twice in a year.

**The two rates are never estimated.** Where a plan gives no return or no discount rate the line is empty, or a 0 without flags. From 2022 on the
survey gives every return in whole percents, and the card says so: 154 plans have 13% in 2022, 125 of them in Pennsylvania.

## Every column

Each of the 78 files is kept as published. For each data file and plan list there is a second file with every row and column, and beside each row
the year, the plan's id and the government's id, so all years join. For 1993 to 2011 the plan's id comes through the 14-digit id, where a later
list still has it. A plan left out has no government's id there, and the reason beside it. They are in R2 only, under `census_aspp_rows`.

## What the page cannot say

- **That a plan is run well or badly.** One year's return says little, and plans differ in age and size. A place is shown against its own past only.
- **Everything workers have.** Many are in a plan the state runs. "Not matched" never means no pension.
- **All costs.** Fees taken inside a fund may not be in the figure.

## Refresh

Once a year. Read the new layout first, add the year to `UNIT_YEARS`, then `download`, `build`, a blind check, and after the deploy `store`. Read
the list of plans left out, and the by-name matches the build prints.
