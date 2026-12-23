# Federal data per local government: feasibility (2026-12-23)

Research only: nothing was written to D1 or R2, no accounts, no paid calls. Requests sent our
User-Agent and honoured robots.txt. A host that refused us was left alone. Joins were tested against
the 38,736 general-purpose governments in the 2022 Census list (38,640 active).

## The answer

1. **Bridges (National Bridge Inventory): build first.** 92.7% of 307,225 locally owned bridges join
   by exact FIPS code, giving 11,854 governments (31%) a condition figure. Merged city-counties need a rule first (section 1).
2. **Direct federal grants (USAspending): build second.** It answers the question funders and
   reporters ask most. One year lists 3,970 governments (10%), 3,271 of them with a positive net award, about two thirds of county and
   city population. The join needs a name plus a place or county code.
3. **Runner-up: EPA wastewater permits.** It reaches more governments than grants (7,313) and would
   reuse the drinking-water matcher. It is third because it is close to what we already publish.

FEMA, single audits, FBI police counts and FCC broadband are blocked for us today (see below).

## Candidates

"Governments" counts those with at least one joined record.

| Source                                      | Access tested                                                      | Join                                    | Join rate                                                 | Governments | Rhythm    |
| ------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------- | --------------------------------------------------------- | ----------: | --------- |
| **Bridges** (FHWA NBI, 2025)                | Open: `data.transportation.gov`, 624,193 rows; 47 MB as queried    | Exact: owner type + FIPS county/place   | 284,665 of 307,225 bridges (92.7%)                        |      11,854 | Yearly    |
| **Direct grants** (USAspending, FY2025)     | Open: API, 11 MB; the full-year archive is 1.23 GB                 | Name + type, and FIPS place or county   | 4,600 of 9,625 recipients (47.8%); $10.3B of $18.7B (55%) |       3,970 | Monthly   |
| **Wastewater permits** (EPA ICIS-NPDES)     | Open: ECHO zip, 362 MB                                             | Name inside the facility's county       | 7,883 of 15,325 public treatment plant permits (51.4%)    |       7,313 | Weekly    |
| **HUD block grants** (CPD, FY2026)          | Open: one 117 KB workbook                                          | Name + state; county FIPS in HUD's key  | 1,178 of 1,270 local grantees (92.8%)                     |       1,176 | Yearly    |
| **Transit** (FTA NTD, 2025)                 | Open: `data.transportation.gov`, 1.4 MB                            | Name + state                            | 1,011 of 1,330 city/county agencies (76.0%)               |         995 | Yearly    |
| **City electric utilities** (EIA-861, 2025) | Open: zip, 4.8 MB                                                  | Name + state                            | 393 of 461 municipal utilities in the main file (85.2%)   |         393 | Yearly    |
| **Single audits** (FAC)                     | **Blocked**: bulk host robots `Disallow: /`; API needs a key       | Not tested here; earlier probe: 57%     | —                                                         |           — | Daily     |
| **FEMA disaster aid**                       | **Blocked**: `www.fema.gov`, which hosts the API, refused us (403) | Not tested                              | —                                                         |           — | —         |
| **Police employees** (FBI)                  | **Blocked**: `cde.ucr.cjis.gov` refused us (403)                   | Not tested                              | —                                                         |           — | Yearly    |
| **Police agency crosswalk** (BJS/ICPSR)     | **Blocked**: the study page refused us (403)                       | Would link FBI ids to Census ids (2012) | —                                                         |           — | Irregular |
| **Broadband** (FCC)                         | **Blocked**: `fcc.gov` and `broadbandmap.fcc.gov` refused us (403) | Not tested                              | —                                                         |           — | —         |

Rhythms are the publishers' usual pattern; we did not check them release by release.

**Licence.** All are U.S. government works. The bridge and transit pages state "Public Domain U.S.
Government"; bridges also state CC0. We found no separate licence statement for the USAspending, HUD,
ECHO or EIA files.

**robots.txt.** `data.transportation.gov` allows the data endpoints (1 s delay), `echo.epa.gov` allows
the files (10 s), and `www.hud.gov` and `www.eia.gov` allow the files used. USAspending's API and file
hosts serve no robots file.

## What each would tell people, and what it could wrongly suggest

| Source      | Question it answers                                                  | For                       | Could wrongly suggest                                                                                                                                                                                          |
| ----------- | -------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bridges     | How many bridges does my county or town own, and how many are poor?  | Residents, reporters      | "Poor" means unsafe (it is a condition rating, not a safety verdict). No row means no bridges: only those over about 20 feet on public roads are listed, and town and city bridges in three states do not join |
| Grants      | What did Washington award directly to this government, and for what? | Funders, reporters        | That a place with no row gets no federal money. Money passed through the state is not here. An award is not cash received, and cuts appear as negative amounts                                                 |
| Wastewater  | Does the town's sewage plant break its permit?                       | Residents, reporters      | That the government runs a plant only named for it; that a late report is a spill                                                                                                                              |
| HUD         | How much housing and community block grant does it get by formula?   | Funders, housing groups   | That others get none: small places apply through the state                                                                                                                                                     |
| Transit     | Does it run transit, and how much is used?                           | Residents, planners       | That places served by a regional authority have no transit                                                                                                                                                     |
| Electricity | Does the city own its power company, and what does power cost?       | Residents, energy funders | That small systems are missing by choice: many file a separate short form we did not test                                                                                                                      |
| Audits      | Did auditors find problems with federal money?                       | Funders, reporters        | That a finding means fraud, or that no audit means clean                                                                                                                                                       |
| FEMA        | What disaster aid went to this government?                           | Reporters, planners       | That more aid means worse management                                                                                                                                                                           |
| Police      | How many officers, and is that changing?                             | Residents, reporters      | That a town without a department has no policing. Census employment, already loaded, has police headcount                                                                                                      |
| Broadband   | What share of homes can buy fast internet?                           | Funders, residents        | That the local government provides or controls it                                                                                                                                                              |

## 1. Bridges in detail

The file gives each bridge's owner type (county, town or township, city), county FIPS code and
five-digit place code.

| Owner            | Bridges |  Joined |  Rate |
| ---------------- | ------: | ------: | ----: |
| County           | 226,268 | 225,480 | 99.7% |
| City or village  |  49,932 |  41,272 | 82.7% |
| Town or township |  31,025 |  17,913 | 57.7% |

| Government type | With a joined bridge | Share of governments | Share of that type's population |
| --------------- | -------------------: | -------------------: | ------------------------------: |
| County          |       2,664 of 3,031 |                87.9% |                           91.4% |
| Municipal       |      4,808 of 19,465 |                24.7% |                           73.0% |
| Township        |      4,382 of 16,144 |                27.1% |                           35.2% |

- **Illinois, Iowa and Oklahoma** town and city bridges are left out (17,619). Their place codes do
  not behave like FIPS codes: the few that hit a government hit one in another county. Most Illinois
  township bridges have no code at all. Their county bridges join normally.
- **Merged city-counties come out missing or too low.** The bridge file and Census code them differently.
  Indianapolis and Nashville get no city bridges, and Louisville, Augusta and Athens GA get none at
  all. Baton Rouge shows 31 while 232 parish bridges are dropped, and Lafayette LA shows 81 with 97
  dropped. A loader must map these by hand or hold them back, or it would publish wrong totals.
- **Weak states for city bridges:** Indiana, New Mexico (nothing for Albuquerque), Connecticut (2 of 254) and Tennessee.
- **178 township bridges are held back.** Their code points to a village that shares its name with a
  township in the same county, so the owner is unclear. An earlier version credited the village.
- **Joined bridges by condition:** 127,208 good, 132,524 fair, 24,933 poor. 4,652 governments have at
  least one poor bridge.

**Coordinate check.** For a seeded sample of 90 joined bridges we asked the Census geocoder which
government each bridge's own coordinates fall in ([file](bridges-coordinate-check.csv)):

| Type      | Inside the joined government |
| --------- | ---------------------------: |
| Municipal |                     37 of 40 |
| Township  |                     38 of 40 |
| County    |                     10 of 10 |
| **All**   |           **85 of 90 (94%)** |

Of the five misses, three fall in a neighbouring city or town and two in no city at all. They may be boundary bridges or wrong codes; we did not resolve them. The 94% blends unequal groups, so it is not an overall error rate. The sample was drawn before the 178 were held back, and it left out joins made by the city-is-its-own-county rules. This tests location, not ownership, and it is not the 60-join hand check at 95%
that loading requires.

**What is still an inference:** the file says "owned by a city" and "located in place X", not "owned by
city X". A city that owns a bridge outside its limits could be credited to its neighbour.

**Format change.** FHWA is moving states to a new bridge specification, with full data due in March 2028. The place code carries over, but a loader should fail loudly if columns change.

## 2. Direct grants in detail

> **Correction, 2026-12-23.** The download below was filtered to recipients that call themselves
> local governments. Many grants to cities and counties, above all HUD's, are recorded under another
> recipient type, so every dollar figure for grants in this study is too low. The card uses the
> unfiltered file: [`../federal-grants/README.md`](../federal-grants/README.md).

The API's filtered download returned 44,553 FY2025 grant transactions to local governments. 9,625
recipients call themselves a county, city or township government.

| Outcome                                        | Recipients | Obligated |
| ---------------------------------------------- | ---------: | --------: |
| Joined: name, type and place code              |      2,680 |    $6.02B |
| Joined: name, type and county code             |      1,920 |    $4.30B |
| Name is not a plain government name            |      4,348 |    $6.42B |
| Government-like name, no such government found |        637 |    $1.72B |
| Name fits, but the address county differs      |         40 |    $0.21B |

- **Precision looks high, after two fixes.** "City of DeKalb" IL was going to DeKalb Township, and 11
  "Town of X" awards ($14M, for example Southampton NY) were going to the village of the same name,
  because the address code names the mailing village. Our samples caught the first; an independent
  review caught the second. Both rules are fixed. A fresh seeded draw of 60, half of them towns,
  then read 60 of 60 correct. That was one reader seeing the join, not a blind check.
- **Reach is the limit.** By type: 902 counties, 2,674 municipalities and 394 townships. 699 of the 3,970 net to zero or less for the year, because cuts and corrections count. More years would add governments; we tested one.
- **The largest misses are fixable by rule:** departments ("Chicago Department of Transportation", whose
  parent is "City of Chicago"), "City & County of San Francisco", and names with the state added.
- **The recipient's own type is unreliable.** A university and an overseas clinic call themselves
  county governments, so type alone must never join a row.
- **Privacy.** The full archive has columns naming highly paid officers of recipients. The filtered
  download lets us leave those columns out, so the raw file we store never holds them.

## 3. The others

- **Wastewater.** Two quick samples of 40 turned up one wrong join: a plant named for a town
  but run by a water district. The matcher here was quick; the drinking-water rules would be stricter.
- **HUD, transit and electricity joins were not sampled for accuracy.** Only their match rates are known.
- **HUD.** The best small file, but the main program is already in the grants data, for the same
  places. Misses include Puerto Rico (outside our list), merged
  city-counties and towns that share a name.
- **Transit and electricity.** Clean but narrow: about 1,000 and 400 governments.

## Blocked: what would unblock each

- **Single audits:** a free api.data.gov key, which is an account and the maintainer's decision.
- **FEMA, FBI, FCC, ICPSR:** each refused our automated requests, some on robots.txt itself. We did not
  retry another way. Asking the agency for a sanctioned route is the next step.
- `www.fhwa.dot.gov` and `www.transit.dot.gov` also refused us. Their data is on
  `data.transportation.gov`, the department's open-data site.

## Re-run

[`probes/`](probes/) holds the scripts (Python 3, `openpyxl`, `duckdb`). Each takes a work folder as its
only argument and expects the downloads there; run `gus.py` first to turn the Census workbook into CSV.
They are study code, not loaders. Expected files:

- `gus/`: the Census Government Units 2022 workbook
- `nbi/own2.csv`, `own3.csv`, `own4.csv`: 2025 bridges by owner code, from dataset `pced-83j4`;
  `ll2.csv` to `ll4.csv`: the same with coordinates
- `grants/`: the CSV from USAspending's `/api/v2/download/transactions/` with `grants-request.json`
- `echo/`: `ICIS_PERMITS.csv` and `ICIS_FACILITIES.csv` from `npdes_downloads.zip`
- `hud/fy26.xlsx`, `ntd/ntd25.csv` (dataset `jm7a-9hsy`), `eia/` (unzipped `f8612025.zip`)

The downloads change over time, so counts will drift.
