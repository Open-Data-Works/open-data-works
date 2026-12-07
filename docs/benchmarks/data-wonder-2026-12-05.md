# Data-wonder index — 2026-12-05

How many distinct kinds of rare fact our data holds (task odw-data-wonder-index). Computed by
`projects/gap-map/scripts/data-wonder.mjs` from core's `WONDER_QUERIES` (read-only, on the
live `civic-directory` D1); definitions in `projects/gap-map/core/src/data-wonder.ts`. No LLM
judgment anywhere in the score.

| Number                                                                    | Value      |
| ------------------------------------------------------------------------- | ---------- |
| **Index** (effective number of distinct families, exp of Shannon entropy) | **10.43**  |
| Families with a qualifying fact                                           | 17 of 21   |
| Qualifying facts (rarer than 1 in 1,000)                                  | 2,794      |
| Rows the statements can read (current snapshots, live agenda items)       | 1,382,990  |
| **Qualifying facts per 100k rows**                                        | **202.03** |

## Families

| Family                                                                                                                 | Shape                | Facts | Share | Rows scored | Peer groups | Most extreme example                         | Its rarity       |
| ---------------------------------------------------------------------------------------------------------------------- | -------------------- | ----: | ----: | ----------: | ----------: | -------------------------------------------- | ---------------- |
| Payroll per resident far from same-size places <br>`src_census_employment.ft_payroll`                                  | per_resident_outlier |   395 | 14.1% |      25,630 |         144 | TOWN OF SOUTHBURY (CT)                       | < 1 in 1 billion |
| Spending per resident far from same-size places in the state <br>`src_census_finance.total_expenditure`                | per_resident_outlier |   394 | 14.1% |      30,162 |         154 | TOWN OF ROYALSTON (MA)                       | < 1 in 1 billion |
| Full-time staff per resident far from same-size places <br>`src_census_employment.ft_employees`                        | per_resident_outlier |   392 | 14.0% |      26,102 |         144 | TOWN OF SOUTHBURY (CT)                       | < 1 in 1 billion |
| Property tax change between survey years, far from peers <br>`src_census_finance.property_tax`                         | change_over_time     |   331 | 11.8% |       4,685 |          77 | TOWN OF ENFIELD (CT)                         | < 1 in 1 billion |
| An odd agenda item <br>`agenda_items.title`                                                                            | text_oddity          |   298 | 10.7% |     575,518 |          27 | zipline                                      | 1 in 575,518     |
| Debt change between survey years, far from peers <br>`src_census_finance.long_term_debt_outstanding`                   | change_over_time     |   275 |  9.8% |       4,202 |          74 | CITY OF EASTON (PA)                          | < 1 in 1 billion |
| Property tax per resident far from same-size places in the state <br>`src_census_finance.property_tax`                 | per_resident_outlier |   262 |  9.4% |      30,162 |         149 | COUNTY OF BARNSTABLE (MA)                    | < 1 in 1 billion |
| Debt per resident far from same-size places in the state <br>`src_census_finance.long_term_debt_outstanding`           | per_resident_outlier |   189 |  6.8% |      30,162 |         138 | COUNTY OF STEARNS (MN)                       | < 1 in 1 billion |
| A roll call with a rare tally <br>`agenda_item_votes.vote`                                                             | vote_split           |    59 |  2.1% |      97,172 |          23 | 1 to 2                                       | 1 in 1,867       |
| Two same-size towns, far apart on staff per resident <br>`src_census_employment.ft_employees`                          | pair_contrast        |    56 |  2.0% |      26,102 |         144 | TOWN OF NEW CANAAN vs TOWN OF SOUTHBURY (CT) | < 1 in 1 billion |
| Lead level far from same-size systems <br>`src_epa_water_systems.lead_90th_mg_l`                                       | per_resident_outlier |    48 |  1.7% |       8,715 |          82 | Richmond (MN)                                | 1 in 37,668,718  |
| Homes permitted per resident far from same-size places <br>`src_census_bps.units`                                      | per_resident_outlier |    37 |  1.3% |      14,079 |         102 | TOWN OF TUXEDO (NY)                          | 1 in 496,777     |
| Two same-size towns, far apart on debt per resident <br>`src_census_finance.long_term_debt_outstanding`                | pair_contrast        |    33 |  1.2% |      30,162 |         138 | CITY OF QUINCY vs COUNTY OF BARNSTABLE (MA)  | < 1 in 1 billion |
| Water health violations far from same-size systems (systems with any) <br>`src_epa_water_systems.health_violations_5y` | per_resident_outlier |    13 |  0.5% |      13,144 |           7 | HOMINY (OK)                                  | < 1 in 1 billion |
| Most staff per resident in the state <br>`src_census_employment.ft_employees`                                          | rank                 |     5 |  0.2% |      14,993 |          51 | CITY OF PHILADELPHIA (PA)                    | 1 in 1,221       |
| Most debt per resident in the state <br>`src_census_finance.long_term_debt_outstanding`                                | rank                 |     5 |  0.2% |      17,441 |          51 | CITY OF LANCASTER (PA)                       | 1 in 1,776       |
| Most homes permitted in the state <br>`src_census_bps.units`                                                           | rank                 |     2 |  0.1% |      14,079 |          50 | CITY OF PHILADELPHIA (PA)                    | 1 in 1,817       |
| Only N governments put it on an agenda <br>`agenda_items.title`                                                        | unique_occurrence    |     0 |  0.0% |     575,518 |          27 | eclipse                                      | 1 in 561         |
| State share of systems with a health violation <br>`src_epa_water_systems.health_violations_5y`                        | rank                 |     0 |  0.0% |          49 |           1 | OK (US)                                      | 1 in 49          |
| Highest lead level in the state <br>`src_epa_water_systems.lead_90th_mg_l`                                             | rank                 |     0 |  0.0% |       8,715 |          48 | HIGHWOOD (IL)                                | 1 in 522         |
| Opioid settlement money paid, by state <br>`src_opioid_state_payments.total_paid_cents`                                | rank                 |     0 |  0.0% |          51 |           1 | California (US)                              | 1 in 51          |

## What would raise the index most (data we do not have)

Each candidate's expected qualifying facts = its source's rows x the qualifying rate of our
measured families of the same shape (of all families when no family of that shape qualifies
today). A family that would take a dominant share lowers the index. Index now 10.43.

|   # | Family                                                                          | Source                                                      |    Rows | Expected facts | Index with it |  Gain |
| --: | ------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------: | -------------: | ------------: | ----: |
|   1 | Turnout change between elections, far from peers (change_over_time)             | MIT Election Data + Science Lab, county returns             |   3,100 |            211 |         11.40 | +0.98 |
|   2 | Reported crimes per resident far from same-size places (per_resident_outlier)   | FBI Crime Data Explorer (NIBRS/UCR), by agency              |  18,000 |            175 |         11.36 | +0.93 |
|   3 | An odd moment in meeting minutes (not just agenda titles) (text_oddity)         | Minutes documents already linked from our meetings rows     | 200,000 |            104 |         11.19 | +0.76 |
|   4 | Unfunded pension liability per resident (per_resident_outlier)                  | Census Annual Survey of Public Pensions, local plans        |   5,000 |             49 |         10.92 | +0.50 |
|   5 | Two same-size school districts, far apart on spending per pupil (pair_contrast) | NCES School District Finance Survey (F-33)                  |  13,000 |             21 |         10.71 | +0.28 |
|   6 | Only N counties declared this kind of disaster (unique_occurrence)              | OpenFEMA disaster declarations, by county                   |   3,200 |              6 |         10.53 | +0.11 |
|   7 | Rent change over five years, far from same-size places (change_over_time)       | Census ACS 5-year estimates, places and county subdivisions |  29,000 |          1,977 |          7.78 | −2.65 |

## Definitions

- **Family** = (table, field, comparison shape). Each per-resident measure is one family
  whatever the place; every odd agenda item is one family.
- **Peers** = same state and size band (1,000+ residents, bands at 2,500, 10,000, 50,000, 250,000; water systems by people served), at least 20 of them.
- **Outlier / change over time**: robust z of ln(value) (median, 1.4826 x MAD), two-sided normal tail (far above and far below both count); qualifies above |z| = 3.2905. Zeros are skipped (no log). Why a normal tail and not the raw percentile: a peer group of 20 to 1,000 cannot show a 1-in-1,000 percentile, so the tail extrapolates it.
- **Pair contrast**: the most distant pair in each peer group: tail of z_hi - z_lo over N(0, 2) (bounded by the Mills ratio) times the n(n-1)/2 pairs searched; one per group.
- **Rank**: rank / peers in the state, not the size band (a band never has the 1,000 peers a 1-in-1,000 rank needs); national for state-level tables. Ties break by id.
- **Unique occurrence**: governments with the agenda term / governments whose agendas we read (the brief's 1/count read as a share, so it qualifies only once more than 1,000 governments' agendas are read).
- **Text oddity**: items with the term / agenda items read; one fact per (term, government).
- **Vote split**: roll calls with that exact tally / roll calls with as many voters; one fact per (government, tally).
- **Facts per 100k rows**: qualifying facts / rows the statements can read x 100,000 (old snapshots and superseded agenda items left out, so a refresh alone does not move it).

## Caveats

- Rarity is mechanical: it does not check that a figure is right. A reporting gap is rare too
  (the most extreme examples above are worth a hand check before anyone repeats them).
- Real local-government data has heavier tails than a normal curve, and a MAD from 20 to 50
  peers is noisy, so outlier families qualify more facts than 1 in 1,000 of their rows. On
  clean simulated peers, outliers qualify about 0.8% at 20 peers and 0.1% at 400; pair
  contrasts about 4% of groups at 20 peers and 0.5% at 400 (the range uses both noisy ends).
- The candidate list (what would raise the index) is a human choice; its expected facts multiply each
  source's unit count by a rate measured per government, so treat the ranking as rough.
