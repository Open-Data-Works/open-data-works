# City and county transit agencies, 2025

**What this is:** for every city, town and county that runs a transit agency of its own: trips, cost, fares
and hours of service. It is the "Public transit" card. Code: `core/src/city-transit.ts`,
`scripts/load-transit.mjs`; data: `workers/api/src/data/city-transit.json`.

## Source

Federal Transit Administration (FTA), National Transit Database, report year 2025, on
data.transportation.gov (no key; robots.txt allows it, crawl delay 1 second; U.S. government work). The site is
often busy and then answers 503. Two files, fetched 2026-12-24:

| File                                                                                   | What we read                                                |     Bytes | sha256         |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------: | -------------- |
| [Metrics](https://data.transportation.gov/d/ekg5-frzt), whole                          | agency, kind of agency, kinds of service, numbers and marks | 4,810,048 | `9f3d2b3b3377` |
| [Time Series 2.2](https://data.transportation.gov/d/ectq-t3k3), four fields, 2022-2025 | each agency's own totals                                    | 6,605,680 | `42de3fc31b9f` |

## Result

**1,053 of 1,141 agencies that FTA files as local government are matched, to 1,042 governments,** with 959
million trips. Los Angeles County files eleven reports and Cumberland County, New Jersey two: we add them up,
and the card says so.

A blind check was right on 92 of 93 values (`docs/audits/numbers-transit-2026-12-24/`).

## Whose agency it is

FTA gives a name, a state and a head office city, and says what kind of body the agency is.

1. **Only "City, County or Local Government Unit"** agencies are read.
2. **The name must say the kind of place and its name:** "Elm County Board of Commissioners", "City of Elm".
   A city's name never goes to a township. Where places share a name, the head office city's county decides.
3. **Bodies of their own are left out:** authorities, districts, councils, corporations and nonprofits, also when
   FTA files them as local government.
4. **Names that mislead or name no government** ("Knox Area Transit") are read one by one, with the web address
   FTA lists: `TRANSIT_KEYS`.

An agency that serves several governments is shown only at the one that runs it, under its own name. That is the
government FTA lists as the reporter. A few counties hire a nonprofit to run the service (Kankakee and McLean,
Illinois; Somerset, Pennsylvania): it is still the county's report.

## Not matched: 88

44 are in Puerto Rico, which is not in our list of governments. The other 44:

| State | Agency                                                | FTA number | Why                               |
| ----- | ----------------------------------------------------- | ---------: | --------------------------------- |
| ID    | Ada County Highway District                           |      00415 | district                          |
| IL    | Monroe Randolph Transit District                      |      50339 | district                          |
| IL    | Reagan Mass Transit District                          |      55679 | district                          |
| IL    | River Valley Metro Mass Transit District              |      50159 | district                          |
| KS    | Clay County Task Force                                |      70250 | nonprofit                         |
| LA    | Beauregard Parish City of DeRidder                    |      60164 | a parish and a city together      |
| LA    | City of Franklin St. Mary Parish                      |      60199 | run by a community action agency  |
| LA    | Iberville Sheriff's Office                            |      66267 | the sheriff, an office of its own |
| LA    | St. Landry Government                                 |      60231 | run by a community action agency  |
| ME    | Lewiston-Auburn Transit Committee                     |      10015 | shared by two cities              |
| MI    | Clare County Transit Corporation                      |      50453 | corporation of its own            |
| MI    | Iosco Transit Corporation                             |      50217 | corporation of its own            |
| MN    | Metropolitan Council                                  |      50154 | regional council                  |
| MO    | New Bourbon Regional Port Authority                   |      77086 | authority                         |
| NC    | Avery County Transportation Authority                 |      41130 | authority                         |
| NC    | Beaufort County Developmental Center, Inc.            |      41034 | nonprofit                         |
| NC    | Madison County Transportation Authority               |      40976 | authority                         |
| NC    | Mitchell County Transportation Authority              |      41043 | authority                         |
| NC    | Pender Adult Services, Inc.                           |      40938 | nonprofit                         |
| NC    | Polk County Transportation Authority                  |      40934 | authority                         |
| NC    | Rockingham County Council on Aging                    |      40929 | nonprofit                         |
| NC    | Swain County Focal Point on Aging Inc                 |      41066 | nonprofit                         |
| NC    | Yancey County Transportation Authority                |      41143 | authority                         |
| NE    | Phelps County Senior Citizen                          |      70182 | unclear, maybe a nonprofit        |
| NE    | Saline County Area Transit                            |      70148 | unclear                           |
| OH    | Greene County Transit Board                           |      50165 | county transit board              |
| OH    | Ottawa County Transportation Agency                   |      50298 | county transit board              |
| OK    | Central Oklahoma Transportation and Parking Authority |      60017 | authority                         |
| OK    | Metropolitan Tulsa Transit Authority                  |      60018 | authority                         |
| OK    | Pontotoc County Public Transit Authority              |      60150 | authority                         |
| OR    | Grant County Transportation District                  |      00313 | district                          |
| OR    | Mid-Columbia Economic Development District            |      00396 | district                          |
| OR    | Tillamook County Transportation District              |      00296 | district                          |
| PA    | Mercer County Regional Council of Governments         |      30055 | council of governments            |
| TN    | Chattanooga Area Regional Transportation Authority    |      40001 | authority                         |
| TN    | Franklin Transit Authority                            |      40162 | authority                         |
| TN    | Knoxville-Knox County Community Action Committee      |      40171 | shared by a city and a county     |
| TX    | Midland-Odessa Urban Transit District                 |      60097 | district                          |
| TX    | SPAN, Incorporated                                    |      60116 | nonprofit                         |
| TX    | Texoma Area Paratransit System, Inc                   |      60107 | nonprofit                         |
| TX    | The Woodlands Township                                |      60134 | special district                  |
| VA    | Accomack-Northampton Transportation District Comm     |      30114 | district                          |
| VT    | Marble Valley Regional Transit District               |      10154 | district                          |
| WA    | Garfield County Transportation Program                |      00282 | transportation authority          |

## Numbers

- **A trip** is one boarding. Trips and hours are the same in both files.
- **Cost and fares** differ between the two files for a few agencies, mostly where one agency buys service from
  another. Then we leave the number out: 11 costs and 157 fares have no clear number, most of the fares because
  the agency's total is empty
  (for 76 agencies the other file says 0).
- **Cost** is operating cost, without buying vehicles or building.
- **The year** is the fiscal year used in the report, which ended in 2025. States file for rural agencies, and it can
  be the state's year.
- **Marks:** FTA marks some numbers as questionable (17 governments) or waived (22), trips of earlier years included.
  The card says which. The file does not say what was waived.
- **Large changes:** when trips are three times higher or lower than the year before (9 agencies), the card says
  that the service or the way of counting may have changed.

## What the page cannot say

- **That a place without a card has no transit.** A regional authority, a neighbor or a nonprofit may run it.
- **Numbers per resident, or a ranking.** Many agencies carry people from far outside the place.

## Refresh

FTA publishes a year's data in the autumn of the next. Change `TRANSIT_YEAR` and `TRANSIT_YEARS`, then:

```bash
node projects/gap-map/scripts/load-transit.mjs download --dir DIR
node projects/gap-map/scripts/load-transit.mjs build --dir DIR \
  --governments General_Purpose.csv --states national_place_by_county2020.txt --joins joins.jsonl
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-transit.mjs store --dir DIR
```

Read `joins.jsonl` for new agencies without a match and add the clear ones to `TRANSIT_KEYS`.
