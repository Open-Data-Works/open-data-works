# Bridges: National Bridge Inventory per government

Every bridge and large culvert a county, a town or township, or a city owns, counted per government
with its federal condition rating. On the government page as the **Bridges** card of "The numbers". Code:
`core/src/nbi.ts`, `scripts/load-nbi.mjs`; data: `workers/api/src/data/bridges.json` (no D1 table,
no migration).

- **Source:** U.S. Department of Transportation, National Bridge Inventory 2025, data.transportation.gov
  dataset `pced-83j4`. Public domain. Fetched 2026-12-23, one request, 186,321,275 bytes, sha256
  `bfde42550c30fe1cf9d9e04e0c628c5746f4a809fc470e92ec37f66bc84ceeb3`.
- **Raw file:** not in R2 yet. The api accepts source `fhwa_nbi` only once this code is deployed; then
  run `load-nbi.mjs store` (below).

## Result

|                                                                 |         Bridges |
| --------------------------------------------------------------- | --------------: |
| In the file                                                     |         307,225 |
| Matched to a government                                         | 286,370 (93.2%) |
| State's own town and city numbers (IL, IA, OK, VA)              |          17,856 |
| No usable town or city code                                     |           2,075 |
| Territories (not in the directory)                              |             411 |
| Owner type and code disagree, owner unclear                     |             458 |
| Code belongs to a place that does not reach the bridge's county |              53 |
| County-owned, no county government to name                      |               2 |

10,512 governments show a total: 2,664 counties, 3,705 townships, 4,143 municipalities. Another 1,244 show
part ("165 bridges matched so far"), and 3,400 say "Not matched yet", besides the towns and cities of
the four states above.

## Rules that keep a wrong number off the page

1. **A number is called a total only when it is probably whole; otherwise the page says "matched
   so far".** Unmatched bridges are shared out among the governments of the same county and owner type. A government probably missing more than 10% of its
   bridges gets "matched so far". One with no match, in a county where more than 10% of town-owned or
   city-owned bridges are unmatched, says "Not matched yet". Seattle and Charlotte show a part today.
2. **Illinois, Iowa, Oklahoma and Virginia** use their own town numbers, so their towns and cities say
   "Not matched yet". Virginia was found here: its number 01000, a town near Blacksburg, is also
   Alexandria's federal code, and five bridges had landed on Alexandria. Virginia's independent cities
   match by county code.
3. **A city's code counts only in counties the city reaches into** (Census place-by-county list). Before
   this rule, four bridges in Becker County, Minnesota were on Burnsville, 165 miles away.
4. **When the owner says "town" and the code says "village" (or the reverse), the bridge is held** where
   one can lie inside the other, together with any same-named twin (`core/src/same-name-guard.ts`). New
   York's own list shows why: of 226 such bridges, 135 are the village's and
   91 the surrounding town's. It is accepted in New England outside Vermont, in states with no
   townships, and for Pennsylvania boroughs, whose state list confirms them.
5. **Merged city-counties** (13, `NBI_MERGED_GOVERNMENTS`) get their county's bridges and the bridges
   under the city's older code: Indianapolis, Nashville, Louisville, Baton Rouge and others.
6. **New England cities filed under a town code** (33, `NBI_TOWN_CODES`), such as Hartford and Framingham,
   are matched through a checked list.
7. **Repeated structure numbers are different bridges** (Vermont, Louisiana, Kansas, Illinois shorten
   them), so every record counts.

## Hand checks (seed 20261225, drawn from published totals after the last rule change)

| Check                                                                                                         | Result                                          |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **Location:** the bridge's coordinates, looked up in the Census geocoder, fall inside the government (totals) | 74 of 75 (98.7%; 95% interval 92.8% to 99.8%)   |
| The same for governments "matched so far" (60 with seed 20261225, 160 with 20261228)                          | 208 of 220 (94.5%; 95% interval 90.7% to 96.9%) |
| **Owner:** the state's own bridge list names the same government as owner                                     | 65 of 65 where it names one                     |
| Owner type agrees, municipality not named by the state                                                        | 6 of 6                                          |
| Not in the state's list                                                                                       | 1                                               |

The 12 misses among the partly matched lie next to the government, or in a neighboring town in its
county. One is a bridge outside the city that the state lists as the city's (Nenana, Alaska); the others
follow the state's own place code. This is just under 95%, so the page does not say "at least": it says
"matched so far" and that a few may belong to a neighbor.

The location miss among totals is a bridge under Long Beach's code that lies in Lakewood, next door. An earlier
sample (seed 20261224) gave 73 of 75 and 64 of 64, but it missed the New York problem in rule 4, which an
independent review and New York's list then exposed. So these samples can miss an error confined to one
state.

Limits of the owner check: it covers Pennsylvania (30), Washington (17) and New York (25), the states we
found with a list that names owners and that we may read by program. A state's list and its federal
filing share an origin, so this tests our joins, not whether the state recorded the owner correctly. A
script compared names; six rows it flagged were the same government on reading: spellings (DuBois,
Prattsburg), Washington towns it took for townships, and a county bridge maintained with a township.

Not used: the Massachusetts and Kansas map servers disallow all robots. Wisconsin, Minnesota, Texas and
Kentucky's did not give a readable robots file, so they were left alone.

**The card's numbers:** a blind reader on a different model got 79 of 79 from the official files
(`docs/audits/numbers-bridges-2026-12-23/`).

## What the page cannot say

- Bridges a state owns inside a town are not that town's, and are not counted.
- "County" in the inventory is the county highway agency; in Michigan and some other states that is a
  separate road board. The page says so.
- A poor rating is a condition score of 4 or lower for a main part, not a safety verdict.
- A few bridges can be missing from a shown total (up to about 10%).

## Yearly refresh

```
node projects/gap-map/scripts/load-nbi.mjs download --year 2026 --raw RAW.csv
node projects/gap-map/scripts/load-nbi.mjs build --year 2026 --raw RAW.csv --governments GUS.csv --places national_place_by_county2020.txt --joins JOINS.csv
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-nbi.mjs store --year 2026 --raw RAW.csv
```

Then compare the match counts with the table above, redo both checks (`check_*.py`; they expect the
folder layout named in each file), and open a pull request with the new `bridges.json`.
