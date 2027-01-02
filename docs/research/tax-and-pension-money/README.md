# How property tax is split, and how pension money is invested: what sources exist

A read-only survey, 2026-12-24. **Nothing was loaded.** It asks which public files say, by government or by plan, where
property tax goes and what pension money is invested in. Any load needs the principal's OK first.

"Join" is a quick name match on one file or a sample, not a checked match. "None stated" means we found no licence.

**Corrected the same day:** Indiana's site has terms that limit republication, which we had not read; and Census's pension survey
did ask for kinds of investment until 2016.

## Short answer

- **Property tax:** Indiana's file gives every unit's levy by fund, but the state's terms limit reuse, so it stays out unless
  the state gives permission. Much is already in the state files behind the property tax card (`state_property_tax_rows`).
- **Pensions:** the Census survey of public pensions covers the most local plans, but many of its figures are
  estimates. Only reported values should be shown.
- **What a plan is invested in, by type of asset:** for recent years this is in one source we found, and its terms do not allow our
  use. The Census survey has it for years up to 2016.

## How property tax is split

| Source                                             | Covers                                                                  | Years seen | What it splits                                                                                                              | Licence       | Join                                   |
| -------------------------------------------------- | ----------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------- |
| Files behind the property tax card                 | NY, TX, IA, CT, MN                                                      | 2 to 14    | TX: operations and debt. IA: general, benefits, other. NY: town and its districts. MN: 329 school and 266 special districts | see that card | done                                   |
| Indiana, certified levy by fund, one file a year   | all 2,586 units: counties, cities, townships, schools, libraries, other | 2022-2026  | 178 funds. Debt service is about $2.2 billion of $11.7 billion                                                              | limits reuse  | 1,633 of 1,680 general governments     |
| Washington, Department of Revenue, Tables 9 and 30 | counties, cities, junior and school districts                           | 2025       | regular, bond and special levies; schools: enrichment, capital, bond                                                        | none stated   | about 98% of 366 county and city rows  |
| Census finance, one row per unit                   | every type; 20,204 units with property tax                              | 2023       | tax by type of government. Not operations and debt                                                                          | public domain | Census ids                             |
| Illinois, Department of Revenue, Table 27          | every taxing district, by fund (from its description)                   | 2017       | levy, rate and maximum by fund                                                                                              | not confirmed | page gave a 404; newer files not found |

No source gives one place's whole tax bill. Adding up town, county and school needs to know which districts cover a
place. Indiana's files of rates by district and unit may do that. We have not opened them, and the same terms apply.

## How pension money is invested

| Source                                    | Covers                                                 | Years seen                               | Asset mix                                    | Returns                       | Costs               | Licence             | Join                                           |
| ----------------------------------------- | ------------------------------------------------------ | ---------------------------------------- | -------------------------------------------- | ----------------------------- | ------------------- | ------------------- | ---------------------------------------------- |
| Census survey of public pensions, by plan | 1,949 systems, 1,499 of counties, cities and townships | 1993-2025; 2017 and 2022 are full counts | cash and long-term; by type of asset to 2016 | discount rate and actual      | investment expenses | public domain       | nearly all, by Census's lists of plans to 2019 |
| Public Plans Database, Boston College     | 253 large plans: 138 state, 106 city or county         | 2023, 2024                               | yes, by type of asset                        | assumed and actual            | investment expenses | non-commercial only | not measured                                   |
| California State Controller               | returns: 94 systems; income and costs: 131             | 2017-2024                                | no                                           | actual, over 1, 3 and 5 years | investment expenses | public domain       | not measured                                   |
| Connecticut, behind the pension card      | local plans                                            | 2020-2023                                | no                                           | assumed and actual            | no                  | public              | done                                           |
| Pennsylvania, behind the pension card     | local plans                                            | 2019, 2021, 2023                         | no                                           | no                            | no                  | none stated         | done                                           |
| Illinois Department of Insurance          | downstate police and fire funds                        | not checked                              | one fund at a time                           | in reports                    | in reports          | not checked         | no bulk file seen                              |

Massachusetts and Michigan sites refused us before, so we did not ask them.

## Two warnings

1. **Many Census pension figures are not the plan's own.** For local systems in 2025, 66% of discount rates, 63% of returns, 57% of
   investment expenses and 29% of total holdings are missing or filled in by Census. The two rates are only ever missing; amounts can be
   estimates. The file flags each one.
2. **The Public Plans Database allows non-commercial use only.** Our files are open for any use, so it stays out (chief's
   ruling, 2026-12-24).

**Not found:** a bulk file that names the investment managers of small local plans. That is in each plan's own report.

## Next

The principal approved three loads on 2026-12-24. Indiana stopped at its terms. The Census pension survey (reported values only)
and California's returns and costs go on.

## Pages

- Indiana: <https://www.in.gov/dlgf/reports-and-data/reports>; terms: <https://www.in.gov/core/terms_of_use.html>
- Washington: <https://dor.wa.gov/about/statistics-reports/data-statistics/property-tax-statistics/property-tax-statistics-2025>
- Census pensions: <https://www.census.gov/data/datasets/2025/econ/aspp/aspp-historical-datasets.html>
- Census finance: <https://www.census.gov/data/datasets/2023/econ/local/public-use-datasets.html>
- Public Plans Database: <https://publicplansdata.org/public-plans-database/download-full-data-set/>
- California: <https://bythenumbers.sco.ca.gov>
- Illinois: <https://insurance.illinois.gov/Applications/Pension/PensionDataPortal.aspx>
