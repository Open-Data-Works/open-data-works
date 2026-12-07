# City and county finances from annual reports: feasibility (2026-12-03)

Research only. No bulk downloads, no accounts, no money spent, nothing written to D1 or R2.
Every request honoured robots.txt and sent our real User-Agent. MSRB EMMA was not fetched.
This builds on two Desk notes from earlier depth probes: `notes/odw-depth-finances` (Census
finance join, budget pages) and `notes/odw-depth-fac` (Federal Audit Clearinghouse match). Their
numbers are quoted here, not re-derived.

## The answer

- **Build on bulk federal files first, not on PDFs.** The Census finance file covers **98.8% of
  our governments (99.8% of population)** with revenue, spending and debt. FAC single audits
  cover **57% by count, 96% by population** (2022-25). Both are public domain and cost about $0
  per government.
- **Annual financial reports on governments' own sites are patchy.** In a seeded sample of 100,
  **28 post a current report (FY2024 or later): 46% of the sample's population.** By band:
  50k+ 13/25, 10-50k 7/25, 2.5-10k 8/25, under 2.5k 0/25. Another 18 post a stale report or an
  index we could not date. 11 have no website.
- **Adopted budgets are easier to find than to confirm.** 30 of 100 post a current budget
  document (FY2026+); only 17 label it adopted or final.
- **Pension liabilities and property tax rates are not in Census.** The best route to per-
  government net pension liability is the audited "schedule of employer allocations" each big
  cost-sharing state plan publishes (one PDF covers thousands of employers). Tax rates come from
  state revenue agencies, state by state.
- **One new blocker:** FAC's bulk-file host `app.fac.gov` has `robots.txt` `Disallow: /`. The
  earlier probe read its CSVs. The sanctioned automated route is `api.fac.gov`, which needs a free
  api.data.gov key (an account). That needs the principal's OK.
- **Census 2022 is already loaded:** `src_census_finance` (migration 0023), snapshot 11161,
  38,411 units, 38,408 joined to governments. Remaining Census work is the 2024 survey into the
  same table (no migration).
- **Recommended pilot:** see the last section. Phase 1 adds Census 2024 now and FAC once the API
  key is OK'd. Phase 2 pilots pensions in 3 states, tax rates in 4 states, and ACFR reading on
  200 governments.

## 1. Seeded sample of 100

- **How drawn.** 25 per population band (50k+, 10-50k, 2.5-10k, under 2.5k) from **all** active
  governments, with or without a website. Ordered by a fixed hash of `rowid` (seed 20261231):

  ```sql
  WITH f AS (SELECT g.id, CASE WHEN g.population>=50000 THEN 'a50k+' WHEN g.population>=10000
      THEN 'b10-50k' WHEN g.population>=2500 THEN 'c2.5-10k' ELSE 'd<2.5k' END band,
      ((g.rowid * 2654435761 + 20261231) % 4294967296) h
    FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id
    WHERE g.is_active = 1),
  r AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY band ORDER BY h) rn FROM f)
  SELECT * FROM r WHERE rn <= 25;
  ```

  The sample spans 37 states. Rows and known budget pages: [`sample.csv`](sample.csv).

- **How read.** [`scan.py`](scan.py) read each homepage, the known budget page, and up to 8
  same-site pages whose link mentions finance, budget, audit, ACFR, transparency or similar
  (339 pages; 1.5 s per host). It recorded links that look like an annual financial report or a
  budget, and any link to a state portal. Raw output: [`scan.json`](scan.json).
- **How classified.** [`classify.py`](classify.py) dates each link from its text and address.
  "Current" means a report for FY2024 or later (audits are due 6-12 months after year end).
  Then **20 hand overrides**: for 20 sites where the scanner found nothing or a false hit, a
  site-restricted web search found the real page. Each override names its source. Results:
  [`sample_results.csv`](sample_results.csv).

### Annual financial report (ACFR, audit or financial statements) on the government's own site

| Band            | Current | Stale | Index, no year | None seen | Bot blocked | No site |
| --------------- | ------: | ----: | -------------: | --------: | ----------: | ------: |
| 50k+            |      13 |     3 |              2 |         4 |           3 |       0 |
| 10-50k          |       7 |     1 |              6 |        11 |           0 |       0 |
| 2.5-10k         |       8 |     2 |              0 |        11 |           1 |       3 |
| under 2.5k      |       0 |     2 |              2 |        12 |           1 |       8 |
| **All**         |  **28** | **8** |         **10** |    **38** |       **5** |  **11** |
| % of sample pop |    46.0 |  12.1 |            5.4 |      27.4 |         8.8 |     0.3 |

- **"None seen" is a floor, not a fact.** Of the 20 misses we searched by hand, 14 did post a
  report (10 current). 30 "none seen" rows were not hand-searched, so the true current rate is
  likely 35-45 of 100, mostly in the larger bands.
- **Stale is common at every size.** Buffalo's own archive stops at FY2017, Ingham County's at
  2022, Oregon City's at FY2022, Wayne Township NJ posts 2022 while its council certifies 2025.
- **11 of 89 sites block our bot outright** (robots.txt or a 403 on the homepage): Rock Hill,
  Avondale, Kendall Co, Ingham Co, Buffalo, Blue Earth Co, Anaheim, West Hartford, Lower Merion,
  Williston, Ignacio. Most are large governments behind CivicPlus/Akamai edges.
- **Report kinds vary by state.** NJ posts regulatory-basis audits, not GAAP ACFRs; NH and MA
  towns put statements inside the annual town report; Ohio villages post cash-basis reports.
  Numbers are not comparable across these without a basis flag.

### Adopted budget on the government's own site

| Band       | Adopted, current | Current, unlabelled | Older or proposed only | None seen | Bot blocked | No site |
| ---------- | ---------------: | ------------------: | ---------------------: | --------: | ----------: | ------: |
| 50k+       |                6 |                   3 |                      5 |         2 |           9 |       0 |
| 10-50k     |                7 |                   4 |                      7 |         7 |           0 |       0 |
| 2.5-10k    |                4 |                   3 |                      6 |         8 |           1 |       3 |
| under 2.5k |                0 |                   3 |                      2 |        11 |           1 |       8 |
| **All**    |           **17** |              **13** |                 **20** |    **28** |      **11** |  **11** |

Budget rows were not hand-searched (the bot-blocked count is higher here because those sites'
ACFR rows were fixed by hand and their budget rows were not). The earlier probe's hand check of
budget documents found 80% right, with "proposed" taken for "adopted" the main error.

## 2. Where else each report lives

| Source                                                                   | What                                                                                                                                             | Coverage                                                                                                                                                                                                       | Access                                                                                                                                                                | Verdict                                                          |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Census finance** (2022 Census of Governments unit file; annual survey) | ~400 item codes: taxes by type, charges, intergovernmental aid, spending by function, debt issued/retired/outstanding, cash                      | 2022: 38,258 govs (98.8%, 99.8% pop); 2024 survey: 6,579 (17%, 78.7% pop). 8,499 fully imputed in 2022                                                                                                         | Bulk zip, www2.census.gov, robots allow; public domain                                                                                                                | **Backbone.** Show the imputed flag and Census's caution         |
| **FAC single audits**                                                    | Audit year, FY end, federal $ spent, findings, material weakness, going concern, link to the audit PDF (which contains the financial statements) | 57% by count, 96% by pop (2022-25, stratified 300); <1k almost none (threshold $1M from FY2025)                                                                                                                | Public domain. **`app.fac.gov` robots `Disallow: /`**; `api.fac.gov` needs a free api.data.gov key                                                                    | **Use via the API**, after the principal OKs creating the key    |
| **State repositories**                                                   | Audit PDFs, filed annual financial reports, sometimes budgets                                                                                    | See [`state_portals.md`](state_portals.md). About 23 of the 37 sampled states hold local audits centrally (14 confirmed by a search result); about 15 publish bulk local financial data (IL, WI, CA confirmed) | Robots open on every host we could read (NY/CA Socrata, TN, VA, PA, CT, NJ, WI, TX, IN); mass.gov and michigan.gov edges block scripted clients. Terms pages not read | **Second wave**, state by state, starting IL, NY, CA, WI, IN     |
| Own site + state archive together                                        | Any route to a current report                                                                                                                    | Own current 28; add search-confirmed state archives: 44 of 100; add unconfirmed state archives: up to 70                                                                                                       | as above                                                                                                                                                              | The ceiling without FAC                                          |
| **MSRB EMMA**                                                            | Continuing-disclosure ACFRs for bond issuers                                                                                                     | Issuers only                                                                                                                                                                                                   | Terms bar scraping and crawling; bulk is a paid subscription; robots.txt returns 403 to us                                                                            | **Do not use** (ruling odw-robots-vendor-portals). Link out only |
| OpenGov / ClearGov transparency sites                                    | Budget explorers                                                                                                                                 | 41 links seen in the sample (24 ClearGov, 17 OpenGov)                                                                                                                                                          | Vendor terms; not checked                                                                                                                                             | Link only, as with other vendor portals                          |

## 3. Pension liabilities

- **Not in Census finance or FAC data.** Census's Annual Survey of Public Pensions reports per
  _pension system_ (assets, contributions, benefits), not each employer's liability. Public Plans
  Data (Boston College CRR) covers ~250 large plans at plan level, 2001-2025, free download.
  Useful context, not per government.
- **Per-government net pension liability (GASB 68) is published by the plans themselves.** Each
  cost-sharing plan issues an audited "Schedule of Employer Allocations and Pension Amounts by
  Employer": one PDF lists every participating employer's proportionate share, net pension
  liability, deferred flows and pension expense. Found for NYSLRS (ERS and PFRS, 2021-2026),
  Ohio OPERS (via the Ohio Auditor of State, 2016-2024), Minnesota PERA (2025), Florida FRS (via
  the Auditor General), CalPERS public agencies (2023-2025), Indiana INPRS PERF, Georgia ERS,
  Oklahoma OPERS and Alabama RSA. Robots allow the NYSLRS, MN PERA and CalPERS files.
- **Agent multiple-employer plans** (IMRF in Illinois, MERS in Michigan, TMRS in Texas, LAGERS in
  Missouri) issue a separate GASB 68 report per employer instead. That is one file per
  government, so a per-state crawl, not one table.
- **Work:** PDF table extraction plus name matching to our directory (employer names are close to
  Census names, with unit numbers). Governments with their own single-employer plans (most big
  cities) report the liability only in their ACFR.

## 4. Property tax rates

- **No national open source.** Census has property-tax _revenue_ (item T01), not rates or taxable
  value. The Lincoln Institute 50-State Property Tax Comparison covers ~125 cities (75 large plus
  a rural one per state) as a PDF; no data file or reuse licence found.
- **States publish rates through revenue agencies.** Confirmed by a search result: Texas
  Comptroller (annual spreadsheets of every city, county, school and special-district rate),
  Wisconsin DOR (town/village/city tax bulletin), Kansas (county levy sheets), Vermont (tax rates
  by town), Oregon DOR (property tax statistics), Arizona ADOR (PDF abstract), Minnesota (partly).
  Others (MA DLS Databank, NJ, CT, IN DLGF, NH DRA, OH) are leads not yet checked.
- **Rates are not comparable as-is:** mills vs percent, assessment ratios differ, and a
  resident's bill stacks county, city, school and special districts. Store the government's own
  levy rate with its tax year and basis; leave "effective rate" for later.

## 5. Proposed schema (new tables need a migration; principal approval)

Follows the sources rule: every file raw in R2, one `source_snapshots` row, shaped rows carry
`snapshot_id`.

```
src_census_finance   EXISTS (migration 0023): one row per unit per snapshot, ~19 headline
                     totals in $ thousands, imputed flag. Census 2024 goes into it as a new snapshot.
src_fac_audits       snapshot_id, report_id, government_id, audit_year, fy_end, accepted_date,
                     total_federal_expended, gaap_results, material_weakness, going_concern,
                     findings_count, repeat_findings, is_public   -- never contact columns
finance_documents    government_id, doc_kind (acfr | audit | single_audit | town_report |
                     budget_adopted | budget_proposed | state_filing | pension_schedule),
                     fiscal_year, fy_end, url, host_kind (own | state | fac | plan), found_on_url,
                     evidence_r2_key, verdict (pending | confirmed | rejected), verified_at
finance_facts        government_id, fiscal_year, metric, value, unit, basis (census | gaap |
                     regulatory | cash), source_kind, snapshot_id, document_id, page_ref, quote,
                     verdict
```

`metric` is a registry in core with a completeness test (golden path): `total_revenue`,
`taxes_total`, `property_tax_revenue`, `total_expenditure`, `debt_outstanding`,
`net_pension_liability`, `pension_plan`, `property_tax_rate` (with `tax_year`, `rate_unit`),
`general_fund_balance`. A government page shows the Census row by default and a document-based
fact only when it is verified, with the basis shown.

## 6. Recommended pilot

1. **Phase 1, all 38,736 governments, no PDFs.** Census 2022 is loaded. Add the 2024 survey as
   a new `census_finance_2024` snapshot in the existing table (about 1 builder day, no
   migration). Add FAC via the API once the key is OK'd (new `src_fac_audits` table). Show revenue, spending, debt, latest
   audit year with link, and audit flags. Coverage: ~99% Census, ~57% count / 96% pop FAC.
2. **Phase 2a, pensions in 3 states.** Parse the NYSLRS, Ohio OPERS and MN PERA employer
   schedules (one PDF each per year), match employers to our governments, hand-check 50 rows.
   Expected: most counties, cities, villages and towns in those states (not yet counted).
3. **Phase 2b, tax rates in 4 states.** Texas, Wisconsin, Kansas and Vermont files. Hand-check
   40 rows against the government's own levy ordinance.
4. **Phase 2c, ACFR reading on 200 governments** (50 per band, from Phase 1's FAC links plus
   own-site reports). Read 6 numbers per report (net position, general fund balance, long-term
   debt, net pension liability, property tax revenue, total revenue), hand-check 100 rows,
   publish only if 95% or better. Small towns will mostly lack a report; record that as a fact.

Phase 1 alone answers "how much does my town take in, spend and owe, and did its audit flag
problems" for nearly every government. Phase 2 adds the two numbers Census lacks.

## What I could not verify

- The 30 unchecked "none seen" sites and the budget rows were not hand-searched.
- State portal rows marked M in [`state_portals.md`](state_portals.md) come from memory, not a
  page seen today; terms-of-use pages were not read for any state.
- Pension schedules were found by search; no file was opened, so employer counts and formats
  are not confirmed.
- FAC coverage numbers come from the 2026-12-02 probe, which read the CSV from a host whose
  robots.txt disallows all agents. The numbers stand; the access route changes.

## Sources

- Census finance datasets: https://www.census.gov/data/datasets/2024/econ/local/public-use-datasets.html
- Census ASPP: https://www.census.gov/programs-surveys/aspp/about.html
- FAC data and API: https://www.fac.gov/data/ , https://www.fac.gov/api/ ; robots: https://app.fac.gov/robots.txt
- EMMA terms: https://www.msrb.org/node/13517
- Public Plans Data: https://publicplansdata.org/public-plans-database/download-full-data-set/
- NYSLRS schedules: https://www.osc.ny.gov/files/retirement/resources/pdf/schedules-emp-allocations-pen-amounts-2026.pdf
- Ohio OPERS schedules: https://ohioauditor.gov/AuditSearch/Reports/2025/OPERS_2024-Franklin_GASB_68_75_FINAL.pdf
- MN PERA: https://www.mnpera.org/sites/default/files/2025-gasb-68-audit-opinion.pdf
- CalPERS public agency schedules: https://www.calpers.ca.gov/documents/gasb-68-public-agency-schedules-2025/download
- Florida FRS schedules (Auditor General): https://FLAuditor.gov/pages/pdf_files/2024-109.pdf
- Indiana PERF allocation report: https://www.in.gov/inprs/files/2025PERFGASB68AllocationReport.pdf
- Lincoln Institute 2025 study: https://www.lincolninst.edu/publications/other/50-state-property-tax-comparison-study-2025/
- Texas Comptroller tax rates: https://comptroller.texas.gov/taxes/property-tax/rates
- State portal links: [`state_portals.md`](state_portals.md)
