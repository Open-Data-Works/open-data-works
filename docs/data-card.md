# Data card: Open Data Works directory of U.S. local government websites

Updated **2026-12-07**. Layer 1 counts are those of the v1 export
([`release/v1/manifest-v1.json`](../release/v1/manifest-v1.json), 2026-12-07T05:29Z); population
shares and layer 2 figures are from the live database the same day. Accuracy, measured on seeded
random samples: [`release/v1/TRUST.md`](../release/v1/TRUST.md).

## What it is

For every general-purpose U.S. government in the 2022 Census of Governments — **38,736**
counties, municipalities and townships — the directory records:

1. **Layer 1, official website:** the government's official website URL, with the source that
   proposed it, the verification verdict and the evidence.
2. **Layer 2, civic essentials:** where meetings, budget, ordinances, elections, permits, public
   records and notices live on that website, each traced to a stored page.

Identifier: the Census government id (PID6). Licenses (`DATA-LICENSE.md`): website list CC0 1.0, all other data CC BY 4.0 (source
attributions travel with it), code Apache-2.0 (`LICENSE`).

## Coverage

### Layer 1: websites (38,627 active governments)

The Census list has 38,736 governments; 109 have since been dissolved or merged and are kept as
inactive.

| Status                                          | Governments | Share |
| ----------------------------------------------- | ----------: | ----: |
| Website found                                   |      25,279 | 65.4% |
| Confirmed none (no official site published)     |       4,136 | 10.7% |
| None found (searched, not found)                |       8,627 | 22.3% |
| Unresolved (not yet searched or still checking) |         585 |  1.5% |

|                                   | By count | By population |
| --------------------------------- | -------: | ------------: |
| Found                             |    65.4% |         97.9% |
| Resolved (found + confirmed none) |    76.2% |         99.2% |

Population is each government's own population summed (a city's residents also count in their
county). Weakest segment: townships (45.7% found; counties 96.0%, municipalities 77.1%). Roadmap
milestones are 85% by count, then 90, 95, 97, 99 and 100%, by count and by population.

### Layer 2: civic essentials

Share of the governments with a found website (25,280 on 2026-12-07) that have a confirmed
location, by category:

| Category   | By count | By population |
| ---------- | -------: | ------------: |
| Meetings   |    67.8% |         78.5% |
| Notices    |    57.7% |         73.0% |
| Ordinances |    57.6% |         65.2% |
| Permits    |    54.0% |         72.1% |
| Elections  |    47.8% |         63.2% |
| Budget     |    43.7% |         70.0% |
| Records    |    32.9% |         68.1% |

Proposed locations: confirmed 91,850 · rejected 13,841 · unreadable 11,679.

### Meetings index (v1 export)

301,296 platform meetings (2,343 governments), 3,955 meetings read from governments' own pages
(1,436 governments), 459,736 agenda items (550 governments) and 795,468 roll-call votes (352
governments). Files, columns and gates: [`release/v1/`](../release/v1/README.md).

An agenda item's `outcome` is the result of the recorded motion, not of the item: a motion to deny
that passes is `passed`. Read it with `action` and `outcome_reading`, which marks such items from the
action's wording. In the file built 2026-12-23 they were 2,635 of the 139,000 `passed` items
([check](audits/agenda-outcome-2026-12-23/README.md)). Where the platform gives no clear result we read one ourselves, and
`outcome_from` says so: from the action's words (`action`: 10,987 items on 2026-12-23, Legistar) or from
the votes (`vote`: 359, CivicClerk).

`agenda_check` says whether an item was found on the agenda its government published: `matched`,
`not_matched`, `not_checked` or `not_needed` (Legistar and eScribe). Before this column the file
held only items of meetings that matched as a whole. In a seeded check of items added with it, 68 of
68 `matched`, 29 of 32 `not_matched` and 59 of 60 `not_checked` were on the printed agenda
([check](audits/agenda-check-label-2026-12-23.md)).

`read_from_pdf` items come from AgendaCenter agenda PDFs, read by our own rules. They are the items we
could read; the agenda may list more, and a meeting with none can still have an agenda. In a blind
check, 99 of 100 items were right and 48 of 50 agendas missed no item of business
([check](audits/agendacenter-rules-2026-12-23/README.md)). Of the first 456 agendas we read, we found 4
that were a list of the meeting's files, not its agenda. We now refuse such lists.

## Document links

From the 2026-12-25 build, the nightly files have two tables of links: the documents and recordings a
meeting platform lists for a published meeting (`odw-meeting-documents`), and the files it attaches
to a published agenda item (`odw-item-attachments`). Names and links are as the platform gives them, and a file's name can contain a person's name;
we have not opened every link. An attachment has an empty link when the platform names the file and
gives none, or gives one that is not a web address. Row counts are in each build's `manifest.json`.

## Whole dataset files: jobs, permits, water, opioid money

From the 2026-12-25 build, four more nightly files hold a dataset each: `odw-jobs`, `odw-permits`,
`odw-water` and `odw-opioid-payments`. They keep rows we could not match to a government, with an
empty `government_id`, so no total is short because of our matching. Three
files need care before adding rows up: jobs has a total row per unit (`function_code` 000), permits
has county rows that already include their places, and opioid payments has `projected` rows, which are
not money received. In permits, an area outside any city or town is linked to its county. In water, an
empty `government_id` does not mean that no government owns the system. Names are as the source
publishes them, and the name of a privately owned water system can be a person's. Only finished loads
are exported, and only the newest load of each source file. The dictionary inside each zip says how to
read the columns and quotes the Census Bureau's cautions.

## Government finances (Census of Governments 2022, Annual Survey 2024)

Revenue, spending and debt for each county, city and township, from the U.S. Census Bureau's
2022 State and Local Government Finances individual unit file
(<https://www2.census.gov/programs-surveys/gov-finances/tables/2022/2022_Individual_Unit_File.zip>,
sha256 `c8de889f6b3320d3be347e3880607346d6440eda82705b26db2fa410fe6e83a5`). The file is stored
raw in R2 and registered in `source_snapshots` (source `census_finance_2022`); its rows are
shaped into `src_census_finance`.

- **Join:** a finance unit is linked to a directory government only when its Census unit id
  (PID6), FIPS state and type (county, city, township) all match. A dry run of the parser on the
  file finds 38,411 county, city and township units (38,265 with figures). The live join rate,
  by count and by population, is reported by `GET /admin/census-finance/status` after each load.
- **Fiscal year:** the survey year is not the fiscal year. A survey year covers fiscal years that
  ended from July 1 of the year before through June 30 of the survey year ([Census
  methodology](https://www2.census.gov/programs-surveys/gov-finances/tables/2022/2022_methodology.pdf)).
  So a December year in survey year 2024 ended on December 31, 2023. `data_year` is the survey
  year and `fiscal_year_end` the month and day as published; the government page shows the date
  worked out from both (`fiscalYearEnded` in `core/src/census-finance.ts`).
- **A 0 is not a zero:** Census leaves out items it has no amount for, and a total with no lines is
  stored as 0. It may be zero or missing: 308 units in the 2024 file and 1,661 in the 2022 file have
  interest but no debt. The government page says "Not listed", and the bulk file leaves the cell
  empty. **Known issue, fixed from the 2026-12-24 build:** finance files built before that date show
  0 there, in 43,852 of 44,992 rows; do not read those as zero dollars. The few amounts Census
  itself lists as 0 are empty too.
- **Figures:** amounts in thousands of dollars. Totals (total and
  general revenue, taxes, property tax, general sales tax, charges, intergovernmental revenue,
  utility revenue, total expenditure, current operations, capital outlay, interest on debt,
  intergovernmental expenditure, debt outstanding, long-term debt outstanding, issued and
  retired) are sums of Census item codes; the code groups are `FINANCE_MEASURES` in
  `projects/gap-map/core/src/census-finance.ts`. As in Census's 2022 Table 1, total revenue and
  total expenditure leave out insurance trust (pension and unemployment) flows.
- **Imputed:** Census imputes figures for governments that did not respond. `imputed` is set
  when every figure of a unit is imputed (8,314 units in the file); `reported_item_count = 0`
  marks the wider set with no figure reported by the government itself (8,499 units, some of
  them from analyst corrections or alternative sources). Show the flag with the numbers.
- **2024 survey:** the 2024 Annual Survey of State and Local Government Finances individual unit
  file
  (<https://www2.census.gov/programs-surveys/gov-finances/tables/2024/2024_Individual_Unit_Files.zip>,
  sha256 `0967c4d30466593796acb26f2b30c1afb37b5b9a5de43766dc65e4ccc95bd89a`, source
  `census_finance_2024`) is a second snapshot in the same table. It is a sample, not a census:
  6,592 county, city and township units (6,590 with figures, 1,319 fully imputed); a dry run
  against the directory expects 6,584 to join (8 are units added after the 2022 Government Units
  listing). Same record layout and the same Census caution as 2022. Each government shows its
  latest year with figures: 2024 where surveyed, otherwise 2022. Years are separate surveys, so
  the caution below applies doubly to comparing one unit across years.
- **License:** U.S. government work, public domain. Cite the U.S. Census Bureau as the source of
  the original data.

**Census caution.** The Census Bureau asks that these statements travel with any release of the
unit data (from "2022 State and Local Finance Public Use Files Disclaimer", in the source zip):

> The individual unit data are edited by analysts solely with the purpose of creating the most
> accurate estimate at the state and type of government level, and should not be viewed as an
> accurate time series for any individual unit. The units in the attached file should be viewed
> only as inputs that were used to create the estimates.
>
> - Because the Census Bureau has not reviewed the individual unit data as separate time
>   series, caution must be exercised in their use and interpretation.
> - Data users who create their own estimates using data from these files should cite the
>   Census Bureau as the source of the original data only. The Census Bureau has not
>   sanctioned, conducted, or reviewed any analysis using these estimates. Conclusions drawn
>   from any analysis of this data are the sole responsibility of the performing party.
> - These data may contain high levels of non-sampling error. Non-sampling error can be
>   attributed to many sources: errors in coverage of the universe of governments, nonresponse,
>   differences in the interpretation of questions, mistakes in the recording and coding of
>   data, and other errors in collection, processing, and tabulation of the data. Although no
>   direct measures of non-sampling error are available, steps have been taken in all survey
>   processes to minimize their influence.

## Government employment and payroll (Census of Governments 2022)

Headcount and March payroll by function (police, fire, highways, utilities, …) for each county,
city and township, from the U.S. Census Bureau's 2022 Census of Governments employment
individual unit files
(<https://www2.census.gov/programs-surveys/apes/datasets/2022/2022%20COG-E%20Individual%20Unit%20Files.zip>,
sha256 `62e45fd10ff24392d0fd15cd33f27576962091840afbb9e114b2e3bc9afc362a`). The file is stored
raw in R2 and registered in `source_snapshots` (source `census_employment_2022`); its rows are
shaped into `src_census_employment`, one row per government and function code (`000` is the
government's total).

- **Aggregates only.** The file counts jobs and dollars per government and function. It has no
  names and no per-person rows, and none are loaded.
- **Figures:** full-time and part-time employees, and full-time and part-time payroll in whole
  dollars for March 2022 (a 31-day month). Twelve times March is an estimate of annual payroll,
  not a published figure.
- **Join:** a unit is linked to a directory government only when its new Census unit id (PID6)
  equals `governments.id` and its 14-character legacy unit id equals `governments.census_gid`.
  A dry run of the parser on the file finds 250,052 rows for 38,128 governments (3,041
  counties, 19,148 municipalities, 15,939 townships) in 31 function codes; against the directory
  38,074 join. Of the 54 that do not, 50 are not in the directory and 4 have a PID6 whose
  directory government carries another legacy id (Census changed the unit's type). The live
  join rate is reported by `GET /admin/census-employment/status` after each load.
- **Reported or imputed:** every value carries Census's data flag. `EMPLOYMENT_FLAGS` in
  `projects/gap-map/core/src/census-employment.ts` maps each flag in the technical documentation
  to reported (C, K, R, T, U, V, Z) or imputed (A, B, D, G, J, P, Q, X). Some values have a
  blank flag (0.4% of government totals); the documentation does not define it, so these are
  counted as unflagged, neither reported nor imputed. For full-time employees in the government
  totals: 68.6% reported, 31.0% imputed. Show the flag with the numbers.
- **License:** U.S. government work, public domain. Cite the U.S. Census Bureau as the source of
  the original data.

**Census disclaimer.** From "2022 COG-E Individual Unit File Disclaimer.pdf", in the source zip:

> The individual unit data are reviewed and edited by the U.S. Census Bureau solely with the
> purpose of creating the most accurate estimates at the state and type of government level,
> and should not be viewed as an accurate time series for any individual unit.
>
> If these data are released to others, you may cite the U.S. Census Bureau as the source of
> the original data only; however, the following reliability and cautionary statements should
> be included with the release:
>
> - The Census Bureau has not reviewed the individual unit data as separate time series,
>   therefore caution must be exercised in their use and interpretation.
> - Data users who create their own estimates using data from these individual unit files
>   should cite the U.S. Census Bureau as the source of the original data only. The Census
>   Bureau has not sanctioned, conducted, or reviewed any analysis using these estimates.
>   Conclusions drawn from any analysis of this data are the sole responsibility of the
>   performing party.
> - Although every effort is made in all phases of collection, processing, and
>   tabulation/estimation to minimize errors, the sample data are subject to non-sampling
>   errors (such as inability to obtain data for every variable from all units in the sample,
>   inaccuracies in classification, response errors, misinterpretation of questions, mistakes
>   in keying and coding, and coverage errors). These same errors may be evident in census
>   collections and may affect the Census of Governments data (years ending in a ‘2’ or ‘7’),
>   which are used to adjust the sample during the estimation phase and used in the imputation
>   process.
> - A discussion of the methodology and processing used for the Survey of Public Employment &
>   Payroll can be found at:
>   https://www.census.gov/programs-surveys/apes/technical-documentation/methodology.html
> - Tables explaining the contents of the text-based files and the excel worksheet are
>   contained in the individual unit file technical documentation (2022 COG-E Individual Unit
>   File Tech Doc.pdf).
> - The Census Bureau recommends that any results based on these data should include
>   cautionary statement concerning the data limitations and the potential influences of
>   sampling and non-sampling errors, as noted above.

## Method

1. **Raw first.** Each upstream source (Census Government Units, CISA .gov registry, Wikidata,
   state township lists) is stored byte-for-byte in R2 and registered with a sha256 in
   `source_snapshots` before it is shaped into a table.
2. **Candidates.** Sources and AI research propose URLs as `website_candidates`. Nothing writes a
   government's website directly.
3. **Verification.** A bounded job fetches each candidate, checks that the page names the
   government, and records a verdict and evidence. Only an accepted candidate updates the
   directory.
4. **Essentials.** A crawler finds candidate pages for each category, a validator confirms them,
   and the page is kept as evidence. Crawling follows robots.txt.
5. **Absences are evidence.** `confirmed_none` (proven unpublished) is kept apart from
   `none_found` (not found by us).

## Provenance

Every website traces to a candidate, its source, its snapshot and its stored evidence. Every
essential location traces to a stored page. The run log (`flow_runs`) is append-only,
except the row that marks a long run as still on.

## Known errors and limits

- **Not every site is right.** The latest check (2026-12-22, seed 20261222) judged 252 of 261
  sampled websites correct (96.6%, 95% CI 93.6–98.2), below the 97% bar; 39 more could not be read.
  Five of the nine misses are pages about the place on a county's or a township association's site
  (`release/v1/TRUST.md`). Earlier checks read 86 of 89 (2026-12-19), 90 of 94 (2026-12-18),
  84 of 89 (2026-12-15) and 87 of 88 (the v1 audit, 2026-12-05).
  Wrong sites also make layer 2 wrong for that government.
- **Civic-essential locations are below the bar.** The 2026-12-14 re-check, under the
  civic-essentials guard rules (a single notice, one permit type or an office page without
  documents counted wrong), judged 69.9–85.4% correct across the seven categories, below the 95%
  bar in every one (`release/v1/TRUST.md`). The 2026-12-01 audit read 90.9–99.0% under looser rules.
- **None found is not none.** 8,627 active governments have no site we could find; most are
  small townships. 4,136 are confirmed to have none. Layer 2 records few proven absences (8 to
  180 per category).
- **Unreadable pages.** 11,679 proposed essential locations could not be read (WAF walls, vendor
  portals that return 403), so layer 2 undercounts. Public records (32.9% by count) is weakest.
- **Registry age.** The denominator is the 2022 Census of Governments. Governments formed
  since then are missing, and mergers or dissolutions after 2022 are only partly tracked.
- **Sites that cannot be loaded** are accepted only on independent evidence and re-checked every
  30 days.
- **Not legal advice.** Local government documents are not automatically public domain; this
  directory publishes URLs and metadata, not document text.
- **Currency.** Sites change. Records are dated; re-verification is not yet scheduled.

## Intended use

Finding where a government publishes its information, measuring civic transparency, journalism
and research. Not for emergency use or legal service of notices. Most records are
organization websites and page locations; the officials files name people in
public office with their office and term, and the votes file names the members who cast recorded
votes, as the government published them. Agenda items, meeting names and the names of linked documents and attachments are
exactly as the government published them, so some
name private people; so can the name of a privately owned water system. A name is removed on request ([`CONTENT-POLICY.md`](CONTENT-POLICY.md)).

## License

| Part                                                                                                                                                                                                                         | License    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Website list: `government_websites` (`government_id`, `website_url`, `status`, `candidate_id`, `checked_at`, `updated_at`) plus the accepted candidate's `url`, `source`, `source_ref`, `found_at`, `verdict`, `verified_at` | CC0 1.0    |
| Everything else: `essential_*`, `government_essentials`, candidate evidence (`http_status`, `final_url`, `page_title`, `score`, `reasons`, `evidence_r2_key`), `flow_runs`, `docs/`                                          | CC BY 4.0  |
| Code                                                                                                                                                                                                                         | Apache-2.0 |

Source attributions (`source`, `source_ref`, snapshot ids) travel with the CC BY data. Details
and upstream terms: `DATA-LICENSE.md`.

## Contact and updates

Issues and corrections: <https://github.com/Open-Data-Works/open-data-works/issues>.
