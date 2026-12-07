# Local government payroll and salaries: feasibility (2026-12-03)

Research only. Nothing was loaded into D1 or R2, no accounts were made and no money was spent.
We read dataset **metadata and aggregate counts only**. No per-person rows were downloaded or
committed (rulings/odw-no-private-names). Every request sent our real User-Agent. We did not get
past the California State Controller's bot challenge, and we did not try to.

## The answer

- **Carry it, but as aggregates, never per person.** ODW should publish payroll **by government ×
  function** (every government), and **by government × department × job title** where a
  government publishes a bulk file. Every cell holds at least 5 employees. We do not publish
  names or employee ids, and we do not publish one row per person.
- **The base layer already exists and costs about $0.** The Census Bureau's 2022 Census of
  Governments employment file has full-time and part-time headcount and March payroll, **by
  function, for 38,128 of our 38,736 governments (98.4%)**. It uses the same 14-digit id as
  `governments.census_gid`. 388 of a seeded sample of 400 ids joined (97%). It is public domain.
  About 31% of rows are imputed rather than reported, so they need a flag.
- **Title-level files are a big-city thing.** The Socrata catalog has **44 payroll datasets
  updated since 2025, on 26 portals**. About 20 come from local governments. **31 of the 44 carry
  employee names.** California is the exception: the State Controller publishes **every city,
  county and special district** by position, **without names**, as a weekday-refreshed bulk
  download.
- **Removing names does not make the data anonymous.** In San Francisco's nameless file for
  FY2025, **147 of 1,026 job titles have exactly one holder**. **1,890 of 3,071 department ×
  title cells have fewer than 5 people.** So a "nameless" per-person row is often one
  identifiable person. That is why the cell floor is needed.
- **Recommended first step:** load the Census employment file as a `src_census_employment` table
  (needs a migration, so ask first), then pilot title-level aggregates on 3 nameless sources:
  California SCO, San Francisco and Fort Collins.

## 1. Sources

### National: Census of Governments, Employment (best fit)

|          |                                                                                                                                                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File     | [2022 COG-E Individual Unit Files](https://www2.census.gov/programs-surveys/apes/datasets/2022/2022%20COG-E%20Individual%20Unit%20Files.zip) (33.6 MB zip, sha256 `62e45fd1…afbb9e114b2e3bc9afc362a`)                                                 |
| Page     | <https://www.census.gov/data/datasets/2022/econ/apes/2022.html>                                                                                                                                                                                       |
| Coverage | Every government in the 2022 census, every type. General purpose: 3,041 counties, 19,148 municipalities, 15,939 townships                                                                                                                             |
| Fields   | Unit id (14-digit legacy id plus the new 6-digit id), function code (`000` total, police, fire, streets, utilities, …), full-time employees, full-time payroll, part-time employees, part-time payroll, and a data flag on each value                 |
| Unit     | Payroll is a **31-day equivalent for March 2022**. Multiply by 12 for an annual figure and label it as an estimate                                                                                                                                    |
| Cadence  | Full census every 5 years (2027 next). The annual ASPEP sample files (2024 is out; the [2025 report](https://www.census.gov/newsroom/press-releases/2026/public-employment-and-payroll-data.html) came out April 2026) cover sampled governments only |
| Terms    | U.S. government work, public domain. Census asks that republished unit data say it is not reviewed as a time series and may contain imputation. We should carry that caveat on the data card                                                          |
| Names    | None. It is a count of jobs and dollars by function                                                                                                                                                                                                   |

How much of it is reported (flags C, K, R, T, U, V) and how much is imputed (G, P, Q, X, blank),
counting the total row (`000`) for each government:

| Type         |      Units | Reported | Imputed | Full-time employees |
| ------------ | ---------: | -------: | ------: | ------------------: |
| County       |      3,041 |      72% |     28% |               2.46M |
| Municipality |     19,148 |      74% |     26% |               2.43M |
| Township     |     15,939 |      61% |     39% |               0.28M |
| **All**      | **38,128** |  **69%** | **31%** |           **5.17M** |

Join check: we took 400 governments from D1, ordered by a fixed hash of `rowid`. 388 matched a
unit id in `22empid.txt`. The 12 misses were 6 townships and 6 municipalities. This is the same
id that `src_census_finance` (migration 0023) already joins on 99.99% of the time, so the loader
pattern exists.

### State level

- **California: State Controller's Government Compensation in California**
  (`publicpay.ca.gov`, now redirecting to `gcc.sco.ca.gov`).
  - Covers cities, counties, special districts, courts, UC, CSU, community colleges and K-12.
  - Pay is reported **by position, with no names**. The SCO does not collect names.
  - Raw export: zipped CSVs per year and entity type, refreshed every weekday morning.
  - Fields: position title, department, base, overtime, lump-sum and other pay, total wages, and
    retirement and health contributions.
  - **Not machine-verified.** The site answered our fetcher with a 403 bot challenge, so the
    fields and terms above come from the SCO's own pages via web search. Before building, ask
    the SCO for a sanctioned bulk route, or fetch by hand once and record the terms.
  - This is the best title-level source in the country: one state, every local government,
    no names.
- **New York: Authorities Budget Office.** `data.ny.gov` publishes salary files for **local
  authorities, local development corporations and industrial development agencies**. These are
  special-purpose bodies, not general-purpose governments. They carry names.
- **State employees only (not our scope):** Massachusetts CTHRU, New Jersey YourMoney, Missouri,
  Illinois, Vermont and Oregon. Oregon's is the only one without names.
- **Texas, Ohio, Florida, Georgia, Washington:** we found no state-run bulk file of _local_
  salaries. The well-known Texas explorer is run by a newsroom and dropped local governments
  in 2020. Local pay in these states is reachable only through each employer or records
  requests.

### Local open-data portals (Socrata sweep)

[`socrata_scan.py`](socrata_scan.py) queried the Socrata Discovery API with seven payroll terms.
It found 681 datasets and kept those with both a pay column and a title column. Demo domains and
labour-market statistics were dropped. Result: 110 datasets in
[`socrata_payroll_datasets.csv`](socrata_payroll_datasets.csv) (metadata only), of which **44
were updated in 2025–26**.

| Current local file                                                               | Person names | Pseudonymous id | Licence on portal    |
| -------------------------------------------------------------------------------- | :----------: | :-------------: | -------------------- |
| Los Angeles (city)                                                               |     yes      |       yes       | CC BY 4.0            |
| New York City                                                                    |     yes      |        —        | portal terms         |
| Chicago                                                                          |     yes      |        —        | portal terms         |
| Seattle                                                                          |     yes      |        —        | public domain        |
| Cincinnati, Baton Rouge, Bloomington IN, Ramsey Co MN, San Mateo Co CA           |     yes      |      some       | public domain        |
| Richmond CA, Indio CA, Dedham MA, Macoupin Co IL (Tyler "Open Payroll" template) |     yes      |       yes       | none stated          |
| Broome Co NY (on the state portal)                                               |     yes      |        —        | none stated          |
| **San Francisco**                                                                |      no      |       yes       | public domain (PDDL) |
| **Fulton Co GA**                                                                 |      no      |       yes       | CC BY 4.0            |
| **Washoe Co NV**                                                                 |      no      |       yes       | none stated          |
| **Norfolk VA**                                                                   |      no      |        —        | public domain        |
| **Fort Collins CO**                                                              |      no      |        —        | public domain (PDDL) |

Most of these portals refresh payroll **yearly**. A few (Chicago, Norfolk, Cincinnati) refresh
daily from the HR system. Chicago also publishes budget-ordinance **positions and salaries**
every year since 2011. That file has no names, and it shows budgeted positions rather than
people.

- **Missing from this sweep:** portals that are not on Socrata, such as Boston (CKAN, PDDL;
  "Employee Earnings Report") and cities on ArcGIS Hub or their own sites. Many mid-size cities post a
  PDF or spreadsheet on their HR page instead. A sweep of CKAN and ArcGIS Hub would add perhaps
  10–20 large cities.
- **Rough reach of title-level data:** California (all 482 cities and 58 counties) plus about
  30–40 large cities elsewhere. That is under 2% of our governments by count, and an unmeasured
  share of the population (California alone is 12%). Everyone else gets the Census function-level layer only.

## 2. Privacy

- **Pay of public employees is public record in almost every state**, and many governments post
  it with names. That a government published it does not settle whether ODW should republish it.
  Our ruling sets a stricter bar: no private individuals in committed data. Most public
  employees (clerks, officers, librarians) are not public officials in that sense.
- **Risks of carrying per-person rows:** a permanent, searchable copy in a public repository and
  API; joins with other ODW data (police settlements, meetings) that the source never allowed;
  and harassment of named officers and staff. Pseudonymous ids still let anyone follow one person
  across years.
- **Re-identification without names:** in San Francisco FY2025 (43,239 rows), **147 job titles
  have a single holder** and **62% of department × title cells hold fewer than 5 people** (3,345
  rows, 8%). Unique titles such as department heads are effectively named. Even "by title"
  publishing needs suppression.
- **Rule we recommend for the data card:**
  1. Drop name, employee id, hire date, gender, race and age columns at parse time. They never
     reach D1. The raw file stays untouched in R2, as `sources.md` requires.
  2. Publish count, sum and median, plus p25 and p75 when n ≥ 10, per government × department ×
     title. **Suppress any cell with n < 5**, and fold it into an "other titles" row per
     department.
  3. Elected officials' salaries are set by ordinance and are about public officials, so they
     may be shown by office. Los Angeles publishes exactly this ("Salary Rate for Elected
     Officials").
  4. Never join payroll cells to any per-person ODW table.

## 3. What it would take

| Step                                                                                                     | Work                                       | Cost |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---- |
| Census employment loader (`src_census_employment`, one migration, about 350k rows)                       | 1–2 days, same pattern as 0023             | $0   |
| API route plus data card ("payroll by function", imputation flag shown)                                  | 1 day                                      | $0   |
| California SCO title aggregates (about 1,500 entities × years)                                           | 3–4 days, once the bulk route is confirmed | $0   |
| Per-portal adapters (SF, Fort Collins, Norfolk, Fulton, then the named-source cities with names dropped) | about 0.5 day each                         | $0   |
| 2027 Census of Governments refresh                                                                       | reload                                     | $0   |

## Limits

- We did not read the California SCO files directly (bot challenge), so its field list is
  second-hand.
- Licence fields come from portal metadata. "None stated" usually means the portal's general
  terms apply. We did not read each portal's terms page.
- The Socrata search depends on keywords. A dataset titled oddly ("Employee Roster", "HR
  Positions") may be missed.
- Re-identification figures are from one city (San Francisco). Smaller governments will have
  more single-holder titles, not fewer.

## Reproduce

```
python3 -I socrata_scan.py            # metadata only → socrata.json
# Census: download the zip above; 22empst.txt is fixed-width (layout in the zip's Tech Doc)
# SF cell sizes (aggregate SoQL, no rows):
#   https://data.sf.gov/resource/88g8-5mnd.json?$query=SELECT department, job, count(*) AS n
#     WHERE year='2025' AND year_type='Fiscal' GROUP BY department, job
```
