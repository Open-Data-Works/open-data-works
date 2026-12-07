# Pilot: local government actions on energy facility siting (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. **Canonical evidence:
[`evidence.csv`](evidence.csv)**: 243 rows (81 from the first pass, 162 added by the
[re-run after the 2026 backfill](#re-run-after-the-2026-backfill-2026-12-03)), each an action a local government took or put on its
agenda about siting utility-scale solar, wind, battery storage (BESS), transmission, substations,
gas generation or pipelines, with its official link, the source file it was read from, a verbatim
quote and the stored platform answer it came from. One-page summary for funders and journalists:
[`SUMMARY.md`](SUMMARY.md) (every number printed by `summary.py`).

## Summary

- **Searched** (after the re-run) the 577,552 live agenda items in the ODW index (D1
  `civic-directory`, table `agenda_items`) of 561 governments: Legistar (157 governments),
  CivicClerk (394) and eScribe (10), meetings 2026-01 to 2026-12 on all three. Title keywords only.
- **Counts (both passes):** 1,397 keyword hits in 268 governments → 366 verified items → **243
  evidence rows** (repeat appearances of one matter merged) in **97 governments, 29 states, 22.7
  million people**. First pass alone: about 604 hits → 100 hand-triaged candidates → 92 verified
  items → 81 rows in 42 governments, 23 states, 14.9 million people.
- **Precision (first pass):** 92% of candidates (92/100) verified; about 15% of raw keyword hits (92/604). All 8
  misses were out of scope or a false match, none unconfirmable (see "Misses").
- **Battery storage is the busiest topic by government** (59 rows in 39 governments after the
  re-run; 24 rows in 18 in the first pass): the two adopted moratoria in the data (Jackson Co MO,
  180 days on data center and BESS applications; Manlius NY, 6 months), moratorium extensions
  (Smithtown NY adopted Local Law 8-2026; North Hempstead NY, South El Monte and Baldwin Park CA),
  a recommended citywide BESS prohibition (South El Monte), county BESS codes (DuPage IL, Isle of
  Wight VA, Delta CO) and many projects under review.
- **Western solar runs through county zoning:** Clark Co NV approved solar + BESS use permits on a
  5,131.7-acre portion of a site and had extensions of two more on its agendas (2,400 and 4,457 acres); Washoe Co NV's
  Planning Commission approved NVSolarWRX (up to 450 MW solar, 200 MW BESS, ±1,680 acres).
- **Where the state decides, the local record is thin:** El Paso's five CCN items are executive
  sessions; Kent Co MD comments on state CPCN cases; Butte Co CA negotiates a community benefits
  agreement for a project permitted by the state under AB 205.
- **Gas generation:** none in the first pass. The re-run found Linn Co IA writing gas-fired
  generating facilities into its Exclusive Use-Two district (2 rows), next to the rezoning of 393
  acres on DAEC Road for nuclear generation; Douglas Co CO reviewed a "peaking facility"
  whose fuel the title does not name (`generation`).

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar
items first seen from 2026-12-03T03 (the first pass read while it was loading) and CivicClerk and
eScribe meetings before 2026-10-03. The re-run extends the first pass; it does not redo it.

1. **Search.** The first pass kept no SQL, so its title terms (Method, step 1) were written as one
   query: `solar`, `photovoltaic`, `wind farm/energy/turbine/power/project`, `battery energy`,
   `battery storage`, `bess`, `energy storage`, `transmission line`, a number followed by `kV`,
   `pipeline` with `gas`/`oil`/`carbon`/`hydrogen`, `substation`, `power plant`, `generating
facilit`, `generating station`, `energy facilit`, `moratorium` with `energy` (case-insensitive
   `LIKE` on `agenda_items.title`, live rows only). Over the current index it returns 1,397 hits.
2. **Old hit set.** The first pass's candidates file lists only kept items, so its raw hits were
   reconstructed as current hits first seen before its read. With items first seen before
   2026-12-03T07:35 (when the live index held the 198,401 items the README cites) the query gives
   605 hits against the README's ~604 (+1). To be safe, everything first seen from 07:22 (the
   candidates commit) is treated as new: 596 old hits, **801 new hits**.
3. **Superseded.** None of the 92 first-pass items (or the 8 misses) is superseded; no row changes.
4. **Triage** (`rerun_triage.csv`, every new hit): all 801 titles read by hand with the first
   pass's rules (municipal procurement, rooftop/accessory systems, PPAs and franchises out). 274
   kept, 9 repeats of a first-pass row's matter (not added again), 518 dropped (478 out of scope,
   35 false keyword matches such as "Bess" in a name, 5 not confirmable from the record).
5. **Rows** (`build_rerun.py`, decisions and quotes in the script): the 274 kept items merge into
   162 rows (repeat appearances of one matter, same action). New rows quote the stored platform
   answer (`quote_check` `exact_snapshot`); no agenda PDFs were fetched in the re-run. The first
   pass's 81 rows and 100 candidates pass through byte for byte. Privacy as in the first pass:
   quotes are trimmed so they carry no private person (applicants, owners, company
   representatives); `build_rerun.py` replaces any name on an out-of-repo list with
   `[name removed]` (none remained).

| Step                                     | First pass      | After re-run                      |
| ---------------------------------------- | --------------- | --------------------------------- |
| Live items searched                      | 198,401         | 577,552                           |
| Governments in the index                 | 558             | 561                               |
| Raw keyword hits                         | ~604            | 1,397 (801 new)                   |
| Verified agenda items                    | 92              | 366                               |
| Evidence rows                            | 81              | 243                               |
| Governments with a row                   | 42              | 97                                |
| States                                   | 23              | 29                                |
| Population of those governments          | 14.9 million    | 22.7 million                      |
| Stored answers: sha256 = D1, quote found | 87/87, 100/100  | + 224/224 answers, 162/162 rows   |
| Live re-check of a seeded sample         | n/a             | 25/25 rows (9 Legistar, 16 other) |
| GETs, webapi.legistar.com                | 20 + robots.txt | 9 (1 robots.txt + 8 answers)      |
| GETs, CivicClerk / eScribe               | 54 + robots.txt | 30 (14 robots.txt + 16 answers)   |

**Verification.** Every new row's stored platform answer (224 snapshots, ids 105087 to 149370)
was read back through `GET /admin/agenda-items/snapshot/:id`; all 224 sha256 equal
`source_snapshots.sha256` (rows appended to `snapshot_sha256.csv`), and `build_rerun.py` found all
162 quotes word for word in them. Live sample (`random.seed(20261203)`): 9 Legistar rows and 16
CivicClerk/eScribe rows, re-fetched from the same platform URL with `check-fetch.mjs` (robots.txt
read first, ≥ 5 s per host); all 25 quotes were found in today's answers.

**Not done (proposed).** Outcomes for the 2026 rows from minutes and Legistar matter histories
(about 75 CivicClerk minutes files and 34 webapi.legistar.com histories, ~110 GETs); agenda PDFs
for the CivicClerk rows the first pass would have checked against the official document (about
125 GETs).

## Data window and coverage

| Platform   | Governments | Meetings covered (first pass) | Meetings covered (re-run) | Rows in evidence |
| ---------- | ----------- | ----------------------------- | ------------------------- | ---------------- |
| Legistar   | 157         | 2026-01 to 2026-12            | 2026-01 to 2026-12        | 72               |
| CivicClerk | 394         | 2026-10 to 2026-12            | 2026-01 to 2026-12        | 167              |
| eScribe    | 10          | 2026-10 to 2026-12            | 2026-01 to 2026-12        | 4                |

The first pass was skewed: Legistar governments contributed a full year, CivicClerk and eScribe only
about ten weeks. After the 2026 backfill all three platforms cover January to December 2026, so the
window is no longer skewed by platform; counts by state are still not rates (coverage differs by
state). Evidence dates run from 2026-01-05 to 2026-12-07 (an agenda already posted for a meeting
after the first pass).

## Method

1. **Search** (done before this pass): title keyword search of `agenda_items` (solar,
   photovoltaic, wind farm/energy/turbine/power/project, battery energy/storage, BESS, energy
   storage, transmission line, kV, pipeline with gas/oil/carbon/hydrogen, substation, power plant,
   generating facility/station, energy facility, moratorium with energy terms). Municipal
   procurement was excluded by hand (rooftop solar on city buildings, solar lights, PPAs, franchise
   ordinances). The hit count above re-runs the main title terms (one D1 query) and is approximate.
2. **Details from D1** (read-only): government, Census population, meeting, body, item number,
   matter id and file, action, outcome, votes (rows marked `misattributed` skipped; tallies only),
   snapshot id. Extract: `d1_items.csv`, `d1_governments.csv`.
3. **Stored platform answer:** every candidate's `source_snapshots` row (87 snapshots, ids 11194 to 94589) was read back through `GET /admin/agenda-items/snapshot/:id` (`platform_snapshots.mjs`);
   the sha256 of each body equals the recorded `source_snapshots.sha256` for all 87
   (`snapshot_sha256.csv`), and `extract.py` found all 100 items in their answers.
4. **Official document:** `check-fetch.mjs` (robots obeyed, ≥ 2 s per host, walls recorded, never
   worked around) fetched each CivicClerk meeting's agenda and, where published, its minutes (52
   files), and the eScribe meeting page (its FileStream PDF answered 403: a wall, recorded and not
   retried). Text by `pdftotext`. Legistar pages and PDFs (legistar1.com, legistar2.granicus.com,
   \*.legistar.com) were never fetched: Legistar quotes are checked against the stored
   webapi.legistar.com answer. 20 requests went to webapi.legistar.com for matter histories of the
   most important matters without a recorded outcome; all 20 histories came back empty, so those
   outcomes stay "not in platform answer".
5. **Verify** (`verify.py`, then `build.py`): every quote in `evidence.csv` is re-found in the
   text of its `source_file` (CivicClerk/eScribe) or in the stored platform answer (Legistar) by
   `build.py` itself, which stops on any quote it cannot find. `quote_check`: `exact` (verbatim in
   the fetched agenda/minutes/page, whitespace normalised), `exact_snapshot` (verbatim in the
   stored Legistar API answer), `exact_fields` (one row: the PDF sets the item in two columns, so
   its fields are verbatim but not in one run).
6. **Read and classify** by hand (`build.py` holds every decision and every miss reason). One
   reader, no second check. Repeat appearances of one matter (same file, same action) are one row;
   distinct actions (a planning commission vote and the council vote) are separate rows.
7. **Privacy:** no member names (tallies only), no email or phone, no private applicants,
   landowners, residents or addresses of homes. Quotes are trimmed to drop landowner names.
   Company names, public bodies and site locations of the facilities themselves are kept.

## Classes (`cls`)

| Class                   | Meaning                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `moratorium_adopted`    | A new moratorium adopted in the window (none were confirmed adopted in this window)                                                           |
| `moratorium_proposed`   | A new moratorium on the agenda, or reviewed on referral, without a recorded adoption                                                          |
| `extension`             | An existing moratorium or permit extended, or proposed for extension (see `outcome`)                                                          |
| `rules`                 | Zoning or siting rules: ordinances, text amendments, bans, fees                                                                               |
| `approved`              | A permit, rezoning, agreement or project approval recorded as passed                                                                          |
| `denied`                | A denial recorded as passed (including a planning commission's recommendation to deny)                                                        |
| `withdrawn`             | A permit or application withdrawn                                                                                                             |
| `in_progress`           | A project application on the agenda with no outcome in the published record yet                                                               |
| `opposition_resolution` | A resolution or motion opposing a project, or asking regulators for more review of one                                                        |
| `other`                 | Related actions that are none of the above: executive sessions, bonds, state-process comments, appeals whose result the record does not state |

`tech` is the technology the item names: solar, wind, bess, transmission, substation, pipeline,
gas, generation (other or unspecified generation), mixed (more than one, e.g. solar + BESS).

## Counts (first pass)

| Step                                           | Count |
| ---------------------------------------------- | ----- |
| Keyword hits (title terms, approximate)        | ~604  |
| Candidates triaged by hand (`candidates.csv`)  | 100   |
| Verified items (`candidate_outcomes.csv`)      | 92    |
| Evidence rows after merging repeat appearances | 81    |
| Misses                                         | 8     |

Rows by technology: solar 27, BESS 24, mixed 9, transmission 8, substation 5, wind 3,
generation 3, pipeline 2, gas 0. Rows by class: in progress 27, other 16, rules 13, approved 10,
extension 9, moratorium proposed 2, opposition resolution 2, denied 1, withdrawn 1. 42 of 81 rows
have no outcome in the published record yet (agendas run ahead of minutes).

### Misses (not reported)

| Reason          | Items | What                                                                                                                                                                                                         |
| --------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| out of scope    | 7     | 3 Salem MA roof-mounted wind (≤ 10 kW accessory use); Richmond VA rooftop PPA; Monterey Co tax appeal; Dallas industrial permit on a site with an old substation permit; Carlsbad NM produced-water pipeline |
| false positive  | 1     | Gaston Co NC residential rezoning ("BESS" matched Bessemer City)                                                                                                                                             |
| not confirmable | 0     |                                                                                                                                                                                                              |

## Raw sources (`.claude/rules/sources.md`)

- **Platform answers:** already in R2 and `source_snapshots` (87 rows, ids 11194 to 94589; each
  row's id and sha256 are in `evidence.csv` and `snapshot_sha256.csv`).
- **Official documents fetched in this pass:** 73 files, 37.8 MB (52 CivicClerk agendas and minutes,
  1 eScribe meeting page, 20 webapi.legistar.com histories); 1 not fetched (Chesterfield Co VA
  minutes, over the 30 MB cap); 1 wall (eScribe FileStream, 403). Listed with sha256 in
  `snapshots.csv`. **Stored 2026-12-03** under source `energy_siting_research`
  (`scripts/research-snapshots.mjs --topic energy_siting`, #269; Legistar at >= 5 s): 72 of the
  73 re-fetched equal to the recorded sha256 (52 CivicClerk files, 37.6 MB; the 20 Legistar
  histories are all the same empty answer `[]`, stored once, 2 bytes). `snapshots.csv` gives each
  row's `r2_key` and `source_snapshot_row`; `archive.csv` is the script's record. Not stored: the
  eScribe meeting page (generated per request, so the re-fetch's sha256 differs), plus the file
  over the cap and the wall above.

## Blind spots

- **Title-only search.** Items whose title does not name the technology (a rezoning "for
  utility use", a project known only by its company or code name, a packet-only discussion) are
  missed. CivicClerk packets were not searched.
- **Portals not searched:** AgendaCenter and self-hosted meeting pages (most of the 17,000+
  governments with a meetings page) are not in `agenda_items`.
- **Window:** the first pass had ten weeks for CivicClerk and eScribe against a year for
  Legistar; after the backfill all three cover 2026-01 to 2026-12.
- **State-level siting.** Where the state decides (NY ORES, CA AB 205 opt-in, MD CPCN, TX PUC
  CCN, WI PSC CPCN), local agendas show at most comments, executive sessions or negotiations; the
  decision itself is in state dockets, which were not read.
- **Townships via counties.** Some township actions appear only as county planning referrals
  (East Bloomfield NY's solar moratorium is recorded under Ontario County); towns not on these
  platforms are otherwise invisible.
- **Outcomes lag.** 42 first-pass rows show no outcome yet (116 of 243 after the re-run); Legistar matter histories were empty for all 20
  matters asked; several CivicClerk meetings have no minutes posted.
- **Appeals.** San Bernardino Co's two solar appeals are recorded as "APPROVED" without saying
  whether the appeal or the staff recommendation was approved; they are classed `other`.
- **One reader, no second coder;** no news or docket cross-check in this pass.

## Next steps

1. **Full-text search of CivicClerk packets** (as in the data-center sweep's `/v1/Search`), which
   would catch rezonings and permits whose titles do not name the technology.
2. **Company and developer names:** `companies.csv` lists the 34 developers, project companies,
   utilities and operators named in the verified items (each with the official page) plus 10
   well-known utility-scale developers as seeds (company sites, not fetched). Extend it from public
   sources (state siting dockets, EIA-860 planned generators, interconnection queues) and search
   for the names.
3. **Per-member votes** from `agenda_item_votes` where attribution is reliable (Legistar has them
   for most portals), published as tallies with links, not as profiles.
4. **Weekly alert:** re-run the keyword query on new `agenda_items` each week and post new
   moratoria, approvals and denials with links; add minutes to fill outcomes.
5. **Store the fetched documents** once `energy_siting_research` is an accepted archive source.

## Files

- `evidence.csv`: the 243 rows, es-0001 to es-0081 from `build.py`, es-0082 to es-0243 from
  `build_rerun.py` (columns: row_id, state, government, population, gov_id, platform,
  tech, cls, item, date, body, project, mw, acres, duration, outcome, vote, evidence, source_file,
  quote, agenda_item_ids, snapshot_id, snapshot_sha256, quote_check).
- `candidates.csv` (input) and `candidate_outcomes.csv`: every candidate, verified (with its row) or
  missed (with the reason). The re-run appends its kept items (all verified).
- `rerun_hits.txt` (input: the 801 new keyword hits) and `rerun_triage.csv` (the decision for
  each: kept with its row, repeat of a first-pass row, or dropped with the reason).
- `d1_items_rerun.csv`, `d1_governments_rerun.csv`: the D1 extract for the re-run's kept items.
- `d1_items.csv`, `d1_governments.csv`: the D1 extract. `snapshot_sha256.csv`: the 87 + 224 platform
  answers and their hashes. `snapshots.csv`: the official documents fetched in this pass.
- `companies.csv`: names for a future name sweep.
- Scripts: `platform_snapshots.mjs` (read stored answers), `extract.py` (find each item in its
  answer), `verify.py` (find each title in the official text), `build.py` (reading decisions,
  quote re-check, evidence.csv), `summary.py` (SUMMARY.md numbers), `archive.mjs` (R2 storage).

Reproduce: `ADMIN_SECRET=proxy-injected node platform_snapshots.mjs SNAPS <ids>`;
`node projects/gap-map/scripts/check-fetch.mjs --out F --urls URLS`; `python3 -I extract.py SNAPS
FULL.json`; `python3 -I verify.py SNAPS FULL.json V.json F...`; `python3 -I build.py V.json SNAPS
F...`; `REDACT_FILE=names.txt python3 -I build_rerun.py SNAPS` (the names list stays outside the
repo); `python3 -I summary.py`.
