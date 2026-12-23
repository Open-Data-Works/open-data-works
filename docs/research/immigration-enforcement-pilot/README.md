# Pilot: local actions on immigration enforcement (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. Modelled on the
[surveillance-tech](../surveillance-tech-pilot/README.md) and [data-center](../datacenter-pilot/README.md)
pilots: same evidence shape, same fetch etiquette. **Evidence: [`evidence.csv`](evidence.csv)**, 331
agenda-item rows (151 from the first pass, 180 from the [re-run after the 2026 backfill](#re-run-after-the-2026-backfill-2026-12-03)). Cross-reference with ICE's own list: [`ice_crossref.csv`](ice_crossref.csv). One-page
summary: [`SUMMARY.md`](SUMMARY.md). Every number below comes from `summary.py`.

The files record what governments put on their agendas and what the platform recorded as the outcome.
They do not judge the policies, the agencies or the decisions. Classes describe the kind of action, not
its merit.

## Counts

First pass and re-run together (the first pass alone is in the re-run's before/after table below).

| Step                                                     | Count                                               |
| -------------------------------------------------------- | --------------------------------------------------- |
| Agenda items searched (live, not superseded)             | 577,552 in 561 governments, 49 states, 66.8M people |
| Raw title hits (two queries, `search.sql`)               | 793 rows (349 first pass + 444 new)                 |
| Kept after reading every title (`triage.csv`)            | **331 rows** = 42% of hits                          |
| Quote found in ODW's stored raw answer, sha256 unchanged | 331 / 331 (118 + 150 stored answers)                |
| Quote found in the official record re-fetched            | 64 / 64 (36 first pass + 28 re-run; seeded samples) |
| Matters (the same item across meetings)                  | 252                                                 |
| Governments / states / people                            | 91 / 26 / 26.9M                                     |

By class (rows / matters / governments): policies on cooperation with immigration authorities
88 / 65 / 33; resolutions and statements 71 / 46 / 32; discussion 56 / 50 / 20; oversight and
reports 34 / 26 / 15; federal or state enforcement funding 29 / 29 / 14; detention contracts
16 / 5 / 4; 287(g) agreements 14 / 14 / 9; services tied to enforcement 13 / 10 / 10;
detention-facility siting rules 10 / 7 / 4.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass with its own method; it
does not redo it.

1. **Search** ([`rerun_search.sql`](rerun_search.sql)): `search.sql`'s two queries, unchanged, as one
   query over the whole live index (577,552 items, `superseded_at IS NULL`): 793 hits (358 + 435).
2. **Old hit set.** `triage.csv` lists only kept ids, so the first pass's raw hits were rebuilt by
   time: hits first seen at or before 2026-12-03T08:15:35.678Z (the latest `first_seen_at` among the
   kept items) number exactly 349 (118 + 231), the README's count; the next hit was first seen at
   08:26. All 151 kept ids are in that set and none is superseded, so no first-pass row changes.
   **444 new hits** ([`rerun_hits.txt`](rerun_hits.txt): id, query, snapshot, platform, government,
   date; no titles).
3. **Triage** ([`rerun_triage.csv`](rerun_triage.csv): ids, decision and class or reason; no titles).
   All 444 titles were read by hand with the first pass's rules (long titles read in full). **180
   kept**; 264 dropped: general immigrant services and programs not tied to enforcement in the title
   (58, such as Cash Assistance Program for Immigrants agreements, refugee grants, Welcoming America
   commissions and immigrant legal-aid allocations), "ICE" as ice rinks, snow and ice or an ice storm
   (22), "Sanctuary" as a place or organization (35), Florida Statutes 287.055 procurement (12),
   general Homeland Security grants (19), Citrus Co.'s jail-operator contract monitoring (14),
   proclamations and Welcoming Week (19), minutes (17), closed sessions (5), public comment by named
   residents (9), omnibus legislative reports with immigration as one sub-item (4), local
   service agreements (5) and other subjects (45). Judgement calls, following first-pass precedent:
   Ontario Co. NY entries where a supervisor brings a resident's concern about ICE are kept as
   `discussion` (as ie-0098), with the resident's name removed; Lynchburg VA "hear from a citizen"
   entries are dropped as public comment; welcoming and "affirming support" resolutions are kept as
   `resolution_statement` (as Toledo's); The GEO Group land and lease items at Hobbs NM and Big Spring
   TX and the Hyattsville MD relief fund are dropped because their titles name no immigration tie.
4. **Rows** ([`rerun_build.py`](rerun_build.py)): ie-0001 to ie-0151 pass through byte for byte
   (except ie-0098's `matter_key`, step 7); ie-0152 to ie-0331 are appended with `build.py`'s column logic and order. The fields come from
   each item's stored answer parsed with the meeting loader's own parser
   (`@gap-map/core` `parseAgendaItems`); title length, outcome, action, matter and item number were
   checked equal to D1 for all 180. New 287(g) agencies are added to `agreement_agencies.csv` under
   the spelling ICE's list uses.
5. **Verification.** Stored: the 150 answers behind the new rows were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic): 150 / 150 sha256 equal
   `source_snapshots`, and `quote_check.py` found 180 / 180 quotes word for word. Live: a
   `random.seed(20261203)` order of the new rows' answers, fetched with `check-fetch.mjs
--min-delay-ms 5000` (robots.txt read first, no wall, no refusal): 9 webapi.legistar.com answers
   (10 rows) byte-identical to the stored copies; 17 CivicClerk answers on 13 hosts (18 rows), quotes
   found (CivicClerk stamps the current time, so bytes differ). 28 / 28.
6. **ICE cross-reference** re-run from the stored ICE file (read back through the api's receipts
   route, sha256 `0aac855c…68d1` unchanged; no request to ice.gov) against the 561 governments and
   their full 2026 windows; see the section below.
7. **Privacy.** Names of private people in the new quotes (people killed or detained, residents
   whose comments a supervisor introduced) are `[name removed]`, from a names list kept outside the
   repo (`REDACT_FILE`). Officials acting in office and Brookline's Town Meeting Member petitioners
   stay. `matter_key` lowercases the title for CivicClerk rows, so the new keys are built from the
   redacted title; the re-run found one first-pass key (ie-0098) still carrying a resident's name
   and `rerun_build.py` replaced it there (the only change to a first-pass row). Keys built from a
   redacted title can merge two residents' entries, so Ontario Co.'s count of discussion matters is
   a floor.

| Step                                       | First pass                            | After re-run                                     |
| ------------------------------------------ | ------------------------------------- | ------------------------------------------------ |
| Live items searched                        | 209,126 in 558 governments            | 577,552 in 561 governments                       |
| Raw hits (`search.sql`)                    | 349                                   | 793 (444 new)                                    |
| Kept rows                                  | 151                                   | 331                                              |
| Matters                                    | 105                                   | 252                                              |
| Governments with a row                     | 44                                    | 91                                               |
| States                                     | 19                                    | 26                                               |
| Population of those governments            | 19.0M                                 | 26.9M                                            |
| Stored check (sha256 = D1, quote found)    | 151 / 151 (118 answers)               | + 180 / 180 (150 / 150 answers)                  |
| Live check                                 | 36 / 36                               | + 28 / 28 (10 Legistar identical, 18 CivicClerk) |
| GETs, webapi.legistar.com                  | 20                                    | + 10 (1 robots.txt + 9 answers)                  |
| GETs, CivicClerk / eScribe                 | 11 answers / 0                        | + 30 (13 robots.txt + 17 answers) / 0            |
| GETs, ice.gov                              | 1 (the stored 287(g) file)            | + 0 (stored file reused)                         |
| ICE agreements held by indexed governments | 92 in 65 governments, 2 in the window | 94 in 66 governments, 19 in the window           |

Platform window of the index the re-run searched (live items; "before" = first seen at or before the
first pass's read):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      142,497 |
| CivicClerk | 316,319 |         394 | 2026-01-01 to 2026-12-22 |       64,818 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        1,689 |

The "before" items now total 209,004, 122 fewer than the first pass's 209,126: items superseded since
(the Legistar and CivicClerk reshapes); none of them was a hit. No eScribe item matched either query.

**Not done (proposed).**

- A fresh ICE 287(g) snapshot (1 GET to ice.gov with robots.txt, stored to R2 with
  `research-snapshots.mjs`): would show whether Lubbock Co.'s constables, Oklahoma Co., Holly Springs
  and the 13 governments' window agreements have moved, and whether Erath Co.'s Jail Enforcement
  Model withdrawal shows.
- Outcomes for the 133 new rows with none recorded: Legistar matter histories for the 25 new
  Legistar matters without an outcome (~26 webapi.legistar.com GETs with robots.txt, once the
  roll-call pass frees the host) and CivicClerk minutes for the 88 meetings behind the other 106
  rows (29 hosts, ~117 GETs with robots.txt).
- Attachments for the detention and 287(g) rows (McLennan's ten IGSA modifications, Cumberland's
  amended U.S. Marshals agreement, Pearl River, Polk): terms, bed counts and rates (~25 file GETs).

## Method

1. **Search ODW's own data, not the platforms.** Two read-only D1 queries (`search.sql`) over
   `agenda_items.title`. The agenda-items index holds Legistar (156 governments, meetings from
   2026-01-02), CivicClerk and eScribe (402, from 2026-10-03), through mid-December 2026. No request
   went to a meeting platform for the search.
2. **Terms.** From the brief: 287(g), ICE / Immigration and Customs Enforcement, Enforcement and
   Removal Operations, detainers, intergovernmental service agreements (IGSA), detention, CoreCivic,
   GEO Group, sanctuary, welcoming, TRUST/TRUTH Act, deportation, immigration. The capitalised word
   `ICE` is matched case-sensitively so "snow and ice" and "Ice Age Trail" drop out.
3. **Triage by hand.** All 349 titles were read. Kept: an action, report, hearing, policy, contract or
   funding item whose title ties it to immigration enforcement. Dropped: road and jail-bed IGSAs with
   other local governments, Welcoming Week and heritage-month proclamations, "Sanctuary" as a place
   name, general immigrant services (naturalization, legal aid not tied to removal, refugee health),
   general Homeland Security grants (HSGP, UASI, Operation Stonegarden, the Homeland Security Task
   Force overtime agreements), closed-session litigation notices, census and voting items, minutes,
   and public-comment entries by named residents. Toledo's "Welcoming and Inclusive Community"
   resolution is kept because the brief names welcoming resolutions; its title does not mention
   immigration.
4. **Verify against the stored source.** Each item came from an agenda answer ODW already holds byte
   for byte in R2 (`civic-sources`, `sources/agenda_items_<platform>/...`), registered in
   `source_snapshots`. `read_stored.mjs` read all 118 answers back through the api
   (`GET /admin/agenda-items/snapshot/:id`, no platform traffic): all 118 match their recorded
   sha256. `quote_check.py` found every item's text word for word in its answer (151 / 151).
5. **Verify against the live record.** `projects/gap-map/scripts/check-fetch.mjs` (robots.txt read
   before every request, at least 5 s per host, walls recorded and never worked around) re-fetched
   all 11 CivicClerk answers and a seeded random 20 of the 107 Legistar answers (seed 20261203; 20
   requests to `webapi.legistar.com`, under the 25 agreed). No wall, no robots refusal. All 36 items
   in those answers were found. CivicClerk answers are generated per request (`live_same_bytes = no`);
   all 20 Legistar answers were byte-identical to the stored copy.
6. **ICE's 287(g) list.** ICE's participating-agencies spreadsheet (linked from
   ice.gov/identify-and-arrest/287g, "As of December 3, 2026": 2,840 agreements) was fetched once
   with `check-fetch.mjs` (robots honoured). Its URL, sha256, size and fetch time are in
   `ice_287g_snapshot.csv`. `build.py` looks up the agency each 287(g) item names
   (`agreement_agencies.csv`); `crossref.py` lists every agreement held by an indexed government's
   own agency (a county's sheriff, constable or attorney; a city's police or marshal), matched by
   state and name prefix.
7. **Classify.** One reader set `cls` from the item text. No second reader.

### Raw sources

Agenda rows: `snapshot_row`, `snapshot_sha256` and `r2_key` point at the raw answer stored in R2 and
registered in `source_snapshots` before this pilot (`.claude/rules/sources.md`). The live re-fetches
are a check; their sha256 is in `live_sha256`, the files are not stored.

**ICE spreadsheet: stored.** The exact bytes this pilot read (fetched 2026-12-03T08:22:48Z, sha256
`0aac855c…68d1`, 316,503 bytes) are in R2 at
`sources/immigration_enforcement_research/2026-12-03/ice_287g_participating_agencies.bin` and
registered as `source_snapshots` row 109041 (`snapshots.csv` in, `archive.csv` out, via
`research-snapshots.mjs --topic immigration_enforcement`, from the same fetch: no second request).
The `.bin` extension is the script's default for content types it does not name; the file is
an XLSX. ICE updates the file in place under the same URL, so a later download will differ.

## `evidence.csv`

| Column                                                                      | Meaning                                                                                                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `row_id`                                                                    | `ie-0001` … sorted by state, government, date                                                                |
| `state`, `government`, `population`, `gov_id`                               | Census of Governments name and population; `governments.id` in the civic directory                           |
| `platform`                                                                  | `legistar` or `civicclerk` (no eScribe item matched)                                                         |
| `cls`                                                                       | See below                                                                                                    |
| `date`, `body`, `item_number`                                               | Meeting date and body as the platform gives them                                                             |
| `matter_file`, `matter_type`                                                | The platform's file number and type                                                                          |
| `action`, `outcome`, `outcome_raw`                                          | The recorded action and result (`passed` / `failed` / `other`; blank = nothing recorded). One row per motion |
| `votes`, `vote_attribution`                                                 | Named-vote counts as stored (`yes:7;no:1`); `inherited` = taken on a consent block                           |
| `counterparty`                                                              | Agencies or companies the item text names (`counterparties.csv`)                                             |
| `amount`, `term`                                                            | Dollar figures and a date range, only when the item text states them                                         |
| `ice_287g_list`                                                             | For 287(g) items: the named agency's rows in ICE's list (agency / model / signed), or `not listed`           |
| `matter_key`                                                                | Groups one matter across meetings (Legistar matter id, else platform + tenant + normalized title)            |
| `evidence`, `source_file`                                                   | Public page (Legistar matter or meeting page); the agenda answer the quote is in                             |
| `quote`                                                                     | The item text as published; names of private individuals replaced by `[name removed]` (`redact.txt`)         |
| `agenda_item_id`, `snapshot_row`, `snapshot_sha256`, `r2_key`, `fetched_at` | The item and its stored raw answer                                                                           |
| `stored_check`                                                              | `sha_match+exact`: stored bytes match the recorded sha256 and the quote is in them                           |
| `live_check`, `live_sha256`, `live_same_bytes`                              | Re-fetch of 2026-12-03: `exact` or `not_rechecked`                                                           |

**Classes (`cls`).** `agreement_287g` (287(g) memoranda and service agreements with ICE),
`detention_contract` (IGSAs and contracts to hold people for ICE, operator subcontracts),
`funding_enforcement` (287(g) revenue and budget transfers, ICE/HSI overtime, the DOJ BIDEN program,
SCAAP, Texas's Sheriff Immigration Law Enforcement grant), `cooperation_policy` (ordinances,
resolutions and administrative policies setting how the government works with immigration
authorities, including limits on property use and information sharing and SB 580 policies),
`facility_siting` (moratoria, land-use rules and directions on detention facilities),
`resolution_statement` (resolutions, proclamations and requests addressed to other governments or
agencies), `oversight_review` (detainer reports, TRUTH Act forums, information requests, hearings,
implementation updates), `discussion` (presentations and updates without a stated action),
`response_services` (funding for services the title ties to enforcement: deportation defense, legal
defense funds, rapid-response monitoring, signage). The first pass found no item repealing a 287(g)
agreement, detention contract or cooperation policy; the re-run found two steps back: Erath Co. TX
let its sheriff withdraw from the 287(g) Jail Enforcement Model (2026-05-26, passed) before approving
a 287(g) service agreement (ie-0284, ie-0285), and Cumberland Co. ME modified its U.S. Marshals
agreement to exclude ICE detention at the county jail (ie-0227).

## Precision

- **Search precision:** 151 of 349 hits kept (43%). Most drops were general immigrant services,
  general Homeland Security grants and road IGSAs.
- **Verification:** 151 / 151 against the stored raw answer; 36 / 36 against the live record.
- **Classification:** one reader. Borderline calls: Baldwin Co.'s "Service Agreement ... for
  Enforcement and Removal Operations" counted as `agreement_287g` (287(g) service agreements cover
  reimbursement); Hernando Co.'s BIDEN application funds drones but counts as `funding_enforcement`
  because the program is named for immigration-related costs; Santa Barbara's April hearing covers
  both property use and elections and is `cooperation_policy`; the Monterey Co. and San Mateo Co.
  moratoria name "detention facilities and correctional facilities" without the word immigration and
  are kept as `facility_siting`.

## Cross-reference with ICE's 287(g) list

Re-run on 2026-12-03 from the stored ICE file (`source_snapshots` 109041, no new download) against
the 561 governments the index now holds, each with its January-to-December agenda window.

- **Agenda items vs the list.** Of the 9 governments with a 287(g) agreement item, ICE lists the
  named agency for 6: Baldwin Co. AL, Brazoria Co. TX, Erath Co. TX, McLennan Co. TX (Task Force
  Model signed 2025-12-12; the court ratified it 2026-01-06), Polk Co. TX (Warrant Service Officer)
  and Pearl River Co. MS (signed 2026-06-02, the day after the board's vote), plus Galveston Co. TX's
  funding items for the sheriff and Constable Precincts 1, 2 and 4. Not listed on 2026-12-03: Lubbock
  Co. TX constables, Precincts 1, 2 and 4 (approved 2026-11-09), Oklahoma Co. OK sheriff (item
  2026-08-19, no outcome recorded) and Holly Springs GA police (item 2026-11-05, no outcome
  recorded). ICE's list shows signed agreements only, so a recent approval may not appear yet.
- **The list vs agenda items.** 94 agreements belong to 66 indexed governments (13.0M people); 19
  were signed inside the window ODW now holds agendas for, in 16 governments. Agenda items exist for
  Pearl River Co. MS and Erath Co. TX; Galveston Co. TX has 287(g) rows, but for its sheriff and
  constables, not the District Attorney's agreement signed in the window. The other 13 governments
  have no agenda item for the agreement (among them Harris Co. TX, Pottawatomie Co. OK, Fayette Co.
  TN, Lancaster Co. SC, Hancock Co. MS and Limestone Co. TX). A sheriff can sign a 287(g) agreement
  without a board vote, so agendas alone miss many agreements. Agendas add what the list lacks:
  votes, money and term where a board acts.
- 73 of the 94 were signed before 2026, outside every window.

## Limits and blind spots

- **Coverage.** 561 governments with API meeting platforms, skewed to large places and to
  California, Texas and the Midwest. AgendaCenter and self-hosted sites were not searched.
- **Window.** January to mid-December 2026 on every platform since the re-run (the first pass had
  CivicClerk and eScribe only from 2026-10-03). Nothing before 2026.
- **Titles only.** A contract titled "Agreement with the Department of Homeland Security" with ICE
  named only in the attachment is missed; so are jail-bed agreements titled by facility number.
- **Outcomes as recorded.** 191 of 331 rows have no outcome yet (future meetings, or platforms that do
  not record one). Each motion is its own row.
- **An outcome is the motion's, not the item's.** 7 rows whose motion only put the item off are `passed`. Read `action` beside it ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **Votes as stored.** Named votes exist for 32 rows; use the outcome and check the minutes.
- **ICE list matching** is by state and agency-name prefix; agencies of special districts, states and
  regional task forces are not mapped to a government.
- **Live check is a sample**: Legistar 20 of 107 answers (first pass) and 9 of 54 (re-run);
  CivicClerk all 11 (first pass) and 17 of 96 (re-run). The stored check covers every row.

## Files

- `evidence.csv` — the 331 rows. `ice_crossref.csv` — 94 ICE agreements held by indexed governments.
- Re-run: `rerun_search.sql` (the query and the old-hit cutoff), `rerun_hits.txt` (the 444 new hits:
  id, query, snapshot, platform, government, date; no titles), `rerun_triage.csv` (the decision for
  every new hit; ids and reasons only), `rerun_build.py` (appends the new rows).
- `summary.py` — every number here and in `SUMMARY.md`.
- `search.sql`, `export.sql`, `crossref.sql` — the D1 queries. `triage.csv` — kept ids with `cls`.
- `counterparties.csv`, `agreement_agencies.csv`, `redact.txt` — lookup lists (redact.txt only explains where the names list lives: outside the repo, passed as `REDACT_FILE`).
- `ice_287g_snapshot.csv` — the ICE file's URL, sha256, size, fetch time and snapshot row.
- `snapshots.csv`, `archive.csv` — the research-archive record of the stored ICE file.
- `read_stored.mjs`, `quote_check.py` — the two checks. `build.py`, `crossref.py` — write the CSVs.

**Reproduce.** Run `search.sql` with the D1 tool and read the titles; put kept ids in `triage.csv`;
export with `export.sql` to `items.json`; `ADMIN_SECRET=proxy-injected node read_stored.mjs items.json
STORED/`; `python3 -I quote_check.py items.json STORED/ qc_stored.json`; re-fetch `source_file` URLs
with `check-fetch.mjs`, save bodies as `<snapshot_id>.body` and run `quote_check.py` on them; fetch the
ICE file with `check-fetch.mjs`; `REDACT_FILE=NAMES.txt python3 -I build.py items.json qc_stored.json qc_live.json
live_shas.json STORED/stored.json ICE.xlsx`; run `crossref.sql` to `govs.json`;
`python3 -I crossref.py ICE.xlsx govs.json`; `python3 -I summary.py`.

## Next steps

- Live-check the other 87 Legistar answers (one GET each, 5 s apart) if a full live check is wanted.
- Read attachments for the kept matters to fill amounts, terms and bed counts.
- Re-run monthly against a fresh ICE file: new agreements in indexed governments become alerts.
