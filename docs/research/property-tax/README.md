# Property tax by government, from five states' own files

**What this is:** the property tax a county, city, town or township levies, and its tax rate, for up to
five years in Texas and New York, ten in Iowa, fourteen in Connecticut and two in Minnesota. It is the "Property tax" card. Code: `core/src/property-tax.ts`, `core/src/state-file-match.ts`,
`scripts/load-state-files.mjs`; data: `workers/api/src/data/property-tax.json`. The first test of these
files is in [`../new-data-by-place`](../new-data-by-place/README.md).

## Sources

Fetched 2026-12-24. No key, and each site's robots.txt allows it. The address, time and sha256 of each of
the 18 files are in the data file, under `files`.

| State       | Publisher                       | Files          | Years                      | What it gives    |
| ----------- | ------------------------------- | -------------- | -------------------------- | ---------------- |
| New York    | State Comptroller               | one a year     | 2022 to 2026               | dollars and rate |
| Texas       | Comptroller of Public Accounts  | two a year     | 2021 to 2025               | dollars and rate |
| Iowa        | Department of Management        | one, all years | budget years 2017-2026     | rate             |
| Connecticut | Office of Policy and Management | one, all years | budget years 2014-2027     | rate             |
| Minnesota   | Department of Revenue           | one            | 2025 final, 2026 certified | dollars          |

Iowa's address ends in `.csv` but answers with a zip that holds the CSV. The zip carries the time it was
made, so its sha256 changes with each download even when no number did.

Wisconsin (noncommercial use only) and New Jersey (terms not read) are left out.

### What each publisher says about reuse

Opened 2026-12-24. The words are in the code (`TAX_STATES`, `terms`) and in the first line of every-column files. The
script does nothing for a state without them, so "nothing stated" always means that somebody looked. This is a reading, not
legal advice.

| State       | Page opened                                                       | What it says                                                                                                                                                                                   |
| ----------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New York    | <https://www.osc.ny.gov/online-services/privacy-and-links-policy> | No limit on reuse. "If another website provides a link from that website to our site, it must link to our home page." So the card links there and names the table in words                     |
| Texas       | <https://comptroller.texas.gov/about/policies/privacy.php>        | "Information on CPA's sites is public domain and may be copied and used as permitted by law, with the exception of pictures, official symbols, and registered service marked names and logos." |
| Iowa        | <https://idh-be.iowa.gov/api/v1/datasets/1094>                    | CC BY 4.0, in the dataset's own record. The card names the licence                                                                                                                             |
| Connecticut | <https://data.ct.gov/api/views/emyx-j53e.json>                    | Public Domain, in the dataset's own record                                                                                                                                                     |
| Minnesota   | <https://www.revenue.state.mn.us/use-information>                 | No limit on reuse. Property tax data is listed as public                                                                                                                                       |

## Result

**6,736 governments have a card.**

| State       | Counties        | Cities and villages | Towns and townships |
| ----------- | --------------- | ------------------- | ------------------- |
| New York    | 57 of 57        | 591 of 595          | 929 of 929          |
| Texas       | 254 of 254      | 1,089 of 1,223      | none exist          |
| Iowa        | not in the file | 940 of 940          | none exist          |
| Connecticut | none exist      | 20 of 30            | 149 of 149          |
| Minnesota   | 87 of 87        | 853 of 854          | 1,767 of 1,777      |

A blind check is in `docs/audits/numbers-property-tax-2026-12-24/`.

## Which government a row means

The files name places in their own words. A row is matched on name, kind of place and county, and refused
when more than one fits. Rules and the wrong joins that taught them: `core/src/state-file-match.ts`.

### Left out, and why

- **New York (7 names):** the towns of East Rochester, Mount Kisco and Scarsdale are one with their village, which
  is the government Census lists. Tuxedo and South Nyack changed or ended. Ateres is newer than our list. "Village
  of The Branch" is the village our list calls BRANCH.
- **New York (2 villages):** Hunter and Savona are on the Comptroller's list of late reports in every year we hold.
- **Texas (5 names):** Clarksville (Gregg County) is Clarksville City, not the Clarksville we hold in Red River
  County. The Woodlands Township, Poetry, Taft (deannexed) and Starbase have no match in the Census list.
- **Texas (reported as not in):** Stafford, Post Oak Bend, Pattison and Scurry have only starred rows with no tax in them,
  in each year the file lists them.
- **Iowa (2 names):** Hepburn and Delphos.
- **Minnesota (22 names):** areas without a government ("unorg"), spellings such as Jordon, Agdar and Corrina, new
  cities (Empire, Baldwin), and Saint Anthony (Hennepin County), which our list has as "St Anthony Village".
- **Connecticut (111 names):** fire, tax and service districts, and nine boroughs and the City of Groton, which the
  file lists as districts of their town. Groton Long Point is written six ways and is left out.

A place without a card says "Not matched. … That does not mean it has no property tax."

## Every column

The card shows the total and the rate. The files hold more, and it is kept for later questions. For each
state file there is a second file with **every row and every column**, and the government we matched beside
each row (`core/src/state-file-rows.ts`). It is in R2 only, under the source `state_property_tax_rows`, and
its note names the raw file it was built from. We compared it with the raw files cell by cell using another
program: about 1.9 million cells, no difference. Dates in the 2021 to
2023 Texas files are Excel day numbers, as stored. A late filer keeps its government.

| State       | More than the card shows                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------- |
| New York    | taxable full value; town tax split into town, fire protection and other districts; the county's part; late filers |
| Texas       | market and taxable value; operations and debt parts of the rate; road and bridge funds; a city's parts by county  |
| Iowa        | every levy by purpose: general, debt service, benefits, emergency, capital, farm land                             |
| Connecticut | motor vehicle rate; the rate of each district                                                                     |
| Minnesota   | levies of 329 school districts and 266 special districts                                                          |

## Numbers

- **Total** is this government's own tax. A bill also has schools, counties, cities or districts.
- **New York towns** include their fire protection and other town districts, not separate fire districts.
- **Texas** figures are marked "Working" by the Comptroller and may change. The Comptroller works out the
  total from the rate and the taxable value. For a county, one fund can have a taxable value of its own. A starred row with nothing in it was not reported and is left out.
- **Texas counties whose rate is counted twice.** In 7 county years one part of the rate is in the total twice:
  Fort Bend County (2024 and 2025), Van Zandt County (2025), Jeff Davis County (2025), Mason County (2024), Martin
  County (2023) and Briscoe County (2022). Fort Bend's
  total for 2025 would read $1.17 billion, about twice its real tax. We leave such a year out and never correct it. Rule: the total is
  over 1.35 times the highest rate allowed without a vote (the voter-approval rate), and the farm-to-market fund
  (alone, or with road and bridge) equals the general fund, or the general fund's two parts are equal. A few more
  counties are over that line with no part repeated (Baylor, Callahan and Robertson, 2025). They are shown, with the note below.
- **New York City** alone has its school tax in the total. Its card says so.
- **New York** has a levy without a rate for West Hampton Dunes (2022), Hancock (2023) and Islandia (2023, 2024).
- **Iowa** leaves the total blank for about half its cities before budget year 2022. Those years are left out, never
  added up from the parts and never shown as 0.
- **Connecticut:** a town's rate also pays for its schools, and there is no county tax. A rate below 1 was written as a share (Stamford's 0.026 for 2021) and is left out.
- **A year very different from the one before** (more than twice the dollars or 1.4 times the rate, or as
  much less) is shown as the file gives it, with a note. It can be a real change or a slip in the file. 96 newest
  years have it.

## What the page cannot say

- **That one place taxes more than another.** Each state counts value its own way, and a government may do
  more or less than its neighbor. A place is shown against its own past only.
- **What a homeowner pays.** This is one government's part, before exemptions.

- **Why the newest year is missing.** 15 places have an older year as their newest. The file has no line, a blank, or a
  rate counted twice. The card says only that there is no figure we can use.

## Refresh

Once a year. Add the new address to `FILES` in the script, then:

```bash
node projects/gap-map/scripts/load-state-files.mjs download --kind tax --raw DIR/raw
node projects/gap-map/scripts/load-state-files.mjs build --kind tax --raw DIR/raw --rows DIR/rows \
  --governments General_Purpose.csv --places national_place_by_county2020.txt --joins joins.csv
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-state-files.mjs store --kind tax \
  --raw DIR/raw --rows DIR/rows
```

`store` puts the raw files in R2 first, then the files built from them. Read `joins.csv` for new places left out.
