# New kinds of data by place: which could we add? (2026-12-23)

Research only. Nothing was loaded and nothing is public. We downloaded real files, one request at a
time per host, obeyed robots.txt, stopped at refusals, and used no accounts or keys. Raw files are not
in this repo. This follows the method of
[`federal-data-feasibility`](../federal-data-feasibility/README.md).

## The answer

1. **Property tax rates and levies.** We have none today. Files from New York, Texas, Iowa and
   Connecticut reach 3,383 governments, 2,658 of them under 10,000 people.
2. **Local pension funding.** We have none today. Files from Pennsylvania, California and Connecticut
   reach 2,134 governments, 1,421 of them under 10,000 people.

**Runner-up: yearly state finance files.** Wisconsin, New York, California and Connecticut reach 4,060
governments, 3,139 of them under 10,000. That is the widest reach, but it refreshes a kind we already
show (Census finance, 2022) instead of adding a new one.

## What we tested

"Joined" is the share of the file's city, town and county rows matched to exactly one of our
governments. "Small" is under 10,000 people.

| Kind and file                            | Joined | Governments (small) | Years                      |
| ---------------------------------------- | -----: | ------------------: | -------------------------- |
| Tax: New York rates and levies           |  99.5% |           968 (784) | rolls 2003-2024            |
| Tax: Texas cities                        |  96.8% |         1,056 (816) | 2021-2025                  |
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
  property tax the Comptroller shows for 2024 in 863 of 935 places (92%). The other 72 differ, some by
  far. **We do not know why yet, and must before showing levies.**
- **By eye.** We read eight random matches per file and saw no wrong one. The reader could see the join,
  so this is not the blind check that loading requires.
- **Known misses.** Names such as "Redwood City" (we hold "City of Redwood City"), merged town-villages
  in New York, and 628 libraries whose address fits both a town and a village.

## Traps found

- **California's city file has two populations swapped.** In FY2023 and FY2024, Mountain View carries
  Mt. Shasta's population and the reverse, so the state's own FY2024 per-person figures read $149,670
  and $185. Total revenues look right. Compute per-person figures ourselves.
- **Some Pennsylvania plans are nearly personal.** 216 plans have one member in total, active and
  retired. Hide plans below a minimum size (we suggest 10 members).
- **Texas's 2025 city rates are marked "Working"**, so they may still change.
- **Connecticut lists service districts beside towns.** A district's rate is added to the town's; it is
  not another town.
- **New York villages** are not matched as places of their own in the tax file.

## Rules if we build it

- Never compare tax rates across states. Show a place against its own past.
- Show a pension's funded share with its plan and date. No grade, no ranking.
- A missing row says "not in the state's file", never "none".

## Licence

- **Public domain, stated on the portal:** the Connecticut and California files, and Texas debt.
- **Federal agency files** (IMLS, EAC, Census, EIA, SBA): works of the U.S. government.
- **Copyright notice in the file:** New York's fiscal stress list.
- **No licence seen:** New York tax and finance, Texas tax rates, Iowa, Wisconsin, Pennsylvania. Read
  each state's terms before a load.

## Not tested, and why

- **Refused (403), so we stopped at the host:** the Texas pension board, the UNC water-rate pages, and
  `data.ny.gov` when we asked for its terms file. The New York tax file had already downloaded; loading
  it again needs a decision about that host.
- **Already blocked for us:** FEMA and FCC. So municipal broadband has no source yet.
- **No answer:** the Ohio Auditor's site.
- **No file reached:** state audit findings, and finance data from Illinois, Florida and North Carolina.
  We did not try every route.
- **Too narrow:** Public Plans Data covers 253 large plans, mostly run by states.

## Re-run

[`probes/join.py`](probes/join.py) (Python 3, `duckdb`, `openpyxl`) prints every number above from a work
folder. Download the files in [`probes/sources.tsv`](probes/sources.tsv) to the paths it gives, one at a
time per host, and pass our public governments file:

```bash
python3 -I join.py <work folder> <governments.parquet>
```

The files change over time, so counts will drift.
