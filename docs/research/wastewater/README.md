# Sewage plants: EPA discharge permits per government

Active sewage plant permits, who holds each one, and how many of the last 12 quarters had a result
over a pollution limit or a late report. On the government page as the **Sewage plants** card of "The
numbers". Code: `core/src/epa-wastewater.ts`, `scripts/load-wastewater.mjs`; data: a
built file in R2 (no D1 table, no migration).

**The built file is not in this repository**, because some permit holders are private people with a permit
for their own home. Git has its key, sha256 and counts (`workers/api/src/data/wastewater-file.json`).
The page shows nothing about sewage plants unless the stored file is exactly that one.

- **Source:** EPA ECHO, ICIS-NPDES national data, `npdes_downloads.zip`. Public domain, no key, refreshed
  weekly. Fetched 2026-12-23: 361,582,688 bytes, sha256
  `94df194dfbae07e18a5e448b984b1a3cd7fcc7bdcbd1cebffb9955e1fd4b0c5e`.
- **Quarters:** October 2023 to September 2026.

## Result

|                                                             |  Count |
| ----------------------------------------------------------- | -----: |
| Governments with at least one matched plant                 |  9,868 |
| Their plants                                                | 11,253 |
| Plants over a pollution limit in at least one quarter       |  8,414 |
| Counties that also list permits not matched to a government |  1,518 |
| Those permits                                               |  6,048 |

All other governments read "Not matched", never "no sewage plant".

How each plant was matched: 8,704 by the holder's name, 1,245 by the name of the plant or place because
the holder's name does not settle it, 1,072 to a utility, board or authority named for the government,
and 232 by an earlier permit. The card says so for the last three.

## Rules that keep a wrong number off the page

1. **`VERSION_NMBR` 0 is the current permit.** Higher numbers are past terms, oldest first, and keep the
   status they had, so an ended permit still has an "effective" version 2.
2. **Active means EFF, ADC or EXP**, as EPA counts it. An expired permit stays in force until renewed.
3. **Over a limit and late reports are two counts, never added.** `NUME90Q` is a result over a limit;
   `NUMD8090Q` is a late or missing report.
4. **`YEARQTR` is a federal fiscal quarter.** 20241 is October to December 2023.
5. **A plant's place name is matched only in the plant's own county**, or a county the city reaches into.
   A holder that says what it is (CITY OF X) may be across a county line, unless the plant's name is a
   longer one nearby: "Franklin, City of" does not get the plant of the City of New Franklin. New York's
   (V), (T) and (C), and a word such as CITY in the plant's name, tell places of one name apart.
   **EPA's county is sometimes wrong.** When nearly all other sites in the plant's ZIP code are in one
   other county, and that county has a government of the name, it wins: Algoma, Wisconsin is the city in
   Kewaunee County, not the town in Winnebago County.
6. **Separate bodies are left out:** districts, joint and regional bodies, companies, schools, tribes.
   One that carries only the government's name is counted, with a caution that it may be separate, and keeps
   its plants outside the county too when the holder's name is exactly the same.
   **Ohio is an exception:** we count "Holmes County Sewer District" as the county's. The law says the county
   commissioners set these districts up and may acquire, build and run their plants
   ([Ohio Revised Code 6117.01](https://codes.ohio.gov/ohio-revised-code/section-6117.01)), that the fees go to
   the county treasurer, and that unpaid ones are pursued in the county's name
   ([6117.02](https://codes.ohio.gov/ohio-revised-code/section-6117.02)). It does not say whether a district
   is a legal body of its own, so the card keeps the caution that the holder may be separate. Census
   lists none of the ones we found as a government. Regional, "water and sewer" and numbered districts stay out, and
   so do other states' county sewer districts.
7. **When the holder is only a plant's name**, the newest earlier permit that names a holder decides. Ohio now
   lists most plants this way.
8. **A city's other name counts** when Census mails to it and the names share words, or when only a last CITY
   is missing: Lincoln, Kansas is Census's Lincoln Center. A place that shares only the post office does not.
9. **EPA's sewage flag has mistakes.** Water plants, landfills, pools, storm water permits and a
   few other sites (a zoo, a power station) are left out, by industry code, by name or by hand.

The page lists permits as EPA publishes them, holders' names included.

## Checks

| Check                                                                  | Result                                                                                                                                              |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The card's numbers:** a blind reader, from the official files        | 118 of 120, on the live file (`docs/audits/numbers-sewage-2-2026-12-23/`); the check before it, 81 of 83 (`docs/audits/numbers-sewage-2026-12-23/`) |
| **Counts:** every permit recounted from EPA's raw files (`recount.py`) | 17,301 of 17,301                                                                                                                                    |

**Governments we missed.** `unmatched_names.py` lists 497 public permits that matched nothing and do not
read as a district or company. In a random 60 (seed 20261225), about 7 belong to a county, city or town
under an odd name, such as "DES (MONROE COUNTY)" and "Rushylvania,Village Of". The rest are state
agencies, tribes, regional bodies and plants whose record names no owner. The list skips every holder with a word such as AUTH, COMMISSION or
REGIONAL, so it does not show a missed city utility. A second code review found about a dozen of those by reading.

**Build 2** (2026-12-23) added 28 plants of three kinds the second blind check had found missed, and changed how
one more was matched; none moved or left. A blind reader on another model read all 29 from EPA's files, mixed
with 15 unmatched permits of the same kinds: 29 of 29 right. It also placed two of the 15. "RENO CITY OF LAMAR CO"
is the City of Reno, Texas, and is still missed. "Hamilton Co Brd of Comm Metropolitan SD", Ohio, is left out as a
metropolitan district.

## What the page cannot say

- How many buildings there are. Each permit is one line, and about a dozen governments hold two for one site.
- How bad a violation was. One slight reading and a serious spill both make one quarter.
- That a plant with no violation is clean. The operator sends the results, and some never reach EPA.
- Who runs a plant when a district or company holds the permit. The government's page may then show
  no plant at all.

- Which county an unmatched permit is in, when EPA has it wrong. We list it under EPA's county: for 181 the ZIP
  code points elsewhere, but it is sometimes a contractor's. 254 more have no county and are on no page.

## Run it again

```bash
node projects/gap-map/scripts/load-wastewater.mjs download --dir DIR
node projects/gap-map/scripts/load-wastewater.mjs build --dir DIR \
  --governments General_Purpose.csv --states national_place_by_county2020.txt --joins joins.jsonl
# read this list before a release: any government on it is one the page says is "Not matched"
python3 -I docs/research/wastewater/unmatched_names.py joins.jsonl
python3 -I docs/research/wastewater/recount.py \
  DIR/wastewater.json RAW_DIR
# on the reviewed branch with the new pin, before it is merged: store the raw zip and the built file
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-wastewater.mjs store --dir DIR
```
