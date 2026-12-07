# Local tax breaks and incentive deals in 2026 meeting records: what a pilot found

Open Data Works searched the 577,029 agenda items it has loaded from 561 local governments'
meeting portals (January to December 2026, after the 2026 backfill; the first pass read 213,039) for tax abatements, PILOT and FILOT agreements, TIF districts, Texas Chapter
380/381 agreements, enterprise zones, revenue bonds and cash incentive grants. Every item below was
read by hand and checked against the government's own record. Full data, with a link and a stored,
hashed copy of the source for every row: [`evidence.csv`](evidence.csv). Method and limits:
[`README.md`](README.md).

## In numbers

- **1,108 verified agenda items** in **196 governments**, **38 states**, **30.2 million people**
  (first pass: 289 items, 85 governments, 25 states, 22.2 million; the re-run after the 2026
  backfill added 819).
- **663 deal items** in 151 governments (a named project or recipient, a termination, or a closed
  session on a deal); **337** create or change a TIF or reinvestment district; **108** set
  incentive or NDA policy.
- **494 items record "passed"**, 4 "failed"; the rest show no outcome yet in the record.
- **102 items in 39 governments carry a secrecy signal** (code name, confidential party, closed
  session or NDA wording, as `build.py` flags it).
- Verified share: 99% (1,108 of 1,120 candidates). The 12 left out are first-pass CivicClerk items
  whose wording is not in the agenda document we could read (several had no agenda file at all);
  all 819 re-run items were found word for word in their stored, hash-checked platform answers.

## Items by state

| State | Items | Governments |     | State          |  Items | Governments |
| ----- | ----: | ----------: | --- | -------------- | -----: | ----------: |
| TX    |   286 |          38 |     | NJ             |     22 |           3 |
| WI    |   189 |          12 |     | SC             |     18 |           2 |
| MO    |   105 |           7 |     | IN             |     17 |           2 |
| OH    |    77 |          14 |     | IA             |     16 |           3 |
| MI    |    76 |          12 |     | CO             |     12 |           7 |
| MN    |    60 |          14 |     | AL             |      9 |           2 |
| IL    |    58 |          14 |     | KS, MA, VA     | 8 each |     1, 4, 3 |
| SD    |    28 |           3 |     | CA, MD         | 7 each |        5, 2 |
| NC    |    27 |           8 |     | 17 more states |     44 |          28 |
| FL    |    26 |          12 |     |                |        |             |

Texas leads because its law gives incentives distinctive names (Ch. 380/381, Ch. 312, TIRZ) and
because large Texas cities publish full agendas through Legistar. These counts reflect where ODW
has loaded agendas, not where incentives are most common.

## Patterns in the record

- **Code names instead of companies.** Some governments vote on incentives for parties named only
  by a code: York County SC approved fee-in-lieu-of-tax agreements with companies "identified for
  the time being as" Project Pear, Utopia and Elevate; Gaston County NC held nine public hearings on
  agreements "with Project Explore", "Project Challa" and others; Fort Lauderdale approved
  incentives for Project "Orange Blossom" and "Axis"; Lee's Summit MO authorized bonds "in
  connection with Project Kings". Sumter County FL terminated agreements with a "Confidential
  Corporation" (Projects Ruby and OnRamp); Union County NC heard a grant to a "Confidential
  Company".
- **Closed sessions on deals.** Five Texas cities (Dallas, El Paso, Farmers Branch, Harlingen,
  Watauga) listed closed sessions on economic development negotiations or on a specific incentive
  agreement.
- **Sports venues.** Kansas City MO authorized revenue bonds of up to $537 million for "a new
  stadium, team offices, and supporting infrastructure"; Dallas listed a Chapter 380 agreement
  with Dallas Basketball Limited for an arena district; Clark County NV listed a performance
  agreement with Athletics StadCo LLC.
- **Large single deals.** El Paso approved a Chapter 380 agreement with WNC USA Corporation for a
  ~500,000 sq ft manufacturing plant (the item states $254,661,748); Lee's Summit MO approved
  industrial revenue bonds of up to $198.8 million; Kansas City listed an industrial development
  plan for The Constant Company, LLC with bonds of up to $572.5 million.
- **Data centers.** 22 items in 8 governments link to data centers (the re-run adds Brazoria
  County TX's Old Ocean Datacenter abatements, Douglas County CO's Flexential and Riot Platforms
  agreements, two Kansas City resolutions on incentives and data centers, and Winkler County's
  acceptance of the Cipher Black Pearl application). First-pass items: Canton OH tax exemptions for
  DAMAC Digital; Winkler County TX abatements for Cipher Black Pearl; El Paso's Wurldwide LLC /
  Meta agreement (two closed-session consultations; a motion to begin terminating it failed);
  NDA rules in Citrus County FL and Santa Clara CA.
- **Unwinding deals.** Pinellas County FL revoked Jabil's tax exemption; Hernando County FL
  approved terminating an incentive agreement with Delamere Industries; Sumter County FL listed
  terminations of two confidential agreements.

## What the staff reports and agreements add

Agenda titles rarely state jobs (1 of the first pass's 221 deal items did), amounts (54) or recipients (85). A
follow-up read the documents behind each deal item: CivicClerk attachments and packets, and
Legistar staff-report text. Now **196** name a recipient, **110** state an amount, **45** a tax
abatement or rebate percentage, **81** a term, **46** jobs, **26** wages or payroll, **85** a capital
investment and **61** clawback terms. Every figure carries a word-for-word quote with its page.
A 30-row hand check found 3 figures to correct, all fixed before release. Data:
[`deal_terms.csv`](deal_terms.csv).

- **Jobs for the money:** Morgan Stanley in Dallas, up to $18.5 million in grants for at least
  3,800 jobs created or relocated; Hyundai Translead in Joliet IL, about $327,725 of city
  abatement over five years for 1,291 jobs at full capacity; The Constant Company in Kansas City,
  bonds of up to $572.5 million with 3 jobs expected.
- **Code names resolved in the record:** York County SC's later ordinances name Projects Pear,
  Utopia and Elevate (Pear USA, MÜNZING North America, New-Indy Containerboard).
- **Not read:** Legistar attachment files (383), because their hosts' robots.txt disallows all
  crawlers. Figures are caps, estimates and program awards of different kinds and are not added
  up.

The deal terms cover the first pass's 221 deal items only; the re-run's 442 deal items have not
had their documents read (README, "Re-run").

_Counts computed by `summary.py` from `evidence.csv`, 2026-12-03 (re-run 2026-12-03)._
