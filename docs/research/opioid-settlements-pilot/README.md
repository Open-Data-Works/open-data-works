# Pilot: local spending of opioid settlement money (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. Window: meetings dated
2026-01-01 to 2026-12-22 that ODW had loaded on 2026-12-03, re-run the same day over the
January-September 2026 backfill (see "Re-run after the 2026 backfill").
**Canonical file: [`evidence.csv`](evidence.csv)**: 512 decisions in 171 governments (32 states,
39.2M people), each with its official meeting link, the platform record it came from, and that
record's stored copy (R2 + `source_snapshots`). One-page summary for funders and journalists: [`SUMMARY.md`](SUMMARY.md).

Same approach as the [data-center pilot](../datacenter-pilot/README.md), with one change: ODW now
holds agenda items (`agenda_items`, migration 0024), so the search is a query over data already
loaded and stored raw, not a new crawl of the platforms.

## Summary

First pass, before the backfill (the re-run's figures are in the next section and in
[`SUMMARY.md`](SUMMARY.md)):

- **Searched** 197,579 agenda items of the **558 governments** (49 states, 66.3M people) whose 2026
  agendas ODW has loaded from Legistar, CivicClerk and eScribe.
- **386 items matched** the term list; grouped into **317 decisions** (an item taken up at several
  meetings, e.g. committee then council, is one decision).
- **Kept 246 decisions in 80 governments, 25 states, 27.7M people.** Set aside 71
  ([`excluded.csv`](excluded.csv)): 48 say "opioid" but not that the money comes from a
  settlement, 15 are other opioid money (federal SOR and COSSUP grants, Narcan donations,
  awareness days), 8 are off-topic.
- **What they did:** 143 spending decisions (appropriations, contracts, grants to named
  recipients, budget transfers), 47 decisions to join a settlement (34 name Albertsons, 8 the six
  "remnant" regional distributors), 24 spending plans, programs or rules, 14 applications for or
  acceptances of settlement-funded grants, 7 advisory-committee actions, 6 reports, 4 closed
  sessions on the litigation, 1 temporary cash transfer out of a settlement fund.
- **Amounts:** 106 spending decisions state an amount, $189.8M in all; one item, Clark County NV
  putting $126.4M of its settlement fund into an Opioid Treatment Center (os-0140), is two-thirds of it.
- **Precision:** every quote (246/246) found word for word in the stored, hash-checked platform
  answer; 76 of the 183 source files fetched again live, all 76 still carry the quotes.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass with its own query and
rules; it does not redo it.

1. **Search.** [`candidates.sql`](candidates.sql), unchanged, over the whole live index (577,029
   items, `superseded_at IS NULL`): 834 hits.
2. **Old hit set.** The first pass lists all 386 of its candidates by id (`evidence.csv` +
   `excluded.csv`). All 386 are still live hits (none superseded, so no first-pass row changes),
   and they are exactly the hits first seen before 2026-12-03T07:20. **448 new hits**
   ([`rerun_hits.txt`](rerun_hits.txt): ids, snapshot, platform, vendor item, government, date,
   matter; no titles).
3. **Triage** ([`rerun_triage.py`](rerun_triage.py) -> [`rerun_triage.csv`](rerun_triage.csv), ids
   and decisions only). The 358 stored platform answers behind the new hits were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic); `build.py`'s grouping, scope rule
   and class rules were applied, and all 448 titles were then read by hand. 448 items make 363
   decisions: **266 kept** (326 items), 95 set aside (76 "opioid" without a settlement marker,
   14 other opioid money such as SOR and COSSUP grants, 4 off-topic McKesson supply contracts or an
   agenda-approval line, 1 by hand: a list of budget funds), and 2 that are earlier meetings of a
   first-pass decision (same Legistar matter: os-0062 Ledyard CT, os-0203 Harrisonburg VA; those
   rows are left byte for byte as they were, so their `meeting_dates` do not list the new meetings).
   Hand decisions (in `rerun_triage.py`): 4 closed sessions on the opioid litigation (Napa,
   Rancho Cordova and Mendocino CA, Larimer CO) are kept as `litigation` although the rules set
   them aside (`NOT_SETTLEMENT`'s "conference" also matches "conference with legal counsel"); Del
   Norte CA's "Opioid Litigation Funds Plan" and Seminole FL's assignment of McKinsey opioid
   litigation funds are kept; 57 more classes were set by hand where the title rule gave none or the
   wrong one. One judgment call: Mount Olive NJ's 2026 revenue insertion ($15,749.69, os-0427)
   shares its first 120 title characters with first-pass os-0138 ($4,731.80), so `build.py`'s key
   would have merged them; it is a different resolution and is kept as its own row.
4. **Rows** ([`rerun_build.py`](rerun_build.py)): os-0247 to os-0512 are appended; os-0001 to
   os-0246 pass through byte for byte. Fields are pulled with `build.py`'s rules (copied unchanged);
   D1 facts of the kept items are in [`rerun_kept_d1.json`](rerun_kept_d1.json) (no titles). 37 new
   spending decisions state an amount, $18.2M in all; one, Galveston TX's operating budget
   amendment (os-0453, $2,279,360), is a whole-budget figure that includes, not equals, the
   settlement line.
5. **Verification.** Stored: 326/326 kept items found word for word in their stored answer, and
   the sha256 of all 264 answers behind them equal to `source_snapshots` (checked in D1); 266/266
   rows `quote_check = exact`. Live ([`rerun_recheck.py`](rerun_recheck.py) ->
   [`rerun_recheck.csv`](rerun_recheck.csv)): the new rows' source files in `random.seed(20261203)`
   order, taken while each host's GETs (robots.txt included) stayed within the caps,
   `check-fetch.mjs --min-delay-ms 5000`: webapi.legistar.com 9/9 byte-identical (9 data GETs + 1
   robots.txt = 10, the cap); CivicClerk 15/15 with every quote still present, bytes differing only
   because the answer stamps the request time (15 data GETs + 14 robots.txt on 14 hosts = 29 of
   the 30 allowed); eScribe 0. No walls, no robots refusals.
6. **State cross-check**, re-run from the 7 state files already stored in R2 (read back through
   `GET /receipts/snapshot/:id`, each sha256 equal to `snapshots.csv`; nothing fetched from the
   states): `crosscheck.py` reproduces the first pass's 49 rows byte for byte and adds 35 (17 NC, 18
   VA). New hand matches: James City VA's $47,957 OAA grant (os-0480) equals the total PP 2027
   award of its CSB outreach project in OAA's FY2027 recommendations; two Lynchburg rows name the
   Blue Ridge Regional Jail project already matched for os-0206; Roanoke and Chesterfield OAA
   appropriations are `gov_listed`. Chapel Hill NC is in none of the three NC tables. Closed
   sessions on the litigation are `not_covered`.
7. **Privacy.** 17 new quotes named private people (a steering committee's applicant lists and a
   removed member, an advisory council's applicant and a resigning member, an abatement-board
   appointee, the plaintiffs in a suit listed with an opioid closed session, and two private
   organisations' staff presenting); they are `[name removed]`, from a names list kept outside the
   repo (`REDACT_FILE`). Officials and staff acting in office stay. Every first-pass row of every
   CSV here was scanned for private names on 2026-12-03 (all text columns): none found; the people
   named are officials, staff and counsel acting for their government.

| Step                                    | First pass                                  | After re-run                                     |
| --------------------------------------- | ------------------------------------------- | ------------------------------------------------ |
| Live items searched                     | 197,579                                     | 577,029                                          |
| Governments in the index                | 558                                         | 561                                              |
| Raw hits (`candidates.sql`)             | 386                                         | 834 (448 new)                                    |
| Decisions (rows) / kept agenda items    | 246 / 288                                   | 512 / 614                                        |
| Governments with a row                  | 80                                          | 171                                              |
| States                                  | 25                                          | 32                                               |
| Population of those governments         | 27,685,310                                  | 39,222,311                                       |
| Spending decisions stating an amount    | 106, $189.8M                                | 143, $208.1M                                     |
| Stored check (sha256 = D1, quote found) | 267/267 answers, 386/386                    | + 264/264 answers, 326/326 items, 266/266 rows   |
| Live check                              | 24 identical + 52 found                     | + 9/9 Legistar identical, 15/15 CivicClerk found |
| GETs: webapi.legistar.com / CivicClerk  | 25 (+ robots) / 52 (CivicClerk and eScribe) | + 9 (+ 1 robots) / + 15 (+ 14 robots), eScribe 0 |
| NC and VA rows in the state cross-check | 49                                          | 84                                               |

Platform window of the index the re-run searched (live items; "before" = first seen before
2026-12-03T07:20, the first pass's read):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      129,244 |
| CivicClerk | 315,796 |         394 | 2026-01-01 to 2026-12-22 |       64,678 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        1,689 |

Next (not done here; GET estimates counted from the new hits):

- CivicClerk attachments of the 63 new "opioid, source not stated" decisions (the
  `attachments.py` method): ~54 meeting re-reads for fresh file links + ~75 file GETs.
- Legistar staff-report text for the 13 new "source not stated" matters: ~26
  `webapi.legistar.com` GETs, once the roll-call pass frees the host.
- Live check of the rest of the new rows' source files: 52 Legistar (52 GETs) and 150 CivicClerk
  or eScribe (150 GETs + robots.txt on 87 hosts).

## Method

1. **Candidates.** One D1 query ([`candidates.sql`](candidates.sql)) (read-only, `d1_database_query`) over `agenda_items.title` and
   `action`, live rows only (`superseded_at IS NULL`), with the terms below. Joined to
   `meetings`, `governments`, `meeting_sources`, `source_snapshots` and live roll calls
   (`agenda_item_votes`, skipping `misattributed`).
2. **Stored copy check** (`verify_snapshots.py`). Each item's raw platform answer (Legistar
   `eventitems`, CivicClerk `Meetings/{id}`, eScribe meeting page) was read back from R2 through
   `GET /admin/agenda-items/snapshot/:id` (267 answers), its sha256 compared with
   `source_snapshots.sha256` (267/267 equal), the item located by its vendor id, and the title found
   word for word in the decoded answer (386/386). The same pass pulled each item's action text,
   description and attachment names, which often say where the money comes from.
3. **Scope rule** (`classify.py`, `build.py`). Kept when the item's own record (title, action,
   description or attachment names) mentions opioids **and** a settlement marker: "settlement",
   "opioid abatement/remediation", "regional abatement fund", "national opioid litigation", a
   settling company, the opioid MDL (17-MD-2804), Virginia's OAA or Georgia's GOCAT. "Opioid" alone
   is not enough: Richmond VA's grant contracts for treatment programs, for example, never say
   where their money comes from and are in `excluded.csv`, not `evidence.csv`.
4. **Classes** by rules, then **every kept row read by a person**; 29 rows were reclassed by hand
   (`OVERRIDES` in `build.py`, each with its reason) and 2 by a title rule.
5. **Live re-check** (`recheck.py`). `projects/gap-map/scripts/check-fetch.mjs` (robots.txt read and
   obeyed, at least 2 s per host, walls recorded) fetched all 52 CivicClerk/eScribe source files and
   a seeded random 24 of the 131 Legistar ones (25 requests to `webapi.legistar.com` with its
   robots.txt, the cap the maintainer set while a backfill uses that host). Result in
   [`recheck.csv`](recheck.csv): 24 byte-identical, 52 changed only in request-time fields
   (CivicClerk answers carry `currentDate`) with every quote present, 0 walls, 0 robots refusals.
6. **Fields pulled by rule from the official text:** `amount_stated` (the dollar figure tied to
   settlement money, else the first figure), `settlement_share_stated` ("44% Opioid Settlement
   Fund"), `recipient_stated` (contract/agreement counterparty or "funding to ..."),
   `settlement_named` (companies from [`companies.csv`](companies.csv)), `vote` (yes-no from the
   recorded roll call).

### Terms

Searched (case-insensitive) in `title` or `action`: `opioid`, `opiod` (misspelling seen in
records), `oneohio`, `abatement fund`, `sackler`, `mckesson`, `amerisource`, `mallinckrodt`.
A first pass also tried `purdue`, `cencora`, `cardinal health`, `janssen`, `teva`, `allergan`,
`walgreen`, `kroger`, `hikma`, `indivior`, `settlement fund`: every extra hit was a street, an
architect, a store licence or a pharmacy-purchasing contract, so they were dropped as search
terms and kept only as markers inside opioid items.

### Companies

[`companies.csv`](companies.csv): the settling manufacturers, distributors and pharmacies, from
the national settlements' public site (fetched with `check-fetch.mjs`, sha256 recorded) and, for
the 2026 Albertsons and remnant-defendant settlements, from the governments' own records.

## Files

| File                                                                         | What it is                                                                                              |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `evidence.csv`                                                               | The 246 decisions. Columns below.                                                                       |
| `excluded.csv`                                                               | The 71 set aside, with the reason. Off-topic titles are not copied (some name private property owners). |
| `recheck.csv`                                                                | The 76 live re-fetches: outcome, live and stored sha256, which rows they cover.                         |
| `companies.csv`                                                              | Settling companies and where the name comes from.                                                       |
| `SUMMARY.md`                                                                 | One page; every number computed by `summary.py` from the CSVs.                                          |
| `classify.py`, `verify_snapshots.py`, `build.py`, `recheck.py`, `summary.py` | The pipeline.                                                                                           |
| `state_crosscheck.csv`                                                       | The 49 NC and VA decisions beside the state's own tables (see "State cross-check").                     |
| `state_sources.csv`                                                          | Every state page and file requested for the cross-check: outcome, sha256, which were used.              |
| `attachments_check.csv`                                                      | The attachment files of the 11 CivicClerk "source not stated" items and what each says.                 |
| `snapshots.csv`, `archive.csv`                                               | The 21 files stored in R2 under `opioid_settlements_research` and their `source_snapshots` ids.         |
| `crosscheck.py`, `attachments.py`                                            | Build the three CSVs above from the fetched files.                                                      |

### `evidence.csv` columns

| Column                                                                             | Meaning                                                                                                    |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `row_id`                                                                           | `os-0001` ..., stable within this release, sorted by state, government, date                               |
| `state`, `government`, `population`, `gov_id`                                      | Census of Governments name and population; `governments.id`                                                |
| `platform`                                                                         | `legistar`, `civicclerk` or `escribe`                                                                      |
| `cls`                                                                              | `allocation`, `participation`, `plan`, `funds_in`, `committee`, `report`, `litigation`, `fund_transfer`    |
| `date`, `body`                                                                     | The meeting cited (the latest one that passed it, else the latest) and its body                            |
| `outcome`, `action`                                                                | ODW's normalized outcome (`passed`/`failed`/`other`/blank = none recorded) and the platform's action words |
| `vote`                                                                             | `yes-no` from the per-member roll call, when the platform recorded one; names are not copied               |
| `amount_stated`, `settlement_share_stated`, `recipient_stated`, `settlement_named` | As stated in the official text (see Method 6)                                                              |
| `meeting_dates`                                                                    | Every meeting that took the decision up                                                                    |
| `evidence`                                                                         | Official public meeting page (cite this)                                                                   |
| `source_file`                                                                      | The platform answer the quote is in (Legistar API `eventitems`, CivicClerk API meeting, eScribe page)      |
| `quote`                                                                            | The item text from `source_file`, up to 600 characters                                                     |
| `snapshot_row`, `snapshot_sha256`, `snapshot_fetched_at`                           | The stored raw answer: `source_snapshots.id`, its sha256, when ODW fetched it                              |
| `quote_check`                                                                      | `exact`: found word for word in the stored answer (all 246)                                                |
| `agenda_item_ids`                                                                  | `agenda_items.id` of every item in the decision                                                            |

## Raw sources (R2)

Every quote's source file is already stored byte for byte in R2 `civic-sources` and registered in
`source_snapshots` by the agenda-items loader (sources `agenda_items_legistar`,
`agenda_items_civicclerk`, `agenda_items_escribe`); `snapshot_row` gives the id. This pilot read
those copies and stored nothing new, so it added no R2 storage and no cost. The live re-fetches
were checks only; their sha256 is in `recheck.csv`. They stay unstored (decided 2026-12-03,
when the research archive gained an `opioid_settlements_research` topic): they duplicate answers
already stored, and CivicClerk and eScribe generate each answer per request, so a later re-fetch
could not be matched to the recorded sha256.

## State cross-check (2026-12-03)

The 49 decisions in North Carolina and Virginia set beside what each state publishes:
[`state_crosscheck.csv`](state_crosscheck.csv), built by `crosscheck.py` from the state files.
Factual only: `check` says whether a stated amount equals, rounds to or differs from a state
figure; it does not say why.

**State files used** (fetched with `check-fetch.mjs`, robots obeyed; all in
[`state_sources.csv`](state_sources.csv) and stored in R2, see below):

| State | Publisher                        | File                                                                                               |
| ----- | -------------------------------- | -------------------------------------------------------------------------------------------------- |
| NC    | NC DOJ / CORE-NC (UNC)           | MOA Exhibit G, local allocation proportions                                                        |
| NC    | CORE-NC                          | Payments to each local government in FY25-26 (spreadsheet, 2026-06-01)                             |
| NC    | CORE-NC                          | Estimated payments to local governments FY22-23 to FY38-39 (spreadsheet, 2024-04-19)               |
| VA    | Opioid Abatement Authority (OAA) | Cities and counties awarded OAA grants, updated 2026-03-18 (PDF)                                   |
| VA    | OAA                              | Grant recommendations for FY2026 (PP 2026) and FY2027 (PP 2027, 2026-06-12) awards (PDFs)          |
| VA    | OAA                              | City and county estimated settlement payments look-up tool FY2022-FY2039, March 2026 (spreadsheet) |

**`check` values**

| Value              | Meaning                                                                                         | Rows |
| ------------------ | ----------------------------------------------------------------------------------------------- | ---: |
| `amount_equals`    | The amount the local item states equals a state figure for that government and project          |    7 |
| `amount_rounds_to` | Equals it after rounding to whole dollars                                                       |    2 |
| `amount_differs`   | Same project in the state table, different amount, no equal figure found                        |    1 |
| `no_equal_figure`  | No state figure for that government equals the amount                                           |    1 |
| `project_listed`   | The project is in the state table; the local item states no amount                              |    4 |
| `gov_listed`       | The government is in the state's allocation table; no state table itemises this decision        |   23 |
| `not_covered`      | Joining a new settlement: state tables record payments under settlements in force, not sign-ups |    9 |
| `not_comparable`   | Spending of a locality's direct distributions, which no readable VA table shows                 |    2 |

Other columns: `state_figure` and `state_figure_label` (what the state figure is), `state_file`
and `state_ref` (file, page or sheet, and the quoted state line, which `crosscheck.py` checks is in
the file), `state_allocation_pct` (NC Exhibit G or VA look-up share), `state_payments_fy` and
`state_payments_label` (NC: paid in FY25-26; VA: estimated FY2026 direct distribution), `note`.

**What it shows**

- **Richmond VA (17 decisions)** is the one government whose items state amounts a state table also
  carries. 9 of 11 such amounts equal a state figure (2 after rounding to whole dollars): OAA
  grants (Operation STOP! $619,950; nonprofit sub-awards $100,000; harm reduction vending
  $41,240; its shares of cooperative projects led by Henrico and Chesterfield counties)
  and national-settlement direct distributions ($1,164,547.84 accepted 2026-06-22 equals OAA's
  FY2026 estimate; $614,406.00 accepted 2026-10-13 rounds OAA's FY2027 estimate of $614,405.67).
- **Two Richmond amounts have no equal state figure:** os-0208 accepts $5,077.23 for Hanover
  County's Project Recover, where the OAA award list shows $12,789 on Richmond's line (total since
  2023); os-0220 accepts $611,807.50 in national-settlement funds, equal to none of OAA's annual
  estimates for Richmond (FY2025 $568,334.54, FY2026 $1,164,547.84, FY2027 $614,405.67).
- **North Carolina (24 decisions, 7 governments):** all 7 are in Exhibit G and received 8
  payments each in FY25-26. NC's tables stop at payments: the spending decisions (Gaston's nine
  appropriation resolutions, Pender's three budget amendments) cannot be matched to any state line. The CORE-NC
  estimate file gives Gaston and Mecklenburg larger shares than Exhibit G; its footnote says that is
  Gastonia's and Charlotte's reallocation to their counties.
- Isle of Wight County VA, which joined the Albertsons settlement on 2026-11-19, is on OAA's
  2026-03-18 list of counties that had not yet applied for an OAA grant.

**Not readable** (walls recorded, never worked around): CORE-NC's spending and payment dashboards
(Tableau Public; each sheet's CSV export answered 404 to our crawler) and its document library
(an API that needs a request header); OAA's grants dashboard (its data API answered 401);
California DHCS's expenditure-report pages (bot check). No other state was attempted.

### Attachments of the "source not stated" items

`excluded.csv` holds 48 decisions that say "opioid" but not where the money comes from: 11
CivicClerk, 37 Legistar. The 11 CivicClerk meeting records were re-read on 2026-12-03 for fresh
file links and all 14 listed attachments fetched (signed links; the CSV keeps each link without its
signature); 4 scanned PDFs were read with `tesseract`. Result in
[`attachments_check.csv`](attachments_check.csv):

- **Settlement money stated (3 items):** Turlock CA's $200,000 youth-prevention appropriation
  ("the City of Turlock receives opioid settlement funds restricted to opioid remediation
  activities"), Lincoln County WI's $20,000 to Social Services, and Lincoln County WI's task-force
  minutes of 2026-10-14.
- **Federal grant stated (2 items):** both Santa Cruz County AZ memoranda are under HRSA's Rural
  Communities Opioid Response Program, not settlement money.
- **Nothing on the source (2 items):** Hamden CT (the attachment is a list of items submitted for
  the council calendar) and Lincoln County WI's 2026-07-08 task-force minutes.
- **No attachment (4 items):** Canton OH, Bridgewater MA, York County SC, Scott County MN.

`evidence.csv` and `excluded.csv` are unchanged; moving the 3 is a next step. The 37 Legistar items'
attachment files sit on hosts whose robots.txt disallows crawlers and were not read.

### Stored files

The 7 state files and 14 attachments are stored byte for byte in R2 `civic-sources` under
`sources/opioid_settlements_research/2026-12-03/` and registered in `source_snapshots` (ids
113450-113538, 10.3 MB), each after its re-hash matched (`snapshots.csv`, `archive.csv`). State
pages that only linked to files, and the CivicClerk meeting records (already stored by the
agenda-items loader under earlier snapshots), were not stored.

## Limits and blind spots

- **Coverage is uneven in time.** On 2026-12-03 only 44 governments had items loaded for all of
  2026; about 510 only from October (backfill still running). Monthly patterns and per-government
  counts partly reflect loading, not behaviour.
- **Titles, not documents.** The search reads item titles and actions. Spending decided inside a
  budget ordinance, a staff report or minutes, or under a title that never says "opioid", is
  missed. Staff reports on `legistar1.com`/`legistar2.granicus.com` are disallowed by robots.txt
  and were not read.
- **Platforms.** Only API platforms (Legistar, CivicClerk, eScribe): 558 of the 38,736
  general-purpose governments, skewed to larger places. AgendaCenter and self-hosted sites are not
  searched.
- **"Opioid" without a source** (48 decisions) may well be settlement money; the record does not
  say so, so they are not counted.
- **Amounts** are what each item states: a contract ceiling or appropriation, sometimes a
  multi-year total, sometimes mixed funding (26 rows state the settlement share). Not money paid,
  not audited, not summed across years. Oklahoma County's fund 1500 holds opioid and JUUL
  settlement money together.
- **Outcomes:** 107 rows have no recorded outcome (agenda not yet acted on, or the platform does not
  record one). "On the agenda" is not "approved".
- **State tables are checked for NC and VA only** (see "State cross-check"); they itemise grants
  and payments, not a government's own spending decisions, so most rows can only be placed, not
  matched.
- One reader classified; no second reader.

## Next steps

- State cross-check, next states: California (DHCS local expenditure reports; its pages showed our
  crawler a bot check on 2026-12-03), Florida, Wisconsin, Oklahoma, where a state body publishes a
  table. North Carolina's local spending data sits in CORE-NC's Tableau workbook, whose publisher
  allows data download; a request to CORE-NC for a CSV would let the 23 NC spending decisions be
  matched.
- Re-run after the Legistar backfill finishes: same query, full year for all 558 governments.
- Decide whether the 3 CivicClerk items whose attachments state settlement money move into
  `evidence.csv` (`attachments_check.csv`); the 37 Legistar ones need staff-report text from
  `webapi.legistar.com`, since their attachment files are robots-disallowed.
- Extend to AgendaCenter PDFs and the self-hosted meetings extractor once promoted.

## Reproduce

```
# 1. candidates: candidates.sql on D1 (read-only), result saved as cands.json
# 2. stored answers: GET /admin/agenda-items/snapshot/<id> for each snapshot_id -> SNAP_DIR/<id>.json
python3 verify_snapshots.py cands.json SNAP_DIR ver.json
python3 build.py cands.json ver.json          # evidence.csv, excluded.csv
node projects/gap-map/scripts/check-fetch.mjs --out FETCH_DIR --urls URLS
python3 recheck.py FETCH_DIR                  # recheck.csv
python3 summary.py                            # SUMMARY.md

# state cross-check (2026-12-03): fetch the state files in state_sources.csv (used_as names them)
python3 crosscheck.py STATE_DIR                # state_crosscheck.csv
python3 attachments.py MEETINGS_DIR FILES_DIR  # attachments_check.csv
node projects/gap-map/scripts/research-snapshots.mjs --topic opioid_settlements verify DIR ...

# re-run after the 2026 backfill (2026-12-03); SNAP_DIR/<snapshot_id>.json as read back above,
# ESCRIBE_TITLES and REDACT_FILE kept outside the repo
SNAP_DIR=... ESCRIBE_TITLES=... python3 -I rerun_triage.py                 # rerun_triage.csv
SNAP_DIR=... ESCRIBE_TITLES=... REDACT_FILE=... python3 -I rerun_build.py  # appends to evidence.csv
python3 -I rerun_recheck.py sample > URLS
node projects/gap-map/scripts/check-fetch.mjs --out FETCH_DIR --urls URLS --min-delay-ms 5000
FETCH_DIR=... python3 -I rerun_recheck.py                                  # rerun_recheck.csv
python3 crosscheck.py STATE_DIR    # the 7 stored state files (GET /receipts/snapshot/<id>)
python3 summary.py
```
