# Topic sources beyond agendas (research, 2026-12-04)

Research only. Nothing was loaded, published, bought or signed up for, and no API keys were made.
Pages were read with WebSearch and one polite fetch each (robots honoured). Five hosts refused us
(HTTP 403 or DNS) and were not worked around. They are marked **not read**.

**Question.** For each of ODW's ten topic pilots, which structured national or state sources
exist besides meeting agendas? What would each add, can we republish it, and how does it join to
our Census government ids (`governments.id` = Census PID6, plus `fips_state`, `fips_county`,
`fips_place`)?

**Baseline.** Each pilot reads ODW's 2026 agenda index: 577k items from 561 governments (66.8M
people). Pilot results: opioid 171 governments, ICE 91, surveillance 229, tax incentives 196, data
centers 228, housing 299, police settlements 9, no-bid 175, local AI 150. Transcripts:
`transcripts-feasibility/`.

## Ranking

Score = coverage gain × uniqueness × effort. Each factor runs from 1 (low) to 3 (high). For
effort, 3 means cheap.

- **Coverage gain:** how many more of the 38,736 governments the source reaches, beyond our 561.
- **Uniqueness:** what ODW adds that is not already published. A source that is already public
  counts as low, unless joining it to agenda decisions is new.
- **Effort:** bulk file and clean join (3); PDFs or name matching (2); per-state collection,
  document reading or a permission wall (1).

| Rank | Topic               | Best added source(s)                                          | Coverage | Unique | Effort | Score |
| ---: | ------------------- | ------------------------------------------------------------- | -------: | -----: | -----: | ----: |
|    1 | Housing & zoning    | Census Building Permits Survey (place level); CA HCD APR      |        3 |      2 |      3 |    18 |
|    2 | Surveillance tech   | EFF Atlas of Surveillance CSV                                 |        3 |      1 |      3 |     9 |
|    2 | Police settlements  | CourtListener/RECAP federal dockets; city claims files        |        3 |      3 |      1 |     9 |
|    4 | Data centers        | Moratorium Nation CSV (CC BY 4.0); PUC large-load dockets     |        2 |      1 |      3 |     6 |
|    4 | ICE / 287(g)        | ICE 287(g) participating-agencies file (already used once)    |        2 |      1 |      3 |     6 |
|    4 | Opioid settlements  | BrownGreer payment dashboards; state fund reports (NC, CA)    |        3 |      1 |      2 |     6 |
|    4 | Local AI            | GovAI Coalition members; city AI registers (SF 22J, San José) |        2 |      3 |      1 |     6 |
|    4 | No-bid contracts    | State checkbooks (OhioCheckbook), city OCDS feeds             |        2 |      3 |      1 |     6 |
|    9 | Tax incentives      | GASB 77 notes in audited statements (via FAC PDFs)            |        2 |      2 |      1 |     4 |
|   10 | Meeting transcripts | Host-published transcripts (Swagit); opt-in recordings        |        3 |      1 |      1 |     3 |

**Read this as:** housing is the one clear win. A public-domain bulk file joins on FIPS and gives
permit counts for about 20,000 permit-issuing places, next to the decisions we already extract.
Surveillance and police settlements tie for second for opposite reasons. The Atlas is cheap to
add but not ours. Police payouts would be new, but they are hard to get. The middle four are
mostly cross-checks against trackers that already exist. Tax incentives and transcripts stay
expensive until FAC API access and government opt-in are settled.

## Per topic

Fields for each source: **URL · owner · terms (republish?) · cost · format · cadence · coverage
and join · robots/terms limits · what it adds over agendas.** "Unverified" means we could not
read the page that says so.

### 1. Housing & zoning (rank 1)

- **Census Building Permits Survey (BPS).**
  - URL: <https://www.census.gov/construction/bps/>
  - Owner: U.S. Census Bureau.
  - Terms: federal work, public domain. Census says permits "are public records, local area data
    can be published without any confidentiality concerns."
  - Cost: free.
  - Format: bulk text/CSV files by state, CBSA, county and permit-issuing place, plus a query
    tool.
  - Cadence: monthly (preliminary about the 12th working day, revised about the 17th); final
    annual figures each May.
  - Coverage and join: about 9,000 places report monthly and 11,000 more report yearly (Census
    methodology), so roughly 20,000 permit-issuing places. Place files carry state, county and
    FIPS place or MCD codes, which join to `governments.fips_*`. Unincorporated permits sit with
    the county. Places with no report that year are missing.
  - Limits: none known. Fetch the bulk files, not the query tool.
  - Adds: units permitted (1, 2, 3–4, 5+) per government per month. That puts outcomes next to
    the 2,694 rezoning, ADU and parking decisions in our pilot, and reaches about 35× more
    governments than our agenda index.
- **California HCD Housing Element Annual Progress Reports (APR).**
  - URL: <https://hcd.ca.gov/housing-open-data-tools/apr-dashboard>, raw data on the California
    Open Data Portal.
  - Owner: CA HCD. Terms: state open data portal. The licence page was **not read** (DNS failure
    from our host), so it is unverified.
  - Cost: free. Format: CSV tables A, A2 and D. Cadence: yearly (April deadline), from 2018.
  - Coverage and join: every CA city and county (about 539), joined by name within CA.
  - Adds: permits and completions by income level against RHNA targets, plus program status.
    Other states have similar reports (WA Commerce, NH zoning atlas); not surveyed.
- **National Zoning Atlas and the Eviction Lab NZLUD.**
  - Terms: the Atlas forbids reuse without written permission (terms page 403 to us; the
    restriction is quoted in search results). NZLUD is on GitHub, licence not checked.
  - Adds: zoning rules rather than decisions. Link out only.
- **Already published by:** HUD SOCDS (BPS mirror), Census's own map tool, Terner Center, Pew,
  Up for Growth, YIMBY Action trackers, ABAG dashboard. ODW's own angle is the decision log joined
  to permit outcomes.

### 2. Surveillance technology (rank 2)

- **EFF Atlas of Surveillance.**
  - URL: <https://atlasofsurveillance.org/> (full CSV at `/download.csv`).
  - Owner: EFF with the UNR Reynolds School of Journalism.
  - Terms: the footer links "CC-by" (eff.org/copyright). The data page states no dataset licence,
    so **confirm before republishing** (email name.removed@eff.org).
  - Cost: free. Format: CSV, XLSX, Google Sheets. Cadence: "regularly"; last update
    2026-08-27.
  - Coverage and join: "more than 15,000 datapoints in 6,000-plus jurisdictions." Rows name the
    agency, city, county and state. Join by name and state, with the police department mapping
    to its city and the sheriff to its county. Expect some manual matching.
  - Adds: which technology each agency has (ALPR, drones, gunshot detection, facial recognition,
    RTCC) for about 10× our governments. Agendas add the decision, the vote, the vendor contract
    amount and the date. The Atlas says "has it" and agendas say "who approved it, for how much".
- **ACLU CCOPS ordinance list.** <https://www.aclu.org/community-control-over-police-surveillance>.
  A map of adopted surveillance-oversight laws in about 24 cities (2024 figure). Small, but it is
  a good check for our "surveillance ordinances" row (15 governments).
- **DeFlock / OpenStreetMap ALPR camera points.** Crowd-mapped camera locations, ODbL if taken
  from OSM. **Not verified.** Precision is uneven, and point-in-polygon to city limits would need
  TIGER shapes.
- **Flock "transparency portals".** Per-agency HTML pages hosted by a vendor. Do not crawl them
  (vendor portal; see ruling odw-robots-vendor-portals). Link out only.
- **Already published by:** EFF Atlas, ACLU, DeFlock, local newsrooms (404 Media, Inside
  Climate News on drones), Lucy Parsons Labs.

### 3. Police settlements (rank 2)

The thinnest agenda topic (9 governments): most payouts never appear as a named agenda item.

- **CourtListener / RECAP (Free Law Project).**
  - URL: <https://www.courtlistener.com/help/api/bulk-data/>
  - Terms: bulk files are "free of known copyright restrictions".
  - Cost: free API with a membership key (key creation = ask first). Format: quarterly bulk
    snapshots and a REST API.
  - Coverage and join: federal dockets in RECAP only (contributed, so partial). The defendant
    name is matched to the government, for example "City of X" or "X County Sheriff". Nature of
    suit 440/550 covers civil rights.
  - Adds: every federal civil-rights suit naming a government, with the docket and outcome type
    (settled, dismissed). Dollar amounts are rarely on the docket. Doing this well is a
    research project in its own right.
- **City open-data claims and settlements files.** Examples: NYC Comptroller ClaimStat, Chicago
  and SF settlement listings, Denver's council resolutions (already in our pilot). These give
  per-case amounts but cover only a few dozen large cities. Formats differ (Socrata or PDF).
- **NAACP LDF National Police Funding Database.**
  <https://policefundingdatabase.org/explore-the-database/settlements>. 518 settlements that led
  to policy change, over $4.44B, updated quarterly (last 2026-12-02). No reuse licence stated, so
  link out only and use it as a check.
- **FiveThirtyEight / The Marshall Project (2021).** Ten years of payouts in 31 cities, data on
  GitHub. A historical benchmark; the licence was not checked.
- **State risk pools and state court records.** Most small governments settle through an
  insurance pool, and the payment never reaches their own books. No national source; per-state
  public records requests would be needed.
- **Already published by:** LDF, the Marshall Project/538, AP (NYC), Axios Local, Mission Local,
  Chicago Reporter (archived). Nobody publishes payouts per government nationally, so the
  uniqueness score is high.

### 4. Data centers

- **Moratorium Nation (`mjbommar/moratorium-data-2026`).**
  - URL: <https://mjbommar.github.io/moratorium-data-2026/>
  - Terms: "available under CC BY 4.0", so we can republish with attribution.
  - Cost: free. Format: GitHub repo with CSV. Cadence: releases (v2026.11.11).
  - Coverage and join: 1,329 local records, 449 state records and 57 ballot measures. 979 local
    records carry [VERIFY] flags. Join by name and state.
  - Adds: a cross-check for our 106 moratorium governments, and a list of places outside our
    index to read. We add the verified primary record that many of its rows lack.
- **State PUC large-load tariff dockets.** Trackers include SEPA/NC State DELTa, Halcyon, and
  Greenberg Traurig's 50-state survey. These are state and utility level, not local; they show
  context, not local decisions. Docket systems are per state, often PDF.
- **Data Center Watch (10a Labs).** <https://datacenterwatch.org/>. Quarterly reports; the
  project-level data is **paid**, with no reuse licence. Cite the headline numbers only.
- **NLC Data Center Local Action Tracker.** Behind a sign-up form; we did not submit it (wall).
- **Also:** state data-center tax-exemption lists (e.g. TX comptroller, VA, GA) give company and
  code names for our "secrecy" class (pilot README suggestion); not surveyed per state.
- **Already published by:** Data Center Watch, NLC, PIRG/US Moratorium Tracker, Moratorium Nation,
  Axis Intelligence, Brownstein's friendliness tracker, Bisnow, DCD, Inside Climate News. A
  crowded field, so the uniqueness score is low.

### 5. ICE / 287(g)

- **ICE 287(g) participating agencies.**
  - URL: <https://www.ice.gov/identify-and-arrest/287g>
  - Terms: federal work, public domain. Cost: free. Format: HTML plus a linked agency file.
  - Cadence: near-daily ("Updated: 12/03/2026").
  - Coverage: 2,853 MOAs in 38 states (190 jail model, 582 warrant service, 2,081 task force).
  - Join: agency name to county (sheriff) or city (police), already built in
    `immigration-enforcement-pilot/` (`agreement_agencies.csv`).
  - Adds: we already took one snapshot (94 agreements held by 66 indexed governments). The open
    step is scheduled snapshots, giving a dated history of signings and withdrawals that ICE does
    not keep. Doing this for all governments means extending the agency-to-government match from
    561 to all.
- **Deportation Data Project** (FOIA'd ICE arrests, detainers and detentions by facility).
  <https://deportationdata.org/> — data page **not read** (403). Detainers are by facility and
  county, not by government decision.
- **Already published by:** ICE itself, the Marshall Project, ILRC, Voidly, ACLU, many newsrooms.

### 6. Opioid settlements

- **BrownGreer (national settlement administrator) payment dashboards.**
  - URL: posted at <https://nationalopioidsettlement.com/>, for example the Allergan/Teva
    payment dashboard PDF.
  - Terms: none stated (court-ordered public disclosure). Format: PDF dashboards by state and
    subdivision. Cadence: per payment round.
  - Coverage: 5,475+ beneficiaries (BrownGreer case study). Joins by subdivision name and state.
  - Gaps: states that take a lump sum and pass it on are missing.
- **State fund reports.**
  - NC CORE-NC dashboards (spending plans and past spending from local annual financial
    reports): <https://ncopioidsettlement.org/data-dashboards/>
  - CA DHCS list of payments by subdivision.
  - MN AG allocations.
  - NY AG initial payments.
  - Per-state formats; NC is the richest (spending by strategy, per county and city).
- **KFF Health News "Payback" tracker** (payouts by state, county and city, updated April 2025)
  and **spending database** (10,500 uses in 2024, with Johns Hopkins and Shatterproof). Free to
  read; no data licence found.
- **OpioidSettlementTracker.com** (Christine Minhee). CC BY-NC-SA 4.0: we may republish only
  non-commercially and share-alike. Fine for ODW if our licence matches, but it conflicts with
  CC BY 4.0 data (decision needed if we ingest it).
- **Adds over agendas:** the money received. Agendas show the money spent and the decisions to
  join. Received versus spent is the story nobody has per government. KFF comes closest.
- **Already published by:** KFF, OpioidSettlementTracker, NLC dashboard, UNC Opioid Settlement
  Playbook, state AG sites.

### 7. Local AI

- **No national register exists.** The pieces:
  - **GovAI Coalition** (City of San José): 750 to 850 member agencies. Templates and a vendor
    registry built from AI FactSheets. Whether the member list and policy repository are public
    is **unverified**.
  - **City AI registers:** San Francisco Chapter 22J inventory (open data), San José algorithm
    register, NYC (state inventory found incomplete by reporters). Each is one government.
  - **APA "AI in Planning"** database (70+ examples); **CDT** review of 21 city and county
    policies.
- **Adds:** members and registers give "has a policy or uses X" for a few hundred governments.
  Our pilot (150 governments, 52 with their own AI-use policy item) is already the widest
  public decision record we found. Uniqueness is high; coverage gain is modest, and every source
  needs gathering by hand.
- **Already published by:** CDT, GovTech, Route Fifty, MRSC (WA policy list), GovAI Coalition.

### 8. No-bid contracts

- **State-hosted local checkbooks.** OhioCheckbook: 903 of 3,420 Ohio local entities, opt-in.
  Texas Comptroller Transparency Stars: a contracts badge with links to each government's own
  page. Delaware has a local financial data page. Each needs its own crawler, and most lack a
  sole-source flag.
- **City contract open data.** SF Open Book (has a sole-source flag), Portland OCDS (sole-source
  category), Philadelphia, Chicago, DC, Austin, San Diego (links justification memos). OCDS
  feeds are the cleanest (JSON, open licence). These cover a few dozen cities.
- **Not useful:** USAspending and FPDS (federal awards only), and EMMA (scraping barred; ruling
  odw-robots-vendor-portals).
- **Adds:** amounts and vendors where agendas only say "sole source". Coverage gain is real only
  in Ohio. Uniqueness is high: nobody compiles local no-bid awards nationally (Open Contracting
  Partnership advocates, does not compile).

### 9. Tax incentives

- **GASB 77 tax-abatement notes.** Every GAAP audited statement must disclose abatements: the
  program, the amount forgone, and recipients over a threshold where the government chooses.
  - Where to get them: FAC single-audit PDFs via `api.fac.gov`, about 57% of governments by
    count and 96% by population (`finances-feasibility/`). This needs a free api.data.gov key,
    which waits on the principal's OK.
  - Terms: public domain. Format: PDF prose, not machine-readable (Good Jobs First's words), so
    extraction is document reading, government by government.
- **Good Jobs First Subsidy Tracker / Tax Break Tracker.** Free to search; downloads need a paid
  subscription (from $25/month, 2023 report). Terms pages refused us (403), so republishing is
  **unverified** and presumed not allowed. Coverage: 10,000+ GASB 77 programs and 500k+ deals.
  Link out only.
- **State incentive files.** Texas Comptroller Ch. 312 abatement and Ch. 380/381 registries,
  Ohio and other enterprise-zone reports, state TIF reports (IL, MN, WI). Mostly bulk CSV or
  PDF per state; not surveyed individually.
- **Adds:** the dollar cost per year, where agendas give the deal. The best pairing is a deal
  approved on an agenda and its forgone revenue in the GASB 77 note the next year.
- **Already published by:** Good Jobs First (dominant), Lincoln Institute, state comptrollers,
  ProPublica and local newsrooms.

### 10. Meeting transcripts

Covered in depth by `transcripts-feasibility/` and `transcripts-swagit-pilot/`. In short:

- YouTube hosts 79% of the video in our sample, and its terms forbid automated caption
  download.
- Host-published transcripts (Swagit, about 6 in 10 tenants) are allowed, but storing them waits
  on Granicus/Swagit confirming in writing (needs/odw-transcripts-decisions).
- Opt-in recordings plus our own speech-to-text costs about $74k for a 30-government pilot.
- **Already published by:** Hamlet (indexes thousands of governments, paid data business),
  CitizenPortal/Soar (paywalled summaries), APM LocalLens (journalist tool), Council Data Project
  (open source, a few cities), City Bureau Documenters, MeetingBank (research corpus).
  Uniqueness is low.

## What this means

1. **Do next: housing permits.** A new `src_census_bps` table, loaded raw to R2 under the
   sources rule. Join on FIPS place and county, and expect the same about 98% join seen for
   Census employment. That gives permit outcomes for about 20,000 governments next to our housing
   decisions. One builder task.
2. **Then the Atlas CSV**, once EFF confirms the licence (one email, which is ask-first because
   it is outreach). Name matching to about 6,000 jurisdictions is the work.
3. **Police payouts: scope it first.** A small CourtListener probe (needs a key, ask-first) on 50
   governments, to see whether settled §1983 dockets per government are countable at all.
4. **Cross-check only, no load:** Moratorium Nation (CC BY, safe to cite row by row), ICE 287(g)
   snapshots on a schedule, BrownGreer and NC CORE-NC for opioid receipts in the pilot
   governments.
5. **Park:** GASB 77 (wait for the FAC key decision), local AI registers (hand gathering, small),
   checkbooks (Ohio only), transcripts (permission).

## Not verified

- Dataset licences for the EFF Atlas, KFF, LDF, NZLUD, CA APR and DeFlock.
- Good Jobs First terms, the Deportation Data Project and the Zoning Atlas terms (403); the CA
  open data portal (DNS).
- Whether the GovAI Coalition member list and policy repository are public.
- The BPS place count (about 20,000) comes from Census methodology text; it was not counted from
  a file. The join rate is not measured.
- Counts quoted from news (Data Center Watch, CCOPS about 24 cities, OhioCheckbook 903) are as
  reported.
