# EPA drinking water systems joined to governments

Desk task `odw-water-systems-join`. Code: `projects/gap-map/core/src/epa-water.ts`, loader
`projects/gap-map/scripts/load-epa-water.mjs`, table `src_epa_water_systems` (migration 0028),
routes `/admin/epa-water/{status,governments,upsert}`.

## Source

EPA ECHO's SDWA bulk download, `https://echo.epa.gov/files/echodownloads/SDWA_latest_downloads.zip`
(quarterly; the 2026Q3 file, Last-Modified 2026-10-14, is 558,010,511 bytes, sha256
`4d92d5f46b423742d5fd608257dc63ef666a832d9211199c28434cd8f41dccb0`). It holds 11 CSVs (5.2 GB
unzipped). The loader reads four:

| File                              | Use                                                      |
| --------------------------------- | -------------------------------------------------------- |
| `SDWA_PUB_WATER_SYSTEMS.csv`      | One row per system: name, owner type, population, status |
| `SDWA_GEOGRAPHIC_AREAS.csv`       | Counties (FIPS) and cities each system serves            |
| `SDWA_VIOLATIONS_ENFORCEMENT.csv` | 4.1 GB; one row per violation × enforcement action       |
| `SDWA_LCR_SAMPLES.csv`            | 90th-percentile lead (PB90) and copper results           |

The zip is stored raw in R2 (`sources/epa_sdwa/<date>/SDWA_latest_downloads.zip`) through the
research archive's multipart upload, which re-hashes the stored object before registering it in
`source_snapshots`. Cost: about 0.56 GB, roughly $0.008 a month at R2's $0.015/GB-month (a new
quarterly file adds the same; an unchanged file is detected by sha256 and not stored twice).

**Lead service line inventories are not here.** EPA publishes them only as an interactive report
on SDWIS Federal Reports (service-line-inventory), with no bulk file; the page answered 502 on
2026-12-03. What the bulk zip does give is each system's newest 90th-percentile lead result and how
many results in five years were above the 0.015 mg/L action level.

## What is stored

One row per **active community water system** (49,342 in 2026Q3): owner type, population served,
connections, source water, wholesaler flag, counties and cities served, and per-system aggregates
over the five years to the quarter's end (2021-10-01 to 2026-09-30): distinct violations,
health-based violations, open health-based violations (status Unaddressed or Addressed, any
year), Lead and Copper Rule violations, last health-based violation date, newest PB90 result and
date, PB90 exceedances. Contact people (admin names, emails, phones) are never stored.

## The join (never a guess)

A system gets a `government_id` only when all hold; otherwise `match_reason` says which failed.

1. EPA owner type is L (local government) or M (public/private).
2. The name names a place: no district, authority, association, company, school or numbered-system
   word (`NON_GOVERNMENT_WORDS`); utility words (WATER, WORKS, DEPT, UTILITIES …) are stripped.
3. Exactly one active general-purpose government of that name, in the system's state, of the type
   the name gives, sits in a county EPA says the system serves. TOWNSHIP names a township; CITY,
   VILLAGE or BOROUGH a municipality (Census and EPA mix these: "CITY OF MERTENS" TX is Census
   "TOWN OF MERTENS"); TOWN either; COUNTY a county; no type word never a county. When a city and
   a village of one name share the county, the type word decides, unless a bare reading also fits
   ("UNION CITY" may be the city of Union or the place Union City: ambiguous). A bare name shared
   by one city or village and same-named townships goes to the city or village (its own method,
   `name_county_population_municipal`, so it can be audited or excluded).
4. The population served is plausible: at most 10× the government's people (100× when the name
   carries a type word; resort and regional systems) and, for a bare name, at least 1/20 of a
   city's people.

What a join means: EPA names no owning body, so a join is "a local-government system named for
and inside this government". That is strong evidence the government owns or runs it, not proof:
owner type M can be privately run, and a county or district sometimes runs a town-named system
(Sharpsburg MD, St. Paul MO). Counties served carry no state (EPA leaves STATE_SERVED blank on
every county row), so they are read as counties of the system's own state.

## Results (dry run, 2026Q3 file against the Census GUS 2022 list, the same ids as D1)

| Match reason               | Systems | Population served |
| -------------------------- | ------: | ----------------: |
| matched                    |  13,142 |       175,939,160 |
| owner_not_local_government |  24,085 |        45,885,373 |
| district_or_company_name   |   8,161 |        67,348,606 |
| no_government_name_match   |   3,389 |        35,900,249 |
| numbered_system            |     416 |         3,485,421 |
| county_mismatch            |      88 |           970,067 |
| no_county_served           |      35 |         2,051,421 |
| population_implausible     |      20 |           263,201 |
| ambiguous                  |       3 |            71,904 |
| no_place_name              |       3 |             3,882 |

Of the 25,257 systems a local government or partnership owns, 13,142 (52%) are joined; they serve
175.9M of the 286.0M people those systems serve (62%). The unjoined local systems are mostly
special districts and authorities (not general-purpose governments, so outside the directory).

Governments with at least one joined system:

| Type      | Governments             | Share of population |
| --------- | ----------------------- | ------------------: |
| municipal | 12,399 / 19,465 (63.7%) |               68.4% |
| county    | 155 / 3,031 (5.1%)      |                8.1% |
| township  | 554 / 16,144 (3.4%)     |               11.2% |
| all       | 13,108 / 38,640 (33.9%) |                   — |

Among joined systems, 156 have a newest lead 90th percentile above 0.015 mg/L and 501 have an
open health-based violation.

## Hand check (hand-check.csv)

Seeded sample (mulberry32, seed 20261203) of joined rows from the final code, each checked by
name, county, population and whether EPA's mailing address and the Census address share a ZIP or
city:

| Set                            | Correct | 95% Wilson interval |
| ------------------------------ | ------: | ------------------: |
| seeded 50, all joined rows     |   50/50 |           92.9–100% |
| 20 village-over-township joins |   20/20 |           83.9–100% |
| 15 county joins                |   15/15 |           79.6–100% |

Across all 13,142 joins, EPA's mailing address and the Census address agree on ZIP or city for
12,385 (94.2%).

Wrong joins found and fixed while building (not caught by the samples, which is why the rules are
conservative): 3 Texas "DUVAL COUNTY CRD …" conservation districts joined to the county (district
word list); 10 joins of a CITY/VILLAGE-named system to a same-named township or New England town,
among them 8 New Hampshire, Vermont and Pennsylvania village water precincts, which are separate
bodies, and Clifton KS and Rock Lake ND (TOWNSHIP and CITY words are now exclusive).

## Re-run

```
node projects/gap-map/scripts/load-epa-water.mjs --dry-run --zip SDWA_latest_downloads.zip \
  --governments general_purpose.csv --out OUT --sample 50 --seed 20261203
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-epa-water.mjs   # after merge
```

`general_purpose.csv` is the "General Purpose" sheet of the Census GUS 2022 workbook saved as CSV.
