# Pilot: local decisions on police surveillance technology (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. Modelled on the
[data-center pilot](../datacenter-pilot/README.md): same evidence shape, same fetch etiquette.
**Evidence: [`evidence.csv`](evidence.csv)**, 753 agenda-item rows (342 from the first pass, 411
added by the re-run over the 2026 backfill, below). One-page summary for funders
and journalists: [`SUMMARY.md`](SUMMARY.md). Every number below and in the summary comes from
`summary.py` run over `evidence.csv`.

The file records what governments put on their agendas and what the platform recorded as the
outcome. It does not judge the technology or the decisions.

## Privacy pass (2026-12-23)

26 rows were removed because they only recorded that a resident or a group spoke, or was scheduled
to: st-0175, 0492, 0589 to 0591, 0613, 0614, 0704, 0709, 0712 to 0722, 0724 to 0727, 0729 and 0730.
Row ids are not reused; the items are out of `triage.csv`, and `rerun_triage.csv` marks them dropped. The current file:
753 rows, 545 matters, 229 governments, 42 states, 40.6 million people. **The sections below
describe the runs of 2026-12-03, so their counts are higher.**

## Counts

After the re-run over the 2026 backfill; the first pass's numbers are in the before/after table
below.

| Step                                                     | Count                                                           |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| Agenda items searched (live, not superseded)             | 577,029 in 561 governments, 49 states, 66.8M people             |
| Raw title hits (two queries, `rerun_search.sql`)         | 1,215 rows (732 + 483): 506 first pass + 709 new                |
| Kept after reading every title (`triage.csv`)            | **779 rows** (343 + 436)                                        |
| Quote found in ODW's stored raw answer, sha256 unchanged | 779 / 779                                                       |
| Quote found in the official record re-fetched            | 153 / 155 (105 first pass + 48 of 50 re-run; 2 edited upstream) |
| Matters (the same item across committee and council)     | 563                                                             |
| Governments / states / people                            | 229 / 42 / 40.6M                                                |

By technology (rows / matters / governments): ALPR 446 / 338 / 172; drones 99 / 84 / 57;
surveillance ordinances and oversight 88 / 43 / 15; real-time centers and police analytics
software 68 / 45 / 28; several at once 35 / 23 / 20; facial recognition 28 / 19 / 12; gunshot
detection 15 / 11 / 9. Cell-site simulators still appear only inside Vallejo's monthly
usage-report titles.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass with its own method; it
does not redo it.

1. **Search** ([`rerun_search.sql`](rerun_search.sql)): `search.sql`'s two queries, unchanged, as one
   query over the whole live index (577,029 items in 561 governments, `superseded_at IS NULL`):
   1,215 hits (732 + 483).
2. **Old hit set.** `triage.csv` listed only kept ids, so the first pass's raw hits were rebuilt by
   time: hits first seen at or before 2026-12-03T07:17:37.862Z (the latest `first_seen_at` among
   the kept items) number 506 (295 + 211), two fewer than the README's 508 (295 + 213); the two
   missing query-2 hits are most likely items superseded since (the "before" items below are 2,445
   fewer than the first pass searched). All 343 kept ids are in that set and none is superseded,
   so no first-pass row is dropped. **709 new hits** (437 + 272; [`rerun_hits.txt`](rerun_hits.txt):
   id and query, no titles).
3. **Triage** ([`rerun_triage.csv`](rerun_triage.csv): id, query, decision, technology and class or
   the reason, and the local-AI pilot's row for the same item; no titles). All 709 titles were read
   by hand with the first pass's rules (long titles read in full). **436 kept**, appended to
   `triage.csv`; 273 dropped: name collisions (Peregrine Services and Peregrine subdivisions,
   Clearview Library and plats, "Flock Fitness", "Flocktober", Stingray Chevrolet and Stingray
   Advisory Group, the UAS Rec Center, "malpractice" matching `alpr`, a parks director's surname
   in 24 Wimberley TX titles), non-police drones (shows, youth programs, inspection, spraying) and
   commercial drone-delivery hubs, plain security cameras, public-health surveillance, specialty
   licence plates and plate funds, counter-drone systems, parking-enforcement plate reading with no
   police role, cell-tower leases, omnibus lists (Roanoke VA's public-comment summaries, Cincinnati's
   budget-transfer ordinances) and titles that do not say which department. Judgement calls,
   following first-pass precedent: public comment naming a technology was kept as `discussion`
   with the speakers' names removed (dropped on 2026-12-23, see above); Vallejo's Surveillance Advisory Board items on
   its work plan, audits and media review are kept, its training, speaker and volunteer items are
   dropped; Flock camera trailers count as ALPR (Oak Brook precedent); Hallandale Beach's parking
   ALPR is kept because police staff it, Palm Beach's and Coral Gables' are not.
4. **Rows** ([`rerun_build.py`](rerun_build.py)): st-0001 to st-0343 pass through byte for byte
   (except three first-pass names, step 7); st-0344 to st-0779 are appended with `build.py`'s column
   logic and order from `export.sql` run over the 436 kept ids. `vendors.csv` gained Skydio, Gtechna
   and Noxaero for the new rows; the first-pass rows' `vendor` column is unchanged.
5. **Verification.** Stored: the 345 answers behind the new rows were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic): 345 / 345 sha256 equal
   `source_snapshots`, and `quote_check.py` found 436 / 436 quotes word for word. Live: a
   `random.seed(20261203)` order of the new rows' answers, fetched with `check-fetch.mjs
--min-delay-ms 5000` (robots.txt read first, no wall, no refusal): 9 webapi.legistar.com answers
   (11 rows), 8 byte-identical to the stored copy; the ninth, Ledyard CT's 2026-09-23 meeting, has
   since been edited upstream (its two motion items now carry a status-update title), so those two
   quotes are `missing` live and stand on the stored copy; 17 CivicClerk answers on 13 hosts (39
   rows), all quotes found (CivicClerk answers are generated per request, so bytes differ). 48 / 50.
   The new rows hold no eScribe item.
6. **Local-AI cross-reference.** 42 of the 436 new rows share an `agenda_items.id` with the local-AI
   pilot's current `evidence.csv` (`local_ai_row` in `rerun_triage.csv`): Vallejo's usage reports
   and facial-recognition items, Orange Beach's and North Port's, Amarillo's and Galveston's
   Clearview AI items, Maui's Bill 112, Macon-Bibb's, Newark's, North Richland Hills', Roanoke's and
   Milwaukee's gunshot-detection items, Milwaukee and Milwaukee Co.'s facial-recognition items,
   Greenwood Village, Jackson Co. MI's Axon AI and Fusus items and Palm Beach's Axon contract. The
   local-AI file's `surveillance_pilot_row` for those 42 rows predates this re-run and is blank; it
   is not edited here.
7. **Privacy.** Names of private people in the new quotes (public commenters, a petitioner, a
   vendor's presenter, presenters whose role the title does not give) are `[name removed]`, from a
   names list kept outside the repo (`REDACT_FILE`). Officials and staff acting in office stay.
   `matter_key` lowercases the title for CivicClerk rows, so the new keys are built from the
   redacted title. Every first-pass column was scanned again: st-0122's `matter_key` still carried
   the presenter's name its quote had removed, st-0046's quote kept an HOA guest's first name and
   st-0160's quote and key a presenter's first name; `rerun_build.py` replaces them from a second
   list kept outside the repo (`FIRST_PASS_REDACT_FILE`), the only change to first-pass rows.

| Step                                    | First pass                 | After re-run                           |
| --------------------------------------- | -------------------------- | -------------------------------------- |
| Live items searched                     | 197,639 in 558 governments | 577,029 in 561 governments             |
| Raw hits (`search.sql`)                 | 508 (295 + 213)            | 1,215 (709 new; 506 rebuilt as old)    |
| Kept rows                               | 343                        | 779                                    |
| Matters                                 | 224                        | 563                                    |
| Governments with a row                  | 105                        | 229                                    |
| States                                  | 28                         | 42                                     |
| Population of those governments         | 28.1M                      | 40.6M                                  |
| Stored check (sha256 = D1, quote found) | 343 / 343 (281 answers)    | + 436 / 436 (345 / 345 answers)        |
| Live check                              | 105 / 105                  | + 48 / 50 (11 Legistar, 39 CivicClerk) |
| GETs, webapi.legistar.com               | 20                         | + 10 (1 robots.txt + 9 answers)        |
| GETs, CivicClerk / eScribe              | 75 answers                 | + 30 (13 robots.txt + 17 answers) / 0  |

Platform window of the index the re-run searched (live items; "before" = first seen at or before the
first pass's last kept item):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      128,827 |
| CivicClerk | 315,796 |         394 | 2026-01-01 to 2026-12-22 |       64,678 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        1,689 |

The "before" items now total 195,194, 2,445 fewer than the first pass's 197,639: items superseded
since (the Legistar and CivicClerk reshapes); no kept item was among them.

**What the new rows add.** 124 governments with no first-pass row. Items to ban, end or pause a
system (outcomes in the `outcome` and `action` columns): Matanuska-Susitna Borough AK's ordinance
prohibiting ALPR (adopted), Redmond WA's council vote to end its Flock contract (approved), Ledyard
CT's motion asking the mayor to stop Flock data collection (approved on its sixth agenda), Appleton
WI's Flock termination recommendation (approved), Milwaukee Co. WI's resolution to remove Flock
Condor cameras from parks (adopted as amended), North Branch MN's pause of its Flock installation
(5-0), Monroe Co. MI's and Ingleside TX's termination items and Medford MA's proposed face
surveillance ban (no outcome recorded), Lynchburg VA's resolution on pausing its 15 fixed Flock
cameras (a substitute motion), and Roanoke VA's 7-0 repeal of the gunshot-sensor permit it had
granted 5-2 in April (votes as the titles give them). Contracts and grants: Bristol CT's
$4,030,952.09 Axon plan with LPRs, drones and Fusus streams, Newark NJ's ShotSpotter subscription
(up to $1,868,893 a year, adopted), Santa Clara CA's $2,802,002 Peregrine platform (adopted, then
reconsidered), Macon-Bibb GA's ShotSpotter agreement ($524,000 a year, 9 yes); Monterey Co. CA's
ten-year Flock subscription was pulled at $2,781,000 and denied at $1,701,000. Rules: San Jose CA's
ALPR data protocols, Maui Co. HI's Bills 112 (facial recognition) and 113 (LPR data), Carey ID's
surveillance-technology ordinance and Brookline MA's two surveillance by-law articles.

**Not done (proposed).**

- Outcomes for the new rows with none recorded: Legistar matter histories for the new Legistar
  matters without an outcome (~60 webapi.legistar.com GETs with robots.txt, once the roll-call pass
  frees the host) and CivicClerk minutes for the meetings behind the other rows (~100 hosts, ~250 GETs
  with robots.txt).
- A wider live sample of the new rows (the re-run checked 50 of 436; ~110 more answers on ~90 hosts,
  ~200 GETs).
- A second reader for the re-run's classification, and the local-AI pilot's `surveillance_pilot_row`
  refreshed for the 42 shared items (a local-AI change, no GETs).

## Method

1. **Search ODW's own data, not the platforms.** Two read-only D1 queries (`search.sql`) over
   `agenda_items.title` for the terms in `terms.csv`. The agenda-items index holds Legistar (156
   governments, meetings from 2026-01-02), CivicClerk (392) and eScribe (10, both from 2026-10-03),
   through 2026-12-22. No request went to any meeting platform for the search, so the Legistar
   backfill worker was not disturbed.
2. **Term and vendor lists from public sources.** Technology terms come from the EFF Atlas of
   Surveillance and the ACLU's Community Control Over Police Surveillance (CCOPS) page (both
   fetched 2026-12-03 with `check-fetch.mjs`; each term's source is in `terms.csv`) and the task
   brief. Vendor names (`vendors.csv`) are companies whose products these terms name; the vendor
   column is filled only when the name appears in the item text.
3. **Triage by hand.** Every one of the 508 titles was read. Kept: police or sheriff use of the
   listed technologies, the contracts, renewals, grants, data-sharing agreements, policies,
   bans, terminations and oversight items about them. Dropped: name collisions (FlockFest,
   Peregrine Ridge, Clearview Library, a person's name, Stingray Chevrolet), specialty licence
   plates, cell-tower leases, public-health "surveillance", drones for fire, GIS, mosquito control,
   airports or hobby rules, counter-drone systems, plain security cameras, approvals of minutes,
   and titles that do not say which department (Salinas UAV funding, Polk Co sUAS grant, San
   Bernardino Axon UAS contract, Winnebago drone team). `triage.csv` lists each kept id with its
   technology and class.
4. **Verify against the stored source.** Each item came from an agenda answer ODW already holds
   byte for byte in R2 (`civic-sources`, `sources/agenda_items_<platform>/...`) and registered in
   `source_snapshots`. `read_stored.mjs` read all 281 answers back through the api
   (`GET /admin/agenda-items/snapshot/:id`, no platform traffic): all 281 have the sha256
   recorded in `source_snapshots`. `quote_check.py` found every item's text word for word in its
   answer (343 / 343).
5. **Verify against the live official record.** `projects/gap-map/scripts/check-fetch.mjs`
   (robots.txt read before every request, at least 2 s per host, walls recorded and never worked
   around) re-fetched every CivicClerk and eScribe answer (75 URLs) and a seeded random 20 of the
   206 Legistar answers (20 requests to `webapi.legistar.com`, under the 25 agreed). No wall, no
   robots refusal. The quote was found in all 105 items those answers carry. CivicClerk and eScribe
   answers are generated per request, so their bytes differ from the stored copy
   (`live_same_bytes = no`); 19 of 21 Legistar items were byte-identical, 2 had been edited
   upstream.
6. **Classify.** One reader set `tech` and `cls` from the item text. No second reader.

### Raw sources

Every row's `snapshot_row`, `snapshot_sha256` and `r2_key` point at the raw answer stored in R2 and
registered in `source_snapshots` before this pilot, which satisfies `.claude/rules/sources.md`
with no new storage and no cost. The live re-fetches are a check, not a new source: their sha256
is in `live_sha256`, the files are not stored. They stay unstored (decided 2026-12-03, when the
research archive gained a `surveillance_tech_research` topic): they duplicate answers already
stored, and CivicClerk and eScribe generate each answer per request, so a later re-fetch could
not be matched to the recorded sha256.

## `evidence.csv`

| Column                                                    | Meaning                                                                                                                                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `row_id`                                                  | `st-0001` … sorted by state, government, date                                                                                                                                                                             |
| `state`, `government`, `population`, `gov_id`             | Census of Governments name and population; `governments.id` in the civic directory                                                                                                                                        |
| `platform`                                                | `legistar`, `civicclerk` or `escribe`                                                                                                                                                                                     |
| `tech`                                                    | `alpr`, `drone`, `rtcc_analytics` (real-time centers, Peregrine-type data platforms, video analytics), `gunshot`, `facial_recognition`, `surveillance_general` (ordinances and oversight across technologies), `multiple` |
| `cls`                                                     | See below                                                                                                                                                                                                                 |
| `date`, `body`, `item_number`                             | Meeting date and body as the platform gives them                                                                                                                                                                          |
| `matter_file`, `matter_type`                              | The platform's file number and type                                                                                                                                                                                       |
| `action`, `outcome`, `outcome_raw`                        | The recorded action and its result (`passed` / `failed` / `other`; blank = nothing recorded yet). One row per motion: an amendment that passed and a final vote that failed are two rows                                  |
| `votes`, `vote_attribution`                               | Named-vote counts on the item as stored (`yes:7;no:1`); `inherited` = taken on a consent block. Shown as stored, see Limits                                                                                               |
| `amount`, `vendor`                                        | Dollar figures and vendor names found in the item text (`vendors.csv`)                                                                                                                                                    |
| `matter_key`                                              | Groups one matter across meetings (Legistar matter id, else platform + tenant + normalized title)                                                                                                                         |
| `evidence`                                                | Public page: the Legistar matter, else the meeting's page                                                                                                                                                                 |
| `source_file`                                             | The agenda answer the quote is in                                                                                                                                                                                         |
| `quote`                                                   | The item text as published; names of private individuals replaced by `[name removed]` (`redact.txt`)                                                                                                                      |
| `agenda_item_id`                                          | `agenda_items.id`                                                                                                                                                                                                         |
| `snapshot_row`, `snapshot_sha256`, `r2_key`, `fetched_at` | The stored raw answer                                                                                                                                                                                                     |
| `stored_check`                                            | `sha_match+exact`: stored bytes match the recorded sha256 and the quote is in them                                                                                                                                        |
| `live_check`, `live_sha256`, `live_same_bytes`            | Re-fetch of 2026-12-03: `exact`, `missing` (edited upstream) or `not_rechecked`                                                                                                                                           |

**Classes (`cls`).** `contract_new` (purchase, award, new agreement, pilot), `contract_renewal`
(renewal, amendment, extension, change order), `funding_grant` (grant application or acceptance,
budget line, bond), `data_sharing` (MOU or intergovernmental agreement on data or shared use),
`policy_rules` (use policies, retention rules, ordinances regulating use), `ban_or_end`
(prohibition, termination, removal, defunding), `oversight_review` (audits, annual reports, use
reports, oversight bodies, hearings), `discussion` (presentations, updates, public input),
`other_resolution` (resolutions of support or opposition, urging legislation, grand-jury
responses).

## Precision

- **Search precision:** first pass 343 of 508 title hits kept (67.5%); re-run 436 of 709 (61.5%).
  Most drops were name collisions,
  public-health surveillance and non-police drones.
- **Verification:** 779 / 779 against the stored raw answer; 153 / 155 against the live record
  (the two misses are Ledyard CT items edited upstream since ODW read them).
  The stored check confirms provenance (the text is what the platform published when ODW read
  it); the live check confirms it is still what the government publishes.
- **Classification:** one reader, no second check. Borderline calls: Dallas's Verkada video
  platform counted as `rtcc_analytics`; Salem's temporary event cameras and Medford's fire-department
  drone policy counted because each is an approval under the city's surveillance ordinance.

## Limits and blind spots

- **Coverage.** 561 of the 17,128 governments with a meetings page (count from the data-center
  pilot; API platforms only),
  skewed to large places; 66.8M people. AgendaCenter and self-hosted sites were not searched.
- **Window.** After the re-run, Legistar, CivicClerk and eScribe from January 2026 (first pass:
  CivicClerk and eScribe only from 2026-10-03). Governments that joined a platform late, and
  meetings the backfill did not reach, are still missing.
- **Titles only.** The search read item titles, not attachments or minutes. A contract filed as
  "Purchase of public safety software" with Flock named only in the attachment is missed.
- **Outcomes are as recorded.** Many items have no outcome yet (future meetings, or platforms that
  do not record one). Each motion is its own row, so "passed" can be an amendment or an emergency
  clause: Toledo's termination request (R-435-26) failed passage four times while its emergency
  clause motion passed. `SUMMARY.md` states each ban or termination outcome by hand from the
  `action` column.
- **An outcome is the motion's, not the item's.** 3 rows whose motion was to deny or reject the item are `passed`, and so are 12 that only put it off. Read `action` beside it ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **Votes as stored.** Named votes exist for 129 rows (67 first pass). Some CivicClerk tallies disagree with the
  recorded outcome (Poughkeepsie R-26-66: outcome passed, stored tally 4 yes, 5 no), probably
  because the vote belongs to another motion on the item. Use the outcome, check the vote in the
  minutes.
- **Excluded on purpose:** counter-drone systems (Boston, Dallas, Harris Co and Pearl River Co
  C-UAS grants), plain security cameras, fire-department drones, body cameras.
- **Cell-site simulators and facial recognition** are rarely put on agendas by name; three
  facial-recognition items and one cell-site mention do not measure use.

## Files

- `evidence.csv` — the 753 rows. `summary.py` — every number in this README and `SUMMARY.md`.
- Re-run: `rerun_search.sql` (the query and the old-hit cutoff), `rerun_hits.txt` (new hit ids and
  query), `rerun_triage.csv` (decision per new hit, no titles), `rerun_build.py` (appends the new
  rows; first-pass rows pass through).
- `search.sql` — the two D1 queries. `export.sql` — the per-item export. `terms.csv`, `vendors.csv` — term and vendor lists with sources.
- `triage.csv` — kept agenda-item ids with `tech` and `cls`. `redact.txt` — how names are removed from quotes (the list stays outside the repo; `REDACT_FILE`).
- `read_stored.mjs` — reads the stored answers back and checks sha256 (`ADMIN_SECRET=proxy-injected`).
- `quote_check.py` — finds each quote in a set of raw answers. `build.py` — writes `evidence.csv`.

**Reproduce.** Run `search.sql` with the D1 tool and read the titles; put the kept ids in
`triage.csv`; export their rows with `export.sql` to `items.json` (the D1 tool's JSON);
`ADMIN_SECRET=proxy-injected node read_stored.mjs items.json STORED/`;
`python3 -I quote_check.py items.json STORED/ qc_stored.json`; re-fetch the `source_file` URLs
with `check-fetch.mjs` and run `quote_check.py` on those bodies; `REDACT_FILE=NAMES.txt python3 -I build.py items.json
qc_stored.json qc_live.json live_shas.json STORED/stored.json`; `python3 -I summary.py`.

## Next steps

- Read attachments and minutes for the kept matters to fill outcomes and catch vendor names.
- Re-run weekly over the agenda-items index as an alert feed (a query, no crawl).
- Extend to AgendaCenter PDFs and self-hosted meeting pages once their text is indexed.
