# Pilot: local tax breaks and incentive deals (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. Modelled on the
[data-center pilot](../datacenter-pilot/README.md), with one change of method: instead of crawling
meeting portals again, it searches the agenda items ODW has already loaded and stored raw.
**Evidence: [`evidence.csv`](evidence.csv)**, 1,108 verified agenda items in 196 governments, 38
states and 30.2M people (289 from the first pass below, 819 from the re-run after the 2026
backfill: see "Re-run after the 2026 backfill"). One-page summary:
[`SUMMARY.md`](SUMMARY.md). Every number below comes from `summary.py`.

## Summary

- **Searched** 213,039 loaded agenda items in ODW's D1 `agenda_items` (Legistar 135,317 in 156
  governments, Jan–Dec 2026; CivicClerk 75,758 in 392 and eScribe 1,964 in 10, Oct–Dec 2026).
- **Keyword sweep** (terms in [`terms.csv`](terms.csv), SQL in [`query.sql`](query.sql)): 957 items,
  746 after merging repeats of the same matter. Every one was read by hand; **301 kept** (40%) as
  a specific deal, a district created or changed, an incentive policy, or a secrecy signal. The
  rest were routine: TIF fund transfers, annual reports, budgets, board appointments, minutes.
- **Verified 289 of 301 (96%)** in **85 governments, 25 states, 22.2M people** (method below).
  The 12 misses are all CivicClerk: 11 whose wording is not in the agenda document we could read
  (4 had no agenda file; CivicClerk's text rendering did not help), and 1 (De Pere) found in the
  agenda but not word for word in the stored answer. They are in
  [`verify_log.csv`](verify_log.csv) and not reported.
- **221 rows are deals** (named project or recipient, including terminations and closed sessions)
  in 69 governments; 42 create or change a TIF/reinvestment district; 26 set policy or NDA rules.
- **Instruments:** TIF/TIRZ 101, cash grants and incentive agreements 54, Texas Ch. 380/381 38,
  abatements 31, PILOT/FILOT 30, Ohio CRA and other exemptions 10, revenue bonds 8, enterprise zones 7,
  New Markets Tax Credits 4, other 6.
- **Secrecy signals in 40 rows, 15 governments:** code names instead of company names (York Co SC
  "Project Pear", "Utopia", "Elevate"; Gaston Co NC nine EDAs "with Project Explore", "Project
  Challa", ...; Fort Lauderdale "Orange Blossom", "Axis"; Lee's Summit "Project Kings"; Bondurant
  "Project Porch, LLC"), a "Confidential Corporation" or "Confidential Company" as the party
  (Sumter Co FL, Union Co NC), closed sessions under Texas Gov't Code 551.087/551.071 (Dallas,
  El Paso, Farmers Branch, Harlingen, Watauga), and NDA rules (Citrus Co FL adopted an NDA
  regulation for data-center development; North Port FL is repealing its NDA approval; Santa Clara
  CA asked for a policy).
- **Data-center overlap (13 rows, 5 governments):** Canton OH (CRA exemption for DAMAC Digital),
  Winkler Co TX (Cipher Black Pearl reinvestment zone and abatements), El Paso TX (Wurldwide LLC /
  Meta Ch. 380: two closed-session consultations, and a motion to start terminating it that
  failed), Citrus Co FL and Santa Clara CA (NDA rules). Canton, Winkler and El Paso are also in the
  data-center pilot's evidence.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass with its own method; it
does not redo it. The "Summary" and the sections below it describe the first pass.

1. **Search.** [`query.sql`](query.sql), unchanged, run over the whole live index (577,029 items in
   561 governments, `superseded_at IS NULL`) for all three platforms (eScribe included; it gave 1
   hit): 2,857 hits (CivicClerk 1,219, Legistar 1,637, eScribe 1).
2. **Old hit set.** `candidates.csv` lists only kept items, so the first pass's raw hits were
   rebuilt by time: hits first seen at or before 2026-12-03T07:08:14.087Z (the latest
   `first_seen_at` among the 428 item ids `candidates.csv` lists) number 953 (CivicClerk 287,
   Legistar 666), 4 fewer than the README's 957 (287 + 670); 5 more Legistar hits were first seen
   between that time and the first pass's commit (07:34Z), so the first pass's read fell inside
   that window. Those 5 were treated as new and read again. All 428 first-pass ids are still in the
   index and none is superseded, so no first-pass row changes. **1,904 new hits.**
3. **Triage** ([`rerun_triage.csv`](rerun_triage.csv): one row per new hit with its decision, the
   class or the reason, and the candidate it is merged into; no titles). Hits with the same title
   in the same government were read once (1,356 titles); all were read by hand with the first
   pass's rules and classes, long titles in full. **1,205 hits kept**, merged into **819
   candidates** (repeats of the same title, or a hand-merged repeat of the same ordinance); **11
   hits are repeats** of 8 first-pass rows (same title or Legistar matter: Kansas City's stadium and
   terminated TIF plans, Gahanna, Muskegon, North Ridgeville, Newark); **688 dropped**: reports,
   minutes, budgets, appropriations and TIF fund transfers or draws for public projects, board
   appointments, procedural items (hearings opened or closed), consultant and vendor contracts,
   name collisions ("pilot" studies, traffic impact fees, Chapter 380 bicycle rules, workforce
   "job" grants), and, as in the first pass, items about private individuals (homeowner
   abatements and appeals, hardship abatements, residential TIF agreements with a named person,
   neighborhood enterprise-zone certificates, 30 Coweta County GA assessor items on
   non-disclosure of an owner's records). Judgement calls: district creation and plan amendments
   are `district` even when the district is named for one project; an agreement with a developer
   is `deal`; Iowa closed sessions on draft economic development agreements (Linn County) are
   `secrecy` like Texas 551.087 sessions; a budget change that also authorizes a development
   agreement is kept (first-pass Madison and Wausau precedent).
4. **Rows** ([`rerun_build.py`](rerun_build.py)): ti-0001 to ti-0289 pass through byte for byte
   except the privacy fixes in step 6; ti-0290 to ti-1108 are appended with `build.py`'s field
   logic and order. `verify_log.csv` gains the 819 candidates. `candidates.csv` stays the first
   pass's triage.
5. **Verification.** Stored: the 579 answers behind the new rows were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic): 579 / 579 sha256 equal
   `source_snapshots`, and all 819 / 819 quotes were found word for word (`snapshot_exact`). The
   first pass also re-read each CivicClerk agenda PDF; the re-run did not (GET cap), so new
   CivicClerk rows rest on the stored answer plus the live sample. Live: a `random.seed(20261203)`
   order of the new rows' answers, fetched with `check-fetch.mjs --min-delay-ms 5000` (robots.txt
   read first, no wall, no refusal): 9 webapi.legistar.com answers (12 rows), all 9 byte-identical
   to the stored copy; 16 CivicClerk answers on 14 hosts (20 rows), all quotes found (CivicClerk
   answers are generated per request, so bytes differ). 32 / 32 rows (`legistar_live_exact`,
   `civicclerk_live_exact` in `quote_check`, with the URL and sha256 in `source_document`). The new
   rows hold no eScribe item.
6. **Privacy.** Names of private people in the new quotes (presenters and consultants whose role
   the title does not give, a developer's principal, individual applicants named next to their
   company, a co-party of a business) are `[name removed]`, from a names list kept outside the repo
   (`REDACT_FILE`); `recipient` is extracted from the redacted title. Officials acting in office,
   companies and law firms stay. Every first-pass column of `evidence.csv`, `deal_terms.csv`,
   `verify_log.csv`, `state_matches.csv`, `deal_sources.csv`, `snapshots.csv` and `archive.csv`
   was scanned again; three fixes, made in place (every other byte unchanged): ti-0194's `quote`
   (and its `deal_terms.csv` `agenda_title`) named the individual party to a Chapter 380
   agreement; ti-0045's and ti-0046's `deal_terms.csv` `incentive_type_quote` named an individual
   alongside the developer; ti-0208 to ti-0211's `quote` (and the same four items' `verify_log.csv`
   quotes and two `deal_terms.csv` titles) named a presenter whose role the title does not give.
   No code name was unmasked.
7. **State join.** Not re-run for the new rows. The state files of the first follow-up (Texas
   Comptroller Ch. 380/381, Ch. 312 and JETI tables, the Iowa and NC records) are stored in R2
   (`source_snapshots` 118852, 118855, 118857, ...) but no api route reads a research snapshot
   back, and the brief allowed no new state downloads, so `state_join.py` (which needs those files
   in `WORK`) could not run; `state_matches.csv` and `deal_terms.csv` still cover the first
   pass's 221 deal rows only. The new rows include 185 Texas rows (deal, secrecy and terminated
   items among them) that the join would check.

| Step                                    | First pass                 | After re-run                           |
| --------------------------------------- | -------------------------- | -------------------------------------- |
| Live items searched                     | 213,039 in 558 governments | 577,029 in 561 governments             |
| Raw hits (`query.sql`)                  | 957 (287 + 670)            | 2,857 (1,904 new; 953 rebuilt as old)  |
| Candidates after merging repeats        | 301 (of 746 merged hits)   | + 819 (of 1,205 kept new hits)         |
| Kept rows (one per merged matter)       | 289                        | 1,108                                  |
| Governments with a row                  | 85                         | 196                                    |
| States                                  | 25                         | 38                                     |
| Population of those governments         | 22.2M                      | 30.2M                                  |
| Stored check (sha256 = D1, quote found) | 289 / 301 (208 answers)    | + 819 / 819 (579 / 579 answers)        |
| Live check                              | 20 Legistar + 101 PDFs     | + 32 / 32 (12 Legistar, 20 CivicClerk) |
| GETs, webapi.legistar.com               | 20 (+ 440 follow-ups)      | + 10 (1 robots.txt + 9 answers)        |
| GETs, CivicClerk / eScribe              | 76 agenda PDFs             | + 30 (14 robots.txt + 16 answers) / 0  |

Platform window of the index the re-run searched (live items; "before" = first seen at or before
the first pass's last kept item):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      126,183 |
| CivicClerk | 315,796 |         394 | 2026-01-01 to 2026-12-22 |       64,678 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        1,689 |

The "before" items total 192,550, 20,489 fewer than the first pass's 213,039: items superseded
since (the Legistar and CivicClerk reshapes); no kept item was among them.

**What the new rows add** (all in `evidence.csv`; numbers from `summary.py`). 111 governments and
13 states with no first-pass row. 442 deal, secrecy and terminated rows: Cincinnati's Community
Reinvestment Area exemption agreements (with 3CDC affiliates, AAA Club Alliance, Core5 and others)
and a Valvoline job creation tax credit; Newark NJ's long-term tax abatements; Kansas City's 435 &
Soccer Drive TIF plan and its designated projects, its Current stadium and Royals negotiation
items and the Downtown Stadium TIF plan; Amarillo's TIRZ developer agreements and Owens Corning
location incentive ($15,000 per job, up to 165 jobs); Brazoria County TX's Old Ocean Datacenter
and Bulldog Power abatements; Douglas County CO's Riot Platforms and Flexential agreements; St.
Lucie County FL revoking three job growth grants; Milwaukee's new tax incremental districts with
development agreements, and new districts in Green Bay, La Crosse and Wauwatosa WI. Secrecy: Linn County IA's closed sessions on confidential
draft agreements, Monroe NC's "Confidential Company" grants for Projects Nickel and Seven, Marshall
TX's Projects 2400 and Lyfi, Chapel Hill NC's Projects "Seats" and Stark Tower, and closed sessions
in Amarillo, Crowley, Brownsville, Alvin and Pflugerville TX. NDA rules: Fayetteville AR's
ordinance barring nondisclosure agreements, Page AZ's NDA ordinance and San Jose CA's council
transparency item. With the re-run, 594 rows record no outcome yet.

**Not done (proposed).**

- State join for the new rows: read the stored Texas tables back from R2 (needs a read route for
  `tax_incentives_research` snapshots, 0 external GETs) or re-download them (3 GETs to
  comptroller.texas.gov); then Florida's incentives portal (~5 GETs with robots.txt).
- Deal terms for the 442 new deal-like rows: Legistar staff-report text (~2 GETs per matter, ~340
  webapi.legistar.com GETs for 166 rows, once the roll-call pass frees the host) and CivicClerk
  attachments (276 rows, ~300 GETs on ~90 hosts with robots.txt).
- The first pass's agenda-PDF check for the 476 new CivicClerk rows (~190 agenda files plus robots.txt
  on ~110 hosts, ~300 GETs), and a wider live sample of the Legistar rows.
- A second reader for the re-run's classification (one reader, no second check).

## Notable items (all in `evidence.csv`, quotes from the official record)

| Row     | Government      | What the record says                                                                                                               | Date       | Outcome    |
| ------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------- |
| ti-0090 | Kansas City MO  | Revenue bonds up to $537,000,000 for "a new stadium, team offices, and supporting infrastructure"                                  | 2026-10-08 | passed     |
| ti-0094 | Kansas City MO  | Industrial development plan for The Constant Company, LLC; bonds up to $572,500,000                                                | 2026-10-29 | -          |
| ti-0201 | El Paso TX      | Ch. 380 agreement with WNC USA Corporation, ~500,000 sq ft manufacturing; $254,661,748 stated                                      | 2026-11-24 | passed     |
| ti-0191 | El Paso TX      | Motion to begin terminating the Ch. 380 agreement with Wurldwide LLC and Meta Platforms, Inc.                                      | 2026-06-09 | failed     |
| ti-0178 | Dallas TX       | Ch. 380 agreement with Dallas Basketball Limited for a district anchored by a new multipurpose arena                               | 2026-12-01 | -          |
| ti-0125 | Clark Co NV     | Performance agreement with Athletics StadCo LLC for the A's Ballpark garage and utility plant                                      | 2026-08-19 | -          |
| ti-0106 | Lee's Summit MO | Industrial development revenue bonds up to $198,805,000                                                                            | 2026-12-01 | passed     |
| ti-0236 | Brazoria Co TX  | Third modification of the Freeport LNG tax abatement agreement                                                                     | 2026-11-24 | passed     |
| ti-0010 | Douglas Co CO   | Economic development incentive for Lockheed Martin Corporation (ED2026-002)                                                        | 2026-10-20 | passed     |
| ti-0022 | Pinellas Co FL  | Revokes Jabil, Inc.'s Phase I ad valorem tax exemption                                                                             | 2026-04-07 | passed     |
| ti-0024 | Sumter Co FL    | Terminates incentive agreement with "Confidential Corporation-Project Ruby"                                                        | 2026-10-27 | -          |
| ti-0151 | York Co SC      | Third reading: FILOT and incentive agreement with companies "identified for the time being as Project Utopia" (also Pear, Elevate) | 2026-11-16 | passed 4-0 |

Outcome is what ODW's loader recorded from the platform; "-" means nothing recorded yet (many
CivicClerk agendas have no outcome field, and some items are hearings or first readings).

## Method

1. **Sweep** (`query.sql`): one read-only query per platform over `agenda_items` (not superseded),
   matching the terms in `terms.csv` in the item text, with noise excluded in SQL (nuisance,
   summary and code-case abatements; "pilot program"). 957 items (CivicClerk 287, Legistar 670).
2. **Company pass:** item text searched for 58 names and words: large incentive recipients often in the news
   (Micron, Intel, Samsung, Hyundai, Toyota, Tesla, Amazon, Google, Meta, Microsoft, Apple, ...),
   sports-venue words (stadium, arena, ballpark, StadCo) and data-center operators from the
   data-center pilot's sourced list (`../datacenter-pilot/company_names.csv`), each joined to a deal
   word. 313 hits, nearly all vendor contracts and name collisions; **1 new item** (Kansas City's
   stadium bonds). The list is the reader's compilation, not a sourced subsidy database.
3. **Triage by hand:** every merged item read; kept items are in `candidates.csv` with a class.
   Items about a private individual (residential tax relief for a named person, a homeowner's
   enterprise-zone certificate, hardship abatements) were excluded on purpose.
4. **Verify** (`build.py`), all items:
   - The item's stored raw answer (the platform's API response ODW saved in R2 when it loaded the
     meeting) was read back through the api's `/admin/agenda-items/snapshot/<id>` route,
     re-hashed, and matched the sha256 in `source_snapshots` for all 208 answers. The quote was
     then found word for word in it (`snapshot_exact`).
   - **CivicClerk (101 rows):** the meeting's official agenda PDF was re-fetched with
     `projects/gap-map/scripts/check-fetch.mjs` (robots.txt obeyed, ≥ 2 s per host, no wall met)
     and the quote found in its text (`agenda_pdf_exact` 99, `agenda_pdf_fuzzy` 2: 85% of word
     triples). A row needs both checks.
   - **Legistar (188 rows):** the stored answer is Legistar's own Web API record; 20 rows (in 20 different
     governments, picked at random) were also re-fetched live from `webapi.legistar.com` and matched
     (`legistar_live_exact`). The other 168 were not re-fetched live: the brief caps this task at
     ~25 Legistar requests while a backfill worker uses that API.
5. **Fields** (`build.py`, by rule from the item text, then read): `instrument` from keywords;
   `recipient` when the item names a company in "with/to X LLC/Inc./Corp." form;
   `amount_stated` the largest dollar figure in the item (a bond cap, grant or loan, not
   comparable across rows and not summed); `term_stated`, `jobs_stated` as written; vote tally
   from Legistar's `EventItemTally` or ODW's per-member votes (counts only, no names).
   One reader, no second check.

## Precision and coverage

- Triage precision: 40% of merged keyword hits (301/746) were a deal, district, policy or secrecy
  item; verification 96% (289/301). The company pass added 1 item from 313 hits (0.3%).
- Fields are sparse because agenda titles are: a recipient is named in 85 of 221 deal rows, an
  amount in 54, a term in 10, **jobs in 1**. Jobs promises live in staff reports and agreements,
  which this pilot did not read.
- Coverage: the 558 governments with loaded agenda items, skewed to larger places and to Texas
  (101 rows), whose Ch. 380/381, TIRZ and 551.087 vocabulary is distinctive. CivicClerk items
  cover only Oct–Dec 2026, Legistar all of 2026.

## Blind spots

- **Titles only.** Deals described only in packets or staff reports, or titled by a resolution
  number, are missed. Amounts, terms and jobs are mostly in those documents.
- **Code names hide recipients by design:** the York Co SC, Gaston Co NC and Fort Lauderdale rows
  name no company; this pilot did not try to unmask them.
- **Closed sessions** show only that a deal was discussed, not what.
- **An outcome is the motion's, not the item's.** Among the rows found again in the 2026-12-23 public file, `ti-0023` is `passed` on a motion to deny, `ti-0900` is `passed` beside an action that says it failed, and `ti-0354`, `ti-0857` were only put off. `evidence.csv` has no `action` column, so open the record before citing an outcome ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **Outcome is often blank** for CivicClerk (agendas, not minutes) and for first readings.
- **Repeats:** a deal heard at several meetings appears once per item (e.g. York Co SC readings);
  counts are items, not distinct deals.
- **AgendaCenter** and self-hosted meeting pages (most of the 17,128 governments with a meetings
  page) are not in `agenda_items` yet.

## Raw sources (sources rule)

- The 208 stored item answers are already in R2 `civic-sources` under
  `sources/agenda_items_<platform>/...` and registered in `source_snapshots`; each row gives
  `item_snapshot_row`, `item_snapshot_sha256` and `item_snapshot_r2_key`.
- Of the 76 CivicClerk agenda PDFs re-fetched (72.7 MB), 73 are already stored by ODW's agenda
  cross-check (`source_snapshots` source `agenda_pdf_civicclerk`), and all 73 re-fetched
  byte-identical (`source_document_snapshot_row`). The other 3 PDFs (4 rows) and the 20 live Legistar
  records were stored on 2026-12-03 under source `tax_incentives_research`
  (`scripts/research-snapshots.mjs --topic tax_incentives`, #269): re-fetched with
  `check-fetch.mjs` (Legistar at >= 5 s), all 23 equal to the recorded sha256, 57.3 MB;
  `snapshots.csv` lists them, `archive.csv` gives each R2 key and `source_snapshots` id, and those
  ids are in `evidence.csv` (`source_document_snapshot_row`). The 7 CivicClerk text renderings
  are not stored: they have no recorded sha256 and CivicClerk renders them per request.

## Files

- `evidence.csv`: 289 verified rows. Columns: `row_id`, `state`, `government`, `population`,
  `gov_id`, `platform`, `cls` (`deal`, `district`, `policy`, `policy_nda`, `secrecy`,
  `terminated`, `secrecy_terminated`), `instrument`, `recipient`, `amount_stated`, `term_stated`,
  `jobs_stated`, `secrecy_signal`, `datacenter_link`, `date`, `body`, `outcome`, `vote_tally`,
  `evidence` (official public page), `source_document` (agenda PDF or live Legistar record
  checked), `source_document_sha256`, `source_document_snapshot_row`, `quote` (item text, ≤ 320
  characters, emails and phone numbers removed), `agenda_item_id`, `item_snapshot_row`,
  `item_snapshot_sha256`, `item_snapshot_r2_key`, `quote_check`.
- `verify_log.csv`: all 301 candidates with the checks run and the result (kept this time).
- Re-run: `rerun_triage.csv` (every new hit's decision, no titles) and `rerun_build.py`
  (appends the re-run's rows to `evidence.csv` and `verify_log.csv`).
- `candidates.csv`: the hand triage. `terms.csv`, `query.sql`: the sweep. `build.py`: verify and
  write. `summary.py`: every number here.

**Reproduce.** Run `query.sql` per platform and the detail query in `build.py`'s docstring into
`WORK`, read the item snapshots through the api, re-fetch the agenda PDFs with `check-fetch.mjs`,
then `WORK=dir python3 build.py && python3 summary.py`. Needs `pdftotext`.

## Follow-up: deal terms from attachments and staff reports (2026-12-03)

**Data: [`deal_terms.csv`](deal_terms.csv)** (one row per deal item, 221) and
[`deal_sources.csv`](deal_sources.csv) (every document read, with sha256 and archive id). Built by
[`deal_terms.py`](deal_terms.py).

**What changed.** Reading the documents behind the 221 deal rows, instead of the agenda titles:

| Field stated               | Titles (pilot) | Documents (now) |
| -------------------------- | -------------: | --------------: |
| Recipient (or code name)   |             85 |             196 |
| Amount                     |             54 |             110 |
| Abatement or rebate %      |              - |              45 |
| Term in years              |             10 |              81 |
| Jobs promised or expected  |              1 |              46 |
| Wages or payroll           |              - |              26 |
| Capital investment         |              - |              85 |
| Clawback / repayment terms |              - |              61 |

156 rows state at least one figure; 127 an amount or a percentage. 3 rows had no readable
document. Figures are of different kinds (caps, estimates, bond limits, revenue the city forgoes,
federal New Markets allocations, state awards) and are **not comparable or summed**; the `notes`
column says when a figure is a state or federal program's, a projection, or from another deal.

**Documents read** (all fetched with `projects/gap-map/scripts/check-fetch.mjs`: robots.txt read
first, our User-Agent, ≥ 2 s per host, Legistar ≥ 5 s):

- **CivicClerk (75 rows):** the item's text in the stored record (20 rows); its attachments (105
  listed: 103 fetched, 2 over 80 MB not read), reached through fresh links from re-reading the 41
  meetings' records (signed links expire within a day); for 21 rows without attachments, the
  meeting's agenda packet (10 packets). 23 scanned files were OCR'd (`tesseract`); 3 gave no text.
- **Legistar (146 rows):** the stored action text (98 rows) and the matter's staff-report text from
  `webapi.legistar.com` (`/matters/<id>/versions`, then `/texts/<id>`; 140 with text).
  **295 webapi requests** (146 + 146 + 3 tests), approved by the maintainer at ≥ 5 s spacing while a
  backfill shared the host; 0 refused, 1 no answer. **Legistar attachment files were not read:**
  383 sit on `<tenant>.legistar1.com` / `legistar*.granicus.com`, whose robots.txt disallows every
  crawler, and 19 are listed without a public link. The webapi's attachment-file route was not
  used, because it serves the same files.
- 257 distinct files, 418.6 MB, **stored** on 2026-12-03 under source `tax_incentives_research`
  (`scripts/research-snapshots.mjs --topic tax_incentives`): re-fetched with `check-fetch.mjs`
  (Legistar at >= 5 s, 145 more webapi requests, approved by the maintainer), all 257 equal to the
  recorded sha256, then uploaded and re-hashed by the api. `snapshots.csv` lists them (CivicClerk
  attachments by their blob path; the signed query string that opened them expires within a day),
  `archive.csv` gives each R2 key and `source_snapshots` id, and `deal_sources.csv` carries both
  per document. The stored item records (`stored_record`) were already in R2.

**Method.** Four readers (one agent per batch, run one after another) read each row's documents
and filled ten fields. Each stated value carries a verbatim quote (40–300 characters), the
document and the page. A checker confirmed all **1,030 quoted values** appear word for word on the
cited page, and that the value's figures appear in its quote. Values were never inferred: a field
the documents do not state is blank. Private individuals (staff, signatories, a sole applicant)
are not recorded; emails and phone numbers are removed.

**Hand check** (30 rows drawn with seed 20261203, all four batches): each row's values read
against the document. 27 right as extracted; 3 corrected before export (Bondurant IA's amount was
the hearing notice's maximum, not the agreement's $6,103,150 cap; a Kansas City TIF row named a
100% share the text does not state; a Keller TX amount was the requested total, not an adopted
figure). No row was matched to the wrong deal or document. The `hand_check` column records each
verdict.

**What the documents add** (all in `deal_terms.csv` with quotes):

- **Jobs and investment behind large deals:** Morgan Stanley in Dallas (up to $18.5M in Chapter
  380 grants; at least 3,800 jobs created or relocated); Hyundai Translead in Joliet IL (~$327,725
  city abatement over five years; 1,291 jobs at full capacity, $148M); Lite-On in McKinney TX (a state
  Enterprise Project nomination: 600 jobs transferred, created or retained; up to $567M); The Constant Company in Kansas City (bonds up to $572.5M; 3 jobs expected).
- **Canton OH data centers:** the city's letters estimate the general-fund revenue forgone each
  year (about $18,000–$46,000 per project) against $1.7–2.3 billion of investment and about 50
  permanent jobs each.
- **Code names, resolved in the same record:** York Co SC's later ordinances name Project Pear as
  Pear USA, Inc., Utopia as MÜNZING North America, LP and Elevate as New-Indy Containerboard LLC;
  Union Co NC's texts name its "Confidential Company" as ATI Specialty Materials, Inc. and
  "Project 409" as Amcor Rigid Packaging USA, LLC. Gaston Co NC's projects stay unnamed, but their
  jobs and investment are now stated.
- **Clawbacks** range from repaying all reimbursements within 30 days of a closure (Pekin IL) to
  recapturing abated taxes (Ohio CRA agreements) and 50% of cost savings (Madison WI).

**Limits.** Legistar rows rely on the staff-report text; amounts and jobs that are only in the
attached agreements are missed (110 Legistar rows had attachments we could not read). Closed
sessions and title-only items state nothing more. Several items were held, tabled or denied; a
figure records what the document proposed, not that it was adopted (see `outcome` in
`evidence.csv`). One reader per row; only the 30-row sample was checked by a second reader.

## Follow-up: joined to state incentive records (2026-12-03)

**Data: [`state_matches.csv`](state_matches.csv)**, one row per deal item (221), built by
[`state_join.py`](state_join.py). Each row has an `outcome`, the state record's id and link, the
entity name the state records, its date and amount, and one line of `basis`.

**Texas (82 deal rows)** against the Comptroller's bulk tables as updated 2026-12-02: Ch. 380/381
agreements (4,450 records; cities and counties must report within 14 days, Gov't Code 403.0246),
Ch. 312 abatements (7,664 detail lines) and JETI applications (42).

| Outcome                     | Rows | Meaning                                                                    |
| --------------------------- | ---: | -------------------------------------------------------------------------- |
| `matched`                   |    7 | The state record is this item's agreement or amendment                     |
| `matched_earlier_agreement` |   12 | The record is the agreement the item amends, discusses or moves to end     |
| `matched_same_project`      |    1 | Lite-On (McKinney): JETI application J0030 for the same project            |
| `not_found`                 |   15 | A Ch. 380/381 (or 312) action searched by name in the whole table; none    |
| `too_recent`                |    5 | Approved less than 14 days before the table's update                       |
| `not_due`                   |    3 | 2026 Ch. 312 abatements (Winkler/Cipher, Dallas/Amarumayu): due 2027-07-01 |
| `not_in_registry`           |   38 | TIF, NMTC, Harris FTZ PILOTs, closed sessions, Enterprise Zone, EDC deals  |
| `recipient_not_recorded`    |    1 | Recipient left blank by the pilot on purpose; not searched by name         |

- **Filed:** El Paso's H&N and East FM agreements, Eaton's amendment, Lewisville's Legacy Parks
  VR and three Harris County Ch. 381 agreements are on file within weeks of approval.
- **Not on file:** 15 city and county Ch. 380/381 actions approved Jan–Oct 2026, including
  Dallas's Morgan Stanley (up to $18.5M), Dallas Wings, Veterans Community Project and Meadow
  Sycamore agreements and El Paso's Astroscale agreement. Dallas's whole 2026 file holds 3
  city agreements. Eight 2026 amendments (RedBird Mall's fifth, Legate's, HOPS Keller's from
  $159,049 to $259,049, VENU/Notes Live, ...) are not on file either; only the agreements they
  amend are. An agenda approval is not a signed agreement: some may not be executed yet, and
  the 14-day clock runs from execution. This is a list to ask about, not a finding of breach.
- **Lite-On:** the Comptroller's JETI recommendation packet (p. 7) quotes "McKinney has also
  nominated Lite-On for a $3.5 million Texas Enterprise Zone grant", the same nomination as row
  ti-0227.
- Winkler County's Cipher Black Pearl abatements are not in the Ch. 312 table yet (not due);
  the only Cipher record is a different project (Cipher Barber Lake, Mitchell County, 2025).

**Other states**

- **Iowa (2 rows):** the Legislative Services Agency's note on the IEDA Board's 2026-09-18
  meeting (p. 2) lists "A $1.8 million Investment Tax Credit for Pratt, LLC, located in
  Bondurant": 105 jobs, 20 at $35.11/hour, $97.6M, the same figures as Bondurant's Project Porch
  rows. Project Porch, LLC is the developer; the city's record already names Pratt as end user.
- **South Carolina (8 rows):** no public state register of FILOT fee agreements exists (the
  Department of Revenue receives them; it does not publish them). York County's own later
  readings already name all three code names.
- **North Carolina, Gaston County (9 rows):** NC Commerce's 2026 Rural Infrastructure Authority
  grants in Gaston (DePalo Foods, 30 jobs, $8,352,276; Textum OPCO, 34 jobs, $23,074,802) match
  no code-named project's stated jobs or investment. The nine stay unnamed.
- **Not searched (120 rows):** Florida (the state's incentives portal could not be located in
  this pass), Ohio (no statewide CRA agreement database; agreements are filed with the
  Department of Development but not published), Missouri and the other states.

**No code-named deal was unmasked by a state record.** Gaston Co NC (9), Fort Lauderdale
("Orange Blossom", "Axis"), Sumter Co FL ("Ruby", "OnRamp"; the termination letter already names
Ruby's company) and Farmers Branch's closed-session project numbers remain as the local record
leaves them. The ones that are named (York Co SC, Union Co NC, Lee's Summit, Bondurant) were
named by the local record itself.

**Method.** State files fetched with `check-fetch.mjs` (robots.txt obeyed, ≥ 2 s per host), 7
files, 24.3 MB, stored under source `tax_incentives_research` (`research-snapshots.mjs --topic
tax_incentives`); `snapshots.csv` and `archive.csv` list them, and each `state_matches.csv` row
carries `source_snapshot_id`. One reader decided each match; `state_join.py` re-checks every one
(the record exists, belongs to the same government, names the stated entity, or the quote is on
the cited page) and fails otherwise. The state files also hold officials' and filers' names and
contacts and some agreements with private individuals: none of that is copied into the repo.

**Limits.** Name matching misses agreements filed under a different legal entity than the
agenda names (affiliates, "and/or its affiliates"). One reader, no second check. Texas only for
bulk tables; other states by targeted search.

## Next steps

- ~~Read the staff reports and agreements behind the 221 deal rows~~ Done above for CivicClerk
  attachments and Legistar staff reports; Legistar attachment files remain unread (robots).
- Re-fetch the 168 Legistar rows live once the backfill is done (or with the maintainer's OK).
- ~~Join to state records~~ Done above (Texas tables, Iowa, NC). Next: Florida's incentives
  portal; ask Dallas and El Paso about the 2026 Ch. 380 agreements not on file.
- Run the same query weekly as an alert feed as more governments' agenda items load.
