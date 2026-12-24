# New kinds of data by place: which could we add? (2026-12-23)

Research only. Nothing was loaded and nothing is public. We downloaded real files, one request at a
time per host, obeyed robots.txt, stopped at refusals, and used no accounts or keys. Raw files are not
in this repo. This follows the method of
[`federal-data-feasibility`](../federal-data-feasibility/README.md).

## The answer

1. **Property tax rates and levies.** We have none today. Files from New York, Texas, Iowa,
   Connecticut, Minnesota and New Jersey reach 7,243 governments, 5,994 of them under 10,000 people.
   Wisconsin would make it 9,087 (7,742), but its site allows only noncommercial use without
   permission. See [the wider set](#property-tax-the-wider-set).
2. **Local pension funding.** We have none today. Files from Pennsylvania, California and Connecticut
   reach 2,134 governments, 1,421 of them under 10,000 people.

**Runner-up: yearly state finance files.** Wisconsin, New York, California and Connecticut reach 4,060
governments, 3,139 of them under 10,000. It refreshes a kind we already show (Census finance, 2022)
instead of adding a new one, and nearly half of its reach is Wisconsin, with the same limit on use.

## What we tested

"Joined" is the share of the file's city, town and county rows matched to exactly one of our
governments. "Small" is under 10,000 people.

| Kind and file                            | Joined | Governments (small) | Years                      |
| ---------------------------------------- | -----: | ------------------: | -------------------------- |
| Tax: New York Tax Department (not used)  |  99.5% |           968 (784) | rolls 2003-2024            |
| Tax: New York Comptroller                |  99.6% |       1,577 (1,279) | 2013-2026                  |
| Tax: Minnesota levies                    |  94.6% |       2,696 (2,529) | 2025 and 2026              |
| Tax: New Jersey abstract of ratables     |  98.2% |           554 (311) | 2018-2026                  |
| Tax: Wisconsin town, village, city taxes |  99.7% |       1,844 (1,748) | 2023-2025                  |
| Tax: Texas cities                        |  96.8% |         1,057 (817) | 2021-2025                  |
| Tax: Texas counties                      |   100% |            254 (92) | 2021-2025                  |
| Tax: Iowa city levy rates                |  99.7% |           936 (894) | FY2017-2026                |
| Tax: Connecticut mill rates              |   100% |            169 (72) | FY2014-2027                |
| Pensions: Pennsylvania status report     |  99.5% |       1,543 (1,288) | 2019, 2021, 2023           |
| Pensions: Pennsylvania distress scores   |  98.9% |         1,138 (907) | 2022, 2024, 2026           |
| Pensions: California cities              |  98.5% |           475 (103) | FY2021-2025                |
| Pensions: Connecticut                    |   100% |            116 (30) | 2020-2023                  |
| Finance: Wisconsin                       |  99.7% |       1,915 (1,752) | 2024 (2023 also linked)    |
| Finance: New York Comptroller            |  99.6% |       1,501 (1,212) | 2024 (earlier years exist) |
| Finance: California cities               |  98.5% |           475 (103) | FY2024                     |
| Finance: Connecticut indicators          |   100% |            169 (72) | 2014-2023                  |
| State review: New York fiscal stress     |  99.7% |       1,577 (1,279) | 2025                       |
| Debt: Texas, by bond issue               |  98.8% |           968 (611) | FY2016-2025                |
| Libraries run by a city or town (IMLS)   |  79.9% |       3,871 (2,678) | FY2024                     |
| Libraries run by a county (IMLS)         |  97.2% |           865 (187) | FY2024                     |
| Turnout and registration (EAC survey)    |  96.2% |       6,213 (3,590) | 2024                       |
| Special districts, to their county       |  96.9% |         2,951 (688) | 2022                       |
| Special districts, by mailing city       |  62.5% |       8,767 (6,413) | 2022                       |
| Electricity from a city utility (EIA)    |  84.2% |            388 (95) | 2025                       |
| Home disaster loans (SBA), to the county |  79.0% |            382 (28) | FY2022, the newest linked  |

Most are yearly. Pennsylvania pensions and the EAC survey come every two years, and the Census list of
special districts every five. The years column is what the files or their pages list; we joined the
newest year, except California's finance and pension files (FY2024). The addresses are in [`probes/sources.tsv`](probes/sources.tsv).

## Property tax, the wider set

Added the same day, after the first version. **New York no longer depends on the site that refused us.**
The State Comptroller publishes its own yearly tax tables, on a site that served us normally, and they
are better: they include villages, name each place as county, city, town or village, and run to 2026.
(The Tax Department's own site refused us with a 403 on its statistics page, so we stopped there.)

| State      | What the file gives                                             | What to know before showing it                                                                                                                                              |
| ---------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New York   | Levy, taxable full value, rate per $1,000 of full value         | The town total includes fire protection and other dependent districts, but fire districts sit in a separate column. Late filers are listed as such in the file. Not a zero. |
| Minnesota  | Final 2025 and certified 2026 levy, in dollars                  | No tax rate. Only the newest file is linked. Of 153 rows that do not join, 126 are "unorganized" areas, which have no government.                                           |
| New Jersey | General tax rate and every levy: county, school and municipal   | The general rate is the whole bill, not the town's share. One file per county; Essex and Monmouth had only 2025 on the page.                                                |
| Wisconsin  | Total, school, county and local tax, and the rate on full value | The rate is the whole bill; "local tax" is the town's share. A place in two counties has a row in each: 58 places, which must be added up.                                  |

**Value checks.** The Comptroller's 2024 levy is within 25% of the property tax it books for 2024 in 883 of
938 New York cities and towns (94%). Wisconsin's population agrees with ours within 25% in 1,829 of 1,844.
Between New York's 2024 and 2026 tables, 26 of 1,558 levies fell by more than a third or rose by more than half. We opened the two
widest. Sardinia had no town levy in either year, only a small district levy in 2024 and a new $250,000
fire protection levy in 2026. Otsego's town levy went from $379,560 to $1,278,832; the file does not say why.

**Not used.** Washington's tables are by county and fund. Vermont's link gave a web page, not the
spreadsheet. The Massachusetts report page is a form, and we did not submit it. The Ohio address
we tried was gone.

## Who it serves, and what it could wrongly suggest

| Kind              | Question it answers                                       | For                          | Could wrongly suggest                                                                                                                                         |
| ----------------- | --------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Property tax      | What is this place's rate, and did it change?             | Residents, reporters         | That rates compare across states. Each state measures value its own way. Also that one rate is the whole bill, when schools, county and districts add theirs. |
| Pensions          | How much of its pension promise has this place set aside? | Reporters, funders, councils | That a low share means trouble now, or that a place with no row has no pension. It may be in a state plan.                                                    |
| State finance     | What came in and went out last year?                      | Funders, reporters           | That state categories match Census categories.                                                                                                                |
| Fiscal stress     | How did the state score this place?                       | Reporters                    | A grade from us. 224 places are "Not Filed", which is not a score.                                                                                            |
| Debt              | What does it owe, and for what?                           | Reporters, residents         | That no row means no debt.                                                                                                                                    |
| Libraries         | What does the local library spend and offer?              | Residents, funders           | That the city in the address owns or funds it.                                                                                                                |
| Turnout           | How many voted, of how many registered?                   | Residents, reporters         | That turnout differs, when the rolls are kept differently. Mostly one row per county.                                                                         |
| Special districts | Who else governs or taxes here?                           | Residents                    | That a district serves the town it gets mail in. The file gives a county, not a service area.                                                                 |
| City electricity  | What do customers of the city utility pay on average?     | Residents                    | That an average price is a posted rate.                                                                                                                       |
| Disaster loans    | How much was lent after a disaster?                       | Reporters                    | That the government received the money. The loans go to residents.                                                                                            |

## How far to trust the joins

- **Population check.** Where a file carries its own population, we compared it with ours. Within 25%:
  Wisconsin 99.4% (of 1,915), California 98.7% (of 475), Connecticut 100% (of 169), Texas debt 93.2%
  (of 968). The seven widest Texas gaps look like fast-growing places, not wrong matches.
- **Two New York offices, one figure.** The Tax Department's levy (2023 roll) is within 25% of the
  property tax the Comptroller shows for 2024 in 863 of 935 places (92%). The other 72 are explained
  [below](#why-72-new-york-places-differ).
- **Blind check: every join in the samples was right.** AI readers saw only the file's own words and six
  similar governments, never our join. Two readers read each sheet separately, and never disagreed.

  | Files                                       | Rows read | Right by both readers | 95% interval |
  | ------------------------------------------- | --------: | --------------------: | -----------: |
  | Property tax: TX, IA, CT, NY Tax Department |        60 |                    60 |    94 - 100% |
  | Property tax: NY Comptroller, MN, NJ, WI    |        60 |                    60 |    94 - 100% |
  | Pensions: PA, CA, CT                        |        60 |                    60 |    94 - 100% |

  Each sheet also had 6 trap rows with the right answer left out, and both readers caught all 6.

  These are the second round. In the first (seed 20261224, another 60 per row, also all right), trap rows
  showed five choices and the rest six, which gave the traps away, so we redrew with a new seed (20261226).
  What the check cannot show: most rows are easy, since the name matches word for word. It also did not find the three
  wrong joins listed under [Traps](#traps-found). Those came from looking for two places
  joined to one government. A loader needs both checks.

- **Known misses.** Names such as "Redwood City" (we hold "City of Redwood City"), merged town-villages
  in New York, and 628 libraries whose address fits both a town and a village.

## Traps found

- **California's city file has two populations swapped.** In FY2023 and FY2024, Mountain View carries
  Mt. Shasta's population and the reverse, so the state's own FY2024 per-person figures read $149,670
  and $185. Total revenues look right. Compute per-person figures ourselves.
- **Some Pennsylvania plans are tiny.** 216 plans have one member in total, active and retired. Show the
  government's total, with its plans listed as the state publishes them.
- **New York's 2023 roll has one-year jumps.** 18 of 965 places have a levy more than 25% away from both
  the year before and the year after, while those two agree. No other year has more than seven.
- **Texas's 2025 city rates are marked "Working"**, so they may still change.
- **Connecticut lists service districts beside towns.** A district's rate is added to the town's; it is
  not another town.
- **New York villages** are not matched as places of their own in the Tax Department's file. The
  Comptroller's table has them.
- **A name that is unique in our list can still be another place.** Our first matcher checked the county
  only when a name was ambiguous. That made three wrong joins: Clarksville in Gregg County, Texas (it is
  Clarksville City), and St. Anthony in Hennepin County and McKinley in Kittson County, Minnesota. Fixed:
  a township must match its county, and a city that crosses a county line is listed for a person to read.
  A loader must keep that rule. We read the names of all 205 such joins and saw no other wrong one, but did not check them on a map.

## Why 72 New York places differ

Each place is sorted by the first rule that fits, so this is a best explanation, not a proof.

| Places | Reason                                                                                                                  |
| -----: | ----------------------------------------------------------------------------------------------------------------------- |
|     30 | The levy includes special assessments, such as water and sewer charges, that the Comptroller files in another category. |
|     21 | The 2023 levy is a one-year jump. In 18, the levies of the other years fit the Comptroller.                             |
|      9 | The levy leaves out fire or other district taxes that the Comptroller counts.                                           |
|     12 | Not explained. Examples: Thompson, Smithtown, Clifton Park.                                                             |

**Rochester shows how a jump happens:** its 2023 levy, $187,662,400, is exactly its usual $68,562,400 plus
the $119,100,000 school levy. Buffalo, Syracuse and Yonkers also jump in 2023 and also have city school
levies, so the same may be true there.

**What it means for a loader:** use the 2024 roll (its own jumps cannot be seen until the next roll), hold back
any levy that jumps for one year, and say that the levy can include service charges. None of the 72 comes from a wrong join that we could see.

## Rules if we build it

- Never compare tax rates across states. Show a place against its own past.
- Show a pension's funded share with its plan and date. No grade, no ranking.
- A missing row says "not in the state's file", never "none".

## Licence and terms

We read what each state posts, as far as its site let us. This is a reading, not legal advice.
Corrected 2026-12-24 for Texas, Iowa, New York and Minnesota, after opening each page again.

| Source                      | What it says                                                                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Connecticut (tax, pensions) | Marked public domain. Portal terms: provided "as is", with no warranty.                                                           |
| California (pensions)       | Marked public domain on the portal. The Controller's own use-policy page refused us (403).                                        |
| Texas (tax rates)           | "Information on CPA's sites is public domain and may be copied and used as permitted by law", except pictures, symbols and logos. |
| Iowa (tax rates)            | CC BY 4.0, in the dataset's own record.                                                                                           |
| Pennsylvania (pensions)     | No licence found. The Auditor General says it gives "immediate access to public information", and that errors are possible.       |
| New York Comptroller (tax)  | No limit on reuse found. Its policies page asks other sites to link to its home page only.                                        |
| New York Tax Department     | No licence in the dataset's record. **The terms file refused us (403), so the terms are unread.** Not needed now.                 |
| Minnesota (tax)             | No limit on reuse found. Its "use of information" page lists property tax data as public.                                         |
| New Jersey (tax)            | The page carries a copyright line. **The state's legal page did not serve us, so the terms are unread.**                          |
| Wisconsin (tax and finance) | **"For the noncommercial use of the general public."** Beyond fair use it asks for permission. Needs a decision first.            |

Federal files (IMLS, EAC, Census, EIA, SBA) are works of the U.S. government. Texas debt is marked public
domain. New York's fiscal stress list carries a copyright notice.

## Not tested, and why

- **Refused (403), so we stopped at the host:** the Texas pension board, the UNC water-rate pages, and
  `data.ny.gov` when we asked for its terms file. The Comptroller's table replaces that file.
- **Also stopped:** `tax.ny.gov` (403) and New Jersey's legal page.
- **Already blocked for us:** FEMA and FCC. So municipal broadband has no source yet.
- **No answer:** the Ohio Auditor's site.
- **No file reached:** state audit findings, and finance data from Illinois, Florida and North Carolina.
  We did not try every route.
- **Too narrow:** Public Plans Data covers 253 large plans, mostly run by states.

## Re-run

[`probes/join.py`](probes/join.py) (Python 3, `duckdb`, `openpyxl`) prints the join numbers above from a work
folder. Download the files in [`probes/sources.tsv`](probes/sources.tsv) to the paths it gives, one at a
time per host, and pass our public governments file:

```bash
python3 -I join.py <work folder> <governments.parquet>
```

The files change over time, so counts will drift.

- [`probes/ny_levies.py`](probes/ny_levies.py) takes the same two arguments and sorts the 72 New York places.
- [`probes/join_tax_wider.py`](probes/join_tax_wider.py) takes the same two arguments and adds New York's
  Comptroller, Minnesota, New Jersey and Wisconsin.
- [`probes/blind_samples.py`](probes/blind_samples.py) also takes an output folder. It draws 60 joins per
  kind plus 6 trap rows where the right answer is "none of these". Add `wider` for the four files above.
  The sheet hides our join; the key is a separate file.
