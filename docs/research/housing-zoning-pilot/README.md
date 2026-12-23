# Pilot: local housing and land-use decisions (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. It reuses the topic-pilot method
of the [surveillance-tech](../surveillance-tech-pilot/README.md) and
[tax-incentives](../tax-incentives-pilot/README.md) pilots. It searches the agenda items ODW
already holds, verifies each one against the stored raw answer, and re-fetches a share from the
official record. **Evidence: [`evidence.csv`](evidence.csv)**, 2,694 agenda-item rows: the first
pass's 1,129 plus 1,565 added by the re-run over the January to September 2026 backfill (see
"Re-run after the 2026 backfill"). There is a one-page summary for funders and journalists in
[`SUMMARY.md`](SUMMARY.md). Every number below comes from `summary.py` run over `evidence.csv`.

The file records what governments put on their agendas and what the platform recorded as the
outcome. It does not rate the policies or the decisions.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass with its own queries,
rules and codebook; it does not redo it.

1. **Search** ([`rerun_search.sql`](rerun_search.sql)): `search.sql`'s five queries, unchanged, as
   one query over the whole live index (577,029 items in 561 governments, `superseded_at IS NULL`),
   tagging each hit with the queries it matches: 4,559 distinct items (ADU 556, STR 838,
   inclusionary + camping 299, lot/parking 402, rezoning 2,523).
2. **Old hit set.** The first pass lists every rezoning candidate (`rezone_triage.csv`) but only the
   kept ids of the other four queries, so its raw hits were rebuilt: the 1,546 first-pass ids plus the
   hits of queries 1–4 first seen at or before 2026-12-03T10:12:30Z. That cut reproduces the README's
   counts exactly (211 / 323 / 151 / 149 / 1,171); the latest kept item was first seen at
   10:20:19Z, but 21 hits of queries 1, 2 and 4 first seen between 10:12:51 and 10:20:18 were never
   read, so they count as new. All 1,546 first-pass ids are still live hits: no first-pass row is
   superseded. **2,575 new hits** (ADU 345, STR 515, inclusionary + camping 148, lot/parking 253,
   rezoning 1,352; 38 match two queries) in 1,539 stored answers
   ([`rerun_hits.txt`](rerun_hits.txt): id and queries, no titles).
3. **Triage** ([`rerun_triage.csv`](rerun_triage.csv): id, queries, decision, topic, class,
   direction, rezoning fields or the reason; no titles). The 1,539 answers were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic) and every title was parsed with the
   loader's own parser and read by hand: the four policy queries with step 2's rules, the rezoning
   candidates with step 3's codebook (one reader, no subagent this time). **1,565 kept** (rezoning
   969, short-term rentals 269, ADU / middle housing 136, lot / parking 90, inclusionary 52, camping
   49), appended to `triage.csv`; 1,010 dropped: 543 permits, variances or appeals for one property
   (128 of them Monterey County's vacation-rental, ADU and inclusionary-unit permits),
   252 rezonings to commercial, office or business, 34 parking or lot rules not about housing
   (meters, schools, restaurants, EV charging, data centers), 23 to institutional uses, 19 to
   agricultural, 18 recreational camping, 16 whose stated reason is an existing use or a map
   correction (the Dane County rule: Lancaster County SC's non-conforming uses, York County SC's
   RMX-6 rezonings of 551 parcels "to eliminate their existing use nonconformity"), 15 mixed use with
   housing not stated, and 90 others (term in passing, comments, minutes, site plans filed as
   rezonings, development-flex and planned districts with housing not stated). Judgment calls,
   following first-pass precedent: withdrawn, deferred and continued rezonings are kept (the first
   pass kept them); single-parcel agricultural-to-residential rezonings are kept (Dane County
   precedent), but not those whose stated reason is an existing residence; closed sessions that list
   a short-term rental suit are kept as `litigation` with the other plaintiffs' names removed;
   prezonings on annexation are kept, with `County` as the from-district (first-pass row 21680).
   Directions: a rezoning with any non-residential or agricultural part in its from-districts is
   `nonres_to_res`; from-districts not stated is `new_pd`, as in the first pass.
4. **Rows** ([`rerun_build.py`](rerun_build.py)): hz-0001 to hz-1129 pass through line for line
   except for the privacy fixes in step 7; hz-1130 to hz-2694 are appended with `build.py`'s column
   logic and order from `export.sql`'s columns (exported in three id ranges with
   `rerun_search.sql`'s hit set; every exported title equals the one parsed from the stored answer).
   34 first-pass matters gain earlier or later meetings (131 new rows share a first-pass
   `matter_key`); the first-pass rows are not edited for that.
5. **Verification.** Stored: the 1,017 answers behind the new rows: 1,017 / 1,017 sha256 equal
   `source_snapshots`, and `quote_check.py` found 1,565 / 1,565 quotes word for word. One CivicClerk
   answer (Baldwin Park CA) puts zero-width spaces inside a word of the title; `quote_check.py` now
   drops zero-width characters before comparing (the only change to it; first-pass results are
   unaffected). Live: a `random.seed(20261203)` order of the new rows' answers, fetched with
   `check-fetch.mjs --min-delay-ms 5000` (robots.txt read first, no wall, no refusal):
   webapi.legistar.com 9 answers (16 rows), all byte-identical to the stored copy; CivicClerk 16
   answers on 14 hosts (19 rows), every quote found (CivicClerk answers are generated per request,
   so bytes differ). 35 / 35. No eScribe answer fell inside the sample.
6. **GETs.** webapi.legistar.com: 10 (1 robots.txt + 9 answers), the cap. CivicClerk: 30 (14
   robots.txt + 16 answers), the cap. eScribe: 0. The stored answers were read through the api.
7. **Privacy.** Names of private people in the new rows (applicants, owners, petitioners, agents and
   consultants named as people, presenters whose role the title does not give, plaintiffs listed with
   a closed session) are `[name removed]` in `quote`, `action` and `matter_key`, from a names list
   kept outside the repo (`REDACT_FILE`; 235 new rows). Companies, LLCs, trusts named only as firms,
   officials and staff acting in office, and council members' recorded votes stay. Every first-pass
   row was scanned again (`quote`, `action`, `matter_key`, and `rezone_triage.csv`'s notes and
   districts). Found and fixed from a second list kept outside the repo (`FIRST_PASS_REDACT_FILE`):
   19 CivicClerk / eScribe `matter_key`s still held names their quotes had removed, because
   `build.py` built them from the unredacted title (rebuilt from the redacted quote; matter count
   unchanged at 770); 29 quotes kept private names: applicants or agents (hz-0038–0040, hz-0041–0042,
   hz-0813), presenters whose role is not given (hz-0428–0429, hz-0918), a clerk's note signature
   (hz-0783, hz-0785–0788), petitioners' names on Brookline warrant articles (hz-0459, hz-0461; the
   first pass had removed them in hz-0462), surname project names (hz-0933–0935, hz-0942) and family
   trusts named for a family (hz-0509, hz-0631, hz-0666, hz-0681, hz-0732, hz-1067, hz-1073, hz-1074,
   hz-1087). `rezone_triage.csv` holds no names.

| Step                                    | First pass                            | After re-run                                           |
| --------------------------------------- | ------------------------------------- | ------------------------------------------------------ |
| Live items searched                     | 243,153 in 558 governments            | 577,029 in 561 governments                             |
| Raw hits (`search.sql`, per query)      | 2,005 (211 / 323 / 151 / 149 / 1,171) | 4,618 (556 / 838 / 299 / 402 / 2,523); 2,575 new items |
| Kept rows                               | 1,129                                 | 2,694                                                  |
| Matters                                 | 770                                   | 1,731                                                  |
| Governments with a row                  | 171                                   | 299                                                    |
| States                                  | 37                                    | 45                                                     |
| Population of those governments         | 35.0M                                 | 45.9M                                                  |
| Stored check (sha256 = D1, quote found) | 1,129 / 1,129 (672 answers)           | + 1,565 / 1,565 (1,017 / 1,017 answers)                |
| Live check                              | 312 / 312                             | + 35 / 35 (16 Legistar, 19 CivicClerk rows)            |
| GETs, webapi.legistar.com               | 20                                    | + 10 (1 robots.txt + 9 answers)                        |
| GETs, CivicClerk / eScribe              | 193 answers                           | + 30 (14 robots.txt + 16 answers) / 0                  |

Platform window of the index the re-run searched (live items; "before" = first seen at or before the
first pass's last kept item, 2026-12-03T10:20:19Z):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      175,996 |
| CivicClerk | 315,796 |         394 | 2026-01-01 to 2026-12-22 |       67,094 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        5,274 |

**What the new rows add.** 128 governments with no first-pass row; 995 new matters. The largest
rezonings by stated units: Chesterfield County VA's Taylor Ridge (677 units on 116.16 acres,
agricultural to C-3 with townhouse and multifamily uses, deferred twice, hz-2524), Hanford CA's
Copper Ridge annexation and prezone (650 units, recorded passed, hz-1302), Collier County FL's 341
Sabal Palm Road RPUD (423 units, hz-1491) and Chesterfield's Rivermont Multifamily (380 units on
former business and industrial land, hz-2526). Numbers for the whole file are in `SUMMARY.md` and
the counts below.

## Counts

After the re-run (first pass in brackets; the re-run's own steps are in the section above):

| Step                                                     | Count                                                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Agenda items searched (live, not superseded)             | 577,029 in 561 governments [243,153 in 558 governments, 49 states, 66.3M people]                             |
| Raw title hits (five queries)                            | 4,559 items; per query ADU 556, STR 838, inclusionary + camping 299, lot/parking 402, rezoning 2,523 [2,005] |
| Kept after reading every title (`triage.csv`)            | **2,694 rows** = 59% of hits [1,129 = 56%]                                                                   |
| Quote found in ODW's stored raw answer, sha256 unchanged | 2,694 / 2,694 (1,689 answers) [1,129 / 1,129, 672 answers]                                                   |
| Quote found in the official record re-fetched            | 347 / 347 [312 / 312: all 283 CivicClerk/eScribe rows + 29 Legistar rows]                                    |
| Matters (the same item across committee and council)     | 1,731 [770]                                                                                                  |
| Governments / states / people                            | 299 / 45 / 45.9M [171 / 37 / 35.0M]                                                                          |

By topic (rows / matters / governments / states):

| Topic                | Rows | Matters | Governments | States |
| -------------------- | ---: | ------: | ----------: | -----: |
| `rezoning`           | 1725 |     987 |         148 |     34 |
| `short_term_rental`  |  390 |     294 |         107 |     33 |
| `adu_middle`         |  237 |     202 |          80 |     28 |
| `lot_parking`        |  125 |      88 |          42 |     21 |
| `camping_encampment` |  122 |      85 |          40 |     12 |
| `inclusionary`       |   95 |      76 |          26 |      9 |

## Method

1. **Search ODW's own data, not the platforms.** Five read-only D1 queries (`search.sql`) ran over
   `agenda_items.title` for the terms in `terms.csv`, which come from the task brief. The
   agenda-items index holds Legistar (156 governments, meetings from 2026-01-02), CivicClerk (392)
   and eScribe (10), the last two from 2026-10-03, with meetings through 2026-12-22. No request
   went to a meeting platform for the search, so the Legistar backfill was not disturbed. The
   index grows daily: counts are as of 2026-12-03 10:00–11:00 UTC.
2. **Triage by hand: policy, not permits.** For ADUs, short-term rentals, inclusionary zoning,
   camping and lot/parking rules, every one of the 834 titles was read. Kept: ordinances and
   code amendments, moratoria, taxes and fees, programs, grants and contracts that carry out a
   policy, positions on state bills, litigation, and discussions or study sessions of a rule.
   Dropped: permits, variances and appeals for one property (an ADU in a backyard, one short-term
   rental licence, one parking waiver); recreational camping (park fees, campgrounds); public
   speakers' comment items; and items that only mention a term in passing. One audit pass then
   read the full text of every kept non-rezoning row that names an applicant or an address. It
   found 6 Lake Charles rows that were single short-term-rental permits, not rules, and dropped
   them. It also moved Hanford's Fargo Village PUD (1,146 units) to rezoning.
3. **Rezonings: a codebook, then a check.** One subagent read the full title of each of the 1,171
   rezoning candidates against a written codebook. Kept are map amendments or PUDs whose result
   allows housing: a residential target district, mixed use with dwellings stated, or units
   stated. Each kept row records direction, units, acres and the from/to districts.
   `rezone_triage.csv` gives the call on every candidate (yes 754 / no 374 / unclear 43, with a
   note). Two rules were tightened after review. Historic-overlay-only changes, lot-line shifts
   and permits filed as rezonings were dropped. So were Dane County petitions whose stated reason
   is "separating existing residence" or correcting the map (46 rows), because they add no
   housing.
4. **Verify against the stored source.** Each item came from an agenda answer ODW already holds
   byte for byte in R2 (`civic-sources`, `sources/agenda_items_<platform>/...`) and registered in
   `source_snapshots`. `read_stored.mjs` read all 672 answers back through the api
   (`GET /admin/agenda-items/snapshot/:id`, no platform traffic), and all 672 match the sha256
   recorded in `source_snapshots`. `quote_check.py` found every item's text word for word in its
   answer (1,129 / 1,129).
5. **Verify against the live official record.** `projects/gap-map/scripts/check-fetch.mjs`
   re-fetched every CivicClerk and eScribe answer (193 answers) and a seeded random 20 of the 479
   Legistar answers, a total of 20 requests to `webapi.legistar.com`, under the 25 agreed. It
   read robots.txt before every request, waited at least 5 s per host while the Legistar backfill
   ran, and recorded walls without working around them. `live_check.py` lists the URLs and maps
   the bodies back. All 216 requests were answered (0 walls, 0 robots refusals). The quote was found in all 312 items those answers carry. CivicClerk and eScribe answers are generated per request, so their bytes differ from the stored copy (`live_same_bytes = no`); all 20 Legistar answers (29 items) were byte-identical to the stored copy.
6. **Classify.** One reader set `topic`, `cls` and `direction` from the item text. There was no
   second reader.

### Raw sources

Every row's `snapshot_row`, `snapshot_sha256` and `r2_key` point at the raw answer that was stored
in R2 and registered in `source_snapshots` before this pilot. That satisfies
`.claude/rules/sources.md` with no new storage and no new research-archive topic. The live
re-fetches are a check, not a new source. Their sha256 is in `live_sha256`, and the files are not
stored: they duplicate answers already stored, and CivicClerk and eScribe generate each answer per
request, so a later re-fetch could not be matched to a recorded sha256. This is the ruling the
surveillance pilot followed.

## `evidence.csv`

| Column                                                    | Meaning                                                                                                                           |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `row_id`                                                  | `hz-0001` … sorted by state, government, date                                                                                     |
| `state`, `government`, `population`, `gov_id`             | Census of Governments name and population; `governments.id` in the civic directory                                                |
| `platform`                                                | `legistar`, `civicclerk` or `escribe`                                                                                             |
| `topic`                                                   | `rezoning`, `adu_middle` (ADUs, missing-middle housing), `short_term_rental`, `inclusionary`, `camping_encampment`, `lot_parking` |
| `cls`                                                     | See below                                                                                                                         |
| `direction`                                               | Only where the title says it; see below                                                                                           |
| `date`, `body`, `item_number`                             | Meeting date and body as the platform gives them                                                                                  |
| `matter_file`, `matter_type`                              | The platform's file number and type                                                                                               |
| `action`, `outcome`, `outcome_raw`                        | The recorded action and its result (`passed` / `failed` / `other`; blank = nothing recorded). One row per motion                  |
| `votes`, `vote_attribution`                               | Named-vote counts on the item as stored (`yes:7;no:1`); `inherited` = taken on a consent block                                    |
| `units`, `acres`, `from_zone`, `to_zone`                  | Rezonings only: dwelling units or lots and acreage stated in the title, and the districts as written                              |
| `matter_key`                                              | Groups one matter across meetings (Legistar matter id, else platform + tenant + normalized title)                                 |
| `evidence`                                                | Public page: the Legistar matter, else the meeting's page                                                                         |
| `source_file`                                             | The agenda answer the quote is in                                                                                                 |
| `quote`                                                   | The item text as published, with private individuals' names replaced by `[name removed]`                                          |
| `agenda_item_id`                                          | `agenda_items.id`                                                                                                                 |
| `snapshot_row`, `snapshot_sha256`, `r2_key`, `fetched_at` | The stored raw answer                                                                                                             |
| `stored_check`                                            | `sha_match+exact`: stored bytes match the recorded sha256 and the quote is in them                                                |
| `live_check`, `live_sha256`, `live_same_bytes`            | Re-fetch of 2026-12-03: `exact`, `exact_windows`, `missing` or `not_rechecked`                                                    |

**Classes (`cls`).** `rezoning` (map amendment or PUD for specific land, or an area-wide map
change). `ordinance_rules` (code or ordinance amendments, drafts, first and second readings,
planning-commission recommendations). `moratorium`. `tax_fee` (excise and occupancy taxes, fee
schedules, in-lieu fees). `program_funding` (programs, grants, funds, pre-approved plans).
`program_contract` (contracts for enforcement software, outreach or cleanup, developer
agreements). `discussion` (study sessions, updates, briefings, hearing orders). `position_resolution`
(letters, positions on state bills, resolutions urging action). `litigation`.

**Direction.** Rezonings: `nonres_to_res` (from non-residential or agricultural to residential),
`res_to_denser`, `res_to_res` (same or lower density, or unclear), `new_pd` (planned development
with housing, from-district not stated). Other topics are filled only when the title says it:
`expand` (allow more, reduce or remove a minimum), `restrict` (prohibit, limit, moratorium),
`state_compliance`, `raise_requirement` / `lower_requirement` (inclusionary share or fee).

## Precision

- **Search precision:** 1,129 of 2,005 title hits kept (56%). Rezoning 754 of 1,171 after the
  review rules in step 3. The most precise query was inclusionary (43 of 45). The least precise was
  lot/parking (35 of 149), because most hits were waivers for one parcel.
- **Re-run precision:** 1,565 of 2,575 new title hits kept (61%); rezoning 960 of 1,352 new
  candidates. One reader for every title, no second reader and no re-read sample.
- **Rezoning triage:** a seeded random 30 of the subagent's kept rows were read again by hand. 28
  were right. Both errors were the Dane County "separating existing residence / correct map"
  pattern, which was then dropped by rule (46 rows).
- **Verification:** 1,129 / 1,129 against the stored raw answer; 312 / 312 against the live
  record. The stored check confirms provenance: the text is what the platform published when ODW
  read it. The live check confirms it is still what the government publishes.
- **Classification:** one reader, no second check. The audit in step 2 caught 6 permits misread
  as rules from truncated titles. Similar errors may remain in rows whose titles did not name an
  applicant or address.

## Limits and blind spots

- **Coverage.** The search covered 558 of the 17,128 governments with a meetings page (API
  platforms only), skewed to large places and 66.3M people. AgendaCenter and self-hosted sites
  were not searched.
- **Window.** Since the re-run, all three platforms run from January 2026 (the first pass had
  CivicClerk and eScribe only from 2026-10-03). How far back each government's agendas go still
  depends on what its platform publishes.
- **Titles only.** The search read item titles, not attachments or minutes. A rezoning filed as
  "Case Z-26-14, 1200 Main St" with the target district only in the staff report is missed. So
  is an ADU rule inside an omnibus "zoning code update".
- **Rezonings are skewed by who writes full titles.** Clark County NV (113 matters) and Dane
  County WI (63) put the districts in every title, while many cities do not. Counts of rezonings
  by state measure title habits as much as housing activity.
- **Units are understated.** Only 235 of 987 rezoning matters state units in the title (first
  pass: 138 of 480).
- **Outcomes are as recorded.** Many items have no outcome yet, or come from a platform that does
  not record one. Each motion is its own row, so "passed" can mean a continuance or a first
  reading.
- **An outcome is the motion's, not the item's.** 12 rows whose motion was to deny or reject the item are `passed`, and so are 21 that only put it off. Read `action` beside it ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **Votes as stored.** Named votes exist for 346 rows (first pass: 161). Some CivicClerk tallies belong to
  another motion on the item. Use the outcome, and check the vote in the minutes.
- **Excluded on purpose:** single-property permits, variances and appeals; recreational camping;
  homelessness services that do not name encampments or camping.

## Privacy

Rezoning and permit titles often name residents who apply for or own land. The rezoning subagent
listed the private individuals in every kept title, and `build.py`
replaces those names with `[name removed]` in `quote` and `action`. Companies, LLCs and trusts
named only as entities, and officials acting in office, are kept. The name lists stay outside the
repository on purpose, because committing them would republish the names. `build.py` takes them
as arguments, and `redact.txt` explains this. 248 first-pass rows had a name removed; the re-run
removed names from 24 more first-pass rows and 235 new rows (step 7 of the re-run), so 507 rows
carry `[name removed]`. A scan of the final
quotes for applicant, owner and petitioner names found only an official acting in office (a
county tax assessor) and companies.

## Files

- `evidence.csv`: the 2,694 rows. `summary.py`: every number in this README and `SUMMARY.md`.
- Re-run: `rerun_search.sql` (the five queries as one, over the whole index), `rerun_hits.txt` (the
  2,575 new hits, ids only), `rerun_triage.csv` (the call on each), `rerun_build.py` (appends the
  new rows; first-pass rows pass through except the privacy fixes).
- `search.sql`: the five D1 queries. `export.sql`: the per-item export. `terms.csv`: terms
  and where they come from.
- `triage.csv`: the kept agenda-item ids with `topic`, `cls`, `direction` and the rezoning fields.
  `rezone_triage.csv`: the call on all 1,171 rezoning candidates.
- `read_stored.mjs`: reads the stored answers back and checks sha256 (`ADMIN_SECRET=proxy-injected`).
- `quote_check.py`: finds each quote in a set of raw answers. `live_check.py`: the re-fetch URL
  list and the mapping back. `build.py`: writes `evidence.csv`.

**Reproduce.** Run the queries in `search.sql` with the D1 tool, read the titles, and put the kept
ids in `triage.csv`. Export their rows with `export.sql` to `items.json` (the D1 tool's JSON).
Then run:

1. `ADMIN_SECRET=proxy-injected node read_stored.mjs items.json STORED/`
2. `python3 -I quote_check.py items.json STORED/ qc_stored.json`
3. `python3 -I live_check.py urls items.json urls.txt`
4. `node projects/gap-map/scripts/check-fetch.mjs --min-delay-ms 5000 --out LIVE_FETCH --urls urls.txt`
5. `python3 -I live_check.py collect items.json LIVE_FETCH LIVE live_shas.json`
6. `python3 -I quote_check.py items.json LIVE qc_live.json`
7. `python3 -I build.py items.json qc_stored.json qc_live.json live_shas.json STORED/stored.json NAMES.csv REDACT.txt`
8. `python3 -I summary.py`

## Next steps

- Read the staff reports for kept rezonings to fill in units and target districts. Today most
  matters state neither units nor final outcome.
- Re-run weekly over the agenda-items index as an alert feed: a query, no crawl.
- Extend to AgendaCenter PDFs and self-hosted meeting pages once their text is indexed.
