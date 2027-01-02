# City-owned electric utilities, 2025

**What this is:** for every city, town and county that owns its electric utility: how many customers it
has, what homes pay, and how long the power was out. It is the "Electric utility" card. Code:
`core/src/city-electric.ts`, `scripts/load-electric.mjs`; data: `workers/api/src/data/city-electric.json`.

## Source

U.S. Energy Information Administration, form EIA-861, 2025: one zip of spreadsheets
(<https://www.eia.gov/electricity/data/eia861/>). Final data, released October 7, 2026. No key,
robots.txt allows it. Public domain; EIA asks for an acknowledgment with the release date, so the
citation has it. Fetched 2026-12-24,
4,756,816 bytes, sha256 `f59f6c732bf685fe0a1591b32227f5ce572dc0dfd26bb5caaeed128ac4e3a396`. We read four
sheets: sales to customers, the short form for small utilities, the counties each utility serves, and
reliability. The feasibility test had left the short form out; it adds about 1,350 utilities.

## Result

**1,778 of 1,818 municipal utilities are matched, to 1,778 governments,** with 17.7 million customers.
1,341 of them filed the short form. 433 show an average home bill and 266 the minutes without power. Nine
gave no numbers: their card says so and never shows a 0.

A blind check was right on 96 of 97 values (`docs/audits/numbers-electric-2026-12-24/`).

## Whose utility it is

The form says "Municipal" and gives a name, a state and counties. It has no field for the government behind it.

1. **The name must begin with the government's name**, and the utility must serve the government's county.
   "City of X" with a single X in the state needs no county.
2. **The kind of place in the name counts.** "Town of Massena" is the town, not the village inside it. The
   form often writes "City" for a town or village, so another kind is taken only when that one does not
   exist. A township is taken only in New England, Wisconsin, or when the name says town.
3. **Bodies of their own are left out:** power districts, ports, tribes, and utilities several
   governments share.
4. **Names that mislead are listed one by one** (`ELECTRIC_KEYS`), such as JEA (Jacksonville, Florida).
5. **Two utilities for one government: neither is shown.**

### Left out, and why

**13 in Tennessee** were a city's or town's and are now authorities of their own, by the State
Comptroller's list of utility authorities (read 2026-12-24): Bolivar, Brownsville, Cleveland, Erwin,
Greeneville, Humboldt, Jackson, Jellico, Johnson City (BrightRidge), Milan, Paris, Tullahoma and Union
City. EIA still files most under the city's name. Other states may have such authorities that we do not know of; the
card says that a board of its own may run the utility.

**27 others:**

| State | Utility                                           | EIA number | Why                                                      |
| ----- | ------------------------------------------------- | ---------: | -------------------------------------------------------- |
| AK    | Atmautluak Tribal Utilities                       |        878 | tribe                                                    |
| AK    | Birch Creek Village Elec Util                     |       1747 | tribal village                                           |
| AK    | City of Elfin Cove                                |       5721 | no city government in the Census list                    |
| AK    | Ipnatchiaq Electric Company                       |       9416 | may be the city of Deering's; not confirmed              |
| AK    | Metlakatla Power & Light                          |      12385 | tribe                                                    |
| AK    | Native Village of Perryville                      |      14832 | tribe                                                    |
| AK    | Pedro Bay Village Council                         |      14633 | tribe                                                    |
| AK    | Tatitlek Electric Utility                         |      18480 | tribal village                                           |
| CA    | Lassen Municipal Utility District                 |      10724 | utility district                                         |
| CA    | Port of Oakland                                   |      60715 | port                                                     |
| CA    | Port of Stockton                                  |      60502 | port                                                     |
| CT    | Bozrah Light & Power Company                      |       2089 | owned by Groton's utility                                |
| CT    | City of South Norwalk                             |      17569 | taxing district                                          |
| CT    | Norwalk Third Taxing District                     |      13825 | taxing district                                          |
| FL    | Central Florida Tourism Oversight District        |      15776 | district                                                 |
| IL    | Cairo Public Utility Company                      |       2776 | may be a company of its own; not confirmed               |
| ME    | Kennebunk Light & Power Dist                      |      10144 | power district                                           |
| ME    | Van Buren Light & Power Dist                      |      19702 | power district                                           |
| NH    | New Hampton Village Precinct                      |      13286 | village precinct                                         |
| NH    | Precinct of Woodsville                            |      20980 | village precinct                                         |
| PA    | Philadelphia Authority for Industrial Development |      61353 | development authority                                    |
| RI    | Clear River Electric and Water District           |      14537 | power and water district                                 |
| TN    | Sevier County Electric System                     |      16949 | the county's or the city of Sevierville's; not confirmed |
| TN    | Weakley County Mun Elec Sys                       |      20228 | shared by several governments                            |
| UT    | Heber Light & Power Company                       |       8366 | shared by three cities                                   |
| VA    | Bristol Virginia Utilities                        |       2248 | authority of its own                                     |
| WA    | PUD No 1 of Asotin County                         |      14771 | power district                                           |

## Numbers

- **Customers and sales** add up a utility's states, and Parts A (power and delivery) and B (power only).
  Part C, delivery for another seller, is left out.
- **Average home bill** is what homes paid in the year, divided by homes and by 12, as EIA does. It is not
  shown for fewer than 100 homes.
- **Minutes without power** is SAIDI for all events, major storms counted, under either of the form's two
  standards. It is left out when a row gives more without major storms than with them (Nashville: 0 and
  83), or repeats the utility's own number (Milan, Tennessee).
- **Power only:** Cerritos and Corona, California sell power that another company delivers and bills for,
  so they get no average price for all customers.
- **Short form:** customers, sales and revenue only.

## What the page cannot say

- **That a place without a card has no public power.** A power district, a cooperative or a utility under
  another name may serve it.
- **Numbers per resident.** Many of these utilities serve people far outside the city.
- **Which utility is cheap.** Bills depend on use, and the price for all customers on how much industry
  buys.

## Refresh

EIA publishes each year's final file in the autumn. Change `ELECTRIC_YEAR` and `ELECTRIC_RELEASED`, then:

```bash
node projects/gap-map/scripts/load-electric.mjs download --dir DIR
node projects/gap-map/scripts/load-electric.mjs build --dir DIR \
  --governments General_Purpose.csv --states national_place_by_county2020.txt --joins joins.jsonl
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-electric.mjs store --dir DIR
```
