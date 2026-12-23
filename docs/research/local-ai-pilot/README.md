# Pilot: local decisions on artificial intelligence and automated decision tools (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. Same method as the
[surveillance-tech pilot](../surveillance-tech-pilot/README.md) and the
[tax-incentives pilot](../tax-incentives-pilot/README.md): same evidence shape, same fetch etiquette.
**Evidence: [`evidence.csv`](evidence.csv)**, 332 agenda-item rows: 176 from the first pass and
156 from the [re-run after the 2026 backfill](#re-run-after-the-2026-backfill-2026-12-03). One-page summary for funders
and journalists: [`SUMMARY.md`](SUMMARY.md). Every number below and in the summary comes from
`summary.py` run over `evidence.csv`.

The file records what governments put on their agendas about AI and what the platform recorded as
the outcome. It does not judge the technology, the vendors or the decisions.

## Counts

| Step                                                     | Count (after the re-run; first pass in the re-run table)                   |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| Agenda items searched (live, not superseded)             | 577,144 in 561 governments (first pass: 261,662 in 558)                    |
| Raw title hits read (two queries, `search.sql`)          | 649 rows: 346 in the first pass + 303 new (`rerun_search.sql`)             |
| Kept after reading every title (`triage.csv`)            | **332 rows** = 51.2% of hits (176 + 156)                                   |
| Quote found in ODW's stored raw answer, sha256 unchanged | 332 / 332 (308 stored answers, all 308 sha256 match)                       |
| Quote found in the official record re-fetched today      | 106 / 106 (78 first pass + 28 re-run sample)                               |
| Matters (the same item across committee and council)     | 274                                                                        |
| Governments / states / people                            | 150 / 34 / 35.1M                                                           |
| Rows also in the surveillance-tech pilot                 | 11 rows, 9 matters (`surveillance_pilot_row`; none of the new rows so far) |

By kind (rows / matters / governments): governance (policies, strategy, task forces, training,
general discussion) 166 / 145 / 97; gunshot detection 24 / 12 / 9; facial recognition 22 / 18 / 11;
other public-safety AI 22 / 18 / 16; generative-AI and productivity tools 22 / 20 / 10; chatbots
17 / 12 / 11; permitting and planning 14 / 9 / 6; other software 13 / 12 / 9; traffic and
infrastructure 12 / 11 / 10; transcription and translation 8 / 7 / 4; rules on others' use of AI
6 / 6 / 5; money from AI companies 4 / 3 / 3; health 2 / 2 / 2.

By class (rows / matters / governments): policy and rules 85 / 76 / 56; discussion 73 / 68 / 46;
new contract 58 / 46 / 32; renewal or amendment 31 / 25 / 17; funding or grant 26 / 20 / 14;
oversight report 17 / 5 / 5; task force 14 / 12 / 7; other resolution 12 / 8 / 6; training
10 / 9 / 8; AI-use disclosure 6 / 5 / 2.

The index grew while this ran (the Legistar backfill was live): at 13:40Z the same two queries
returned 180 + 176 hits. Those 10 hits were not read then; the re-run below read them with the
rest of the backfill.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass with its own method; it
does not redo it.

1. **Search** ([`rerun_search.sql`](rerun_search.sql)): `search.sql`'s two queries, unchanged, as one
   query over the whole live index (577,144 items in 561 governments, `superseded_at IS NULL`):
   651 hits (315 + 336).
2. **Old hit set.** `triage.csv` listed only kept ids, so the first pass's raw hits were rebuilt by
   time: hits first seen at or before 2026-12-03T10:28:44.486Z (the latest `first_seen_at` among the
   kept items) number 348 (175 + 173), two more than the README's 346 (175 + 171); the next hit was
   first seen 71 seconds later. The two extra hits in query 2 cannot be identified (the first pass
   kept no list of dropped ids) and are counted as read. All 176 kept ids are in that set and none
   is superseded, so no first-pass row is dropped. **303 new hits** (140 + 163;
   [`rerun_hits.txt`](rerun_hits.txt): id and query, no titles).
3. **Triage** ([`rerun_triage.csv`](rerun_triage.csv): id, query, decision, kind and class or the
   reason; no titles). All 303 titles were read by hand with the first pass's rules (long titles
   read in full). **156 kept**, appended to `triage.csv`; 147 dropped: AI data centers (40, 23 of
   them one Jackson Co. MO siting resolution on successive agendas, 7 Pembroke Park FL's M-1 text
   amendment), string and name collisions (53: "regenerative" and "open air", Maui ward codes,
   "Mount Sinai-Coram" matching `ai-`, Juneau's "(AI)" amendment code, "Male/AI", "Analysis of
   Impediments (AI)", the Al Zampa bridge), Clearview library, plats and companies (11), AI only in
   the vendor's or company's name (13: Placer.ai, CityData.ai, NuReal.ai, Global AI), Polimorphic,
   GovWell and SoundThinking titles that name no AI product or action (3), plain transcription
   services (6), public comment by named residents (6), AI as a topic for residents or for another
   level of government (6) and other subjects, omnibus lists or titles that give no action (9).
   Judgement calls, following first-pass precedent: Vallejo's monthly
   surveillance usage reports are kept (as ai-0029) and so are its facial-recognition policy items;
   GovWell "AI Support", Polimorphic with no AI in the title and SoundThinking with no product named
   are dropped; Portage Co. WI's HR committee reports, where AI is one line of an omnibus list, are
   dropped; the Texarkana precedent keeps Munster IN's "Predictive Modeling" for lead lines and
   Portage Co.'s predictive-analytics traffic grant.
4. **Rows** ([`rerun_build.py`](rerun_build.py)): ai-0001 to ai-0176 pass through byte for byte
   (except two first-pass `matter_key`s, step 7); ai-0177 to ai-0332 are appended with `build.py`'s
   column logic and order. Each new item's fields come from its stored answer parsed with the
   meeting loader's own parser (`@gap-map/core` `parseAgendaItems`) plus the meeting and government
   from D1; all fields of all 156 items (title, item number, matter, action, outcome, snapshot
   sha256, R2 key, government, population) were then checked equal to D1 with one hash per item.
   `vendors.csv` gained twelve vendor patterns for the new rows (Tranquility AI, Carbyne, Readyly,
   Polimorphic and others); the first-pass rows' `vendor` column is unchanged.
5. **Verification.** Stored: the 145 answers behind the new rows were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic): 145 / 145 sha256 equal
   `source_snapshots`, and `quote_check.py` found 156 / 156 quotes word for word. Live: a
   `random.seed(20261203)` order of the new rows' answers, fetched with `check-fetch.mjs
--min-delay-ms 5000` (robots.txt read first, no wall, no refusal): 9 webapi.legistar.com answers
   (10 rows), 8 byte-identical to the stored copy (Monterey's answer changed since; the quote is
   still in it); 16 CivicClerk answers on 14 hosts (18 rows), quotes found (CivicClerk answers are
   generated per request, so bytes differ). 28 / 28. No eScribe answer was in the sample.
6. **Surveillance cross-reference.** `build.py`'s join on `agenda_item_id` against the
   surveillance-tech pilot's current `evidence.csv` finds none of the 156 new rows (that pilot has
   not been re-run over the backfill yet). Its re-run will likely share the new Vallejo usage
   reports, the facial-recognition items (Orange Beach, Vallejo, Maui, Milwaukee, Milwaukee Co.,
   Greenwood Village) and the gunshot-detection items (Macon-Bibb, Newark, North Richland Hills,
   Roanoke, Milwaukee); `surveillance_pilot_row` should be refreshed then.
7. **Privacy.** Names of private people in the new quotes (a business-development center director,
   an association's staff member, a presenter) are `[name removed]`, from a names list kept outside
   the repo (`REDACT_FILE`). Officials and staff acting in office stay. `matter_key` lowercases the
   title for CivicClerk and eScribe rows, so the new keys are built from the redacted title; the
   re-run found two first-pass keys (ai-0048, ai-0049, Mammoth Lakes) still carrying presenters'
   names and `rerun_build.py` replaced them there (the only change to first-pass rows).

| Step                                    | First pass                        | After re-run                           |
| --------------------------------------- | --------------------------------- | -------------------------------------- |
| Live items searched                     | 261,662 in 558 governments        | 577,144 in 561 governments             |
| Raw hits (`search.sql`)                 | 346 (175 + 171)                   | 651 (303 new; 348 rebuilt as old)      |
| Kept rows                               | 176                               | 332                                    |
| Matters                                 | 152                               | 274                                    |
| Governments with a row                  | 83                                | 150                                    |
| States                                  | 23                                | 34                                     |
| Population of those governments         | 25.3M                             | 35.1M                                  |
| Stored check (sha256 = D1, quote found) | 176 / 176 (163 answers)           | + 156 / 156 (145 / 145 answers)        |
| Live check                              | 78 / 78                           | + 28 / 28 (10 Legistar, 18 CivicClerk) |
| GETs, webapi.legistar.com               | 20 (+171 in the attachments pass) | + 10 (1 robots.txt + 9 answers)        |
| GETs, CivicClerk / eScribe              | 54 answers (+ attachments pass)   | + 30 (14 robots.txt + 16 answers) / 0  |

Platform window of the index the re-run searched (live items; "before" = first seen at or before the
first pass's last kept item):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      177,058 |
| CivicClerk | 315,911 |         394 | 2026-01-01 to 2026-12-22 |       76,968 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        7,344 |

The "before" items now total 261,370, 292 fewer than the first pass's 261,662: items superseded since
(the Legistar and CivicClerk reshapes); no kept item was among them.

**What the new rows add.** 67 governments with no first-pass row. Adopted or approved AI-use
policies in Colusa Co. CA, Clive IA, Heber UT, Brazoria Co. TX, La Plata MD, Seminole Co. FL,
Brookhaven NY, Smyrna TN and Cumberland Co. ME; Milwaukee's council adopted an inventory of the AI
products city agencies use, and Milwaukee Co. asked for an annual AI report. Roanoke VA approved an
encroachment permit for gunshot-detection sensors 5-2 in April and repealed it 7-0 in July. Maui Co.
HI took up Bill 112, a new code chapter on facial recognition technology (the title does not say
what it allows). Purchases include Douglas Co. CO's Carbyne APEX 911 platform ($2.63M over five
years), Newark NJ's ShotSpotter subscription (up to $1.87M a year) and Macon-Bibb GA's ($524,000 a
year for three years).

**Not done (proposed).**

- Outcomes for the 119 new rows with none recorded: Legistar matter histories for the new Legistar
  matters without an outcome (~25 webapi.legistar.com GETs with robots.txt, once the roll-call pass
  frees the host) and CivicClerk minutes for the meetings behind the other rows (~70 hosts, ~150 GETs
  with robots.txt).
- The attachments pass (`attachments.csv`) for the new purchase, renewal and funding rows (~45 rows:
  ~40 Legistar matter texts and ~60 CivicClerk attachment files).
- A second reader for the re-run's classification, and a refresh of `surveillance_pilot_row` after
  the surveillance-tech re-run.

## Method

1. **Search ODW's own data, not the platforms.** Two read-only D1 queries (`search.sql`) over
   `agenda_items.title` for the terms in `terms.csv`. The agenda-items index holds Legistar,
   CivicClerk and eScribe governments; CivicClerk and eScribe only from 2026-10-03 (see the
   surveillance pilot for the platform windows). No request went to any meeting platform for the
   search.
2. **Terms.** The brief's list (AI-use policies, chatbots, transcription, analytics, gunshot
   detection, bans, task forces, automated decision tools), common AI terms, and a few vendor
   names (`terms.csv`). The word "AI" is matched as a whole word only.
3. **Triage by hand.** Every one of the 346 titles was read. Kept: a government's own AI policy,
   strategy, task force, training or discussion; purchases, renewals, grants and funding of
   products the title describes as AI (or that are AI by nature: facial recognition, gunshot
   detection); rules or resolutions on others' use of AI; disclosures that minutes or transcripts
   were AI-generated. Dropped (`triage.csv` lists only kept ids):
   - name and string collisions: AI Engineers Inc., AI Construction LLC, bond "Series AI",
     "Prepared By: AI/JR", LLMD districts, "open air", "regenerative", Clearview Library, a
     transcription error, Maui ward codes (WAI-), Denver contract numbers (MOEAI-);
   - AI only in the vendor's name, not in what is bought: Placer.ai foot-traffic analytics
     (9 rows), Spencer AI Consulting, CoreMobile AI, GovWell "AI Support" (title gives no action),
     Polimorphic (title does not say AI), SoundThinking CrimeTracer (crime-records software);
   - plain transcription services with no AI in the title (Rev.com, VIQ, M2COMSYS, court
     reporting, radio transcription);
   - **AI data centers** (17 rows: Appleton, Wellington, Boston hearing, Amarillo, South Bristol
     via Ontario Co, Jackson Co MO, Dane Co): land-use decisions covered by the
     [data-center pilot](../datacenter-pilot/README.md);
   - AI as a topic for residents rather than a government action: scam-awareness material (El
     Dorado Co, Cupertino), youth clubs and programs, a library-board presentation by a private
     company, public-comment speakers, approvals of AI-board minutes (Orland Park, 9 rows).
4. **Verify against the stored source.** Each item came from an agenda answer ODW already holds
   byte for byte in R2 (`civic-sources`, `sources/agenda_items_<platform>/...`) and registered in
   `source_snapshots`. `read_stored.mjs` read all 163 answers back through the api
   (`GET /admin/agenda-items/snapshot/:id`, no platform traffic): all 163 have the sha256 recorded
   in `source_snapshots`. `quote_check.py` found every item's text word for word in its answer
   (176 / 176).
5. **Verify against the live official record.** `projects/gap-map/scripts/check-fetch.mjs`
   (robots.txt read before every request, at least 5 s per host, walls recorded and never worked
   around) re-fetched every CivicClerk and eScribe answer (54 URLs) and a seeded random 20 of the
   109 Legistar answers (`random.seed(20261203)`; 20 requests to `webapi.legistar.com`, under the
   25 agreed). No wall, no robots refusal. The quote was found in all 78 items those answers
   carry. All 20 Legistar answers were byte-identical to the stored copy; CivicClerk and eScribe
   answers are generated per request, so their bytes differ (`live_same_bytes = no`).
6. **Classify.** One reader set `kind` and `cls` from the item text. No second reader.
7. **Link to the surveillance pilot.** `build.py` joins on `agenda_item_id` with
   `../surveillance-tech-pilot/evidence.csv`; the 11 shared rows (facial recognition, gunshot
   detection, Fresno's Axon package, Vallejo's usage report) carry that pilot's row id.

### Raw sources

Every row's `snapshot_row`, `snapshot_sha256` and `r2_key` point at the raw answer stored in R2 and
registered in `source_snapshots` before this pilot, which satisfies `.claude/rules/sources.md`
with no new storage and no cost. The live re-fetches are a check, not a new source: their sha256
is in `live_sha256`, the files are not stored (the same choice the surveillance pilot made: they
duplicate stored answers, and CivicClerk/eScribe answers are regenerated per request). No
research-archive topic was added.

## `evidence.csv`

Same columns as the surveillance pilot, with `kind` in place of `tech` and one added column.

| Column                                                    | Meaning                                                                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `row_id`                                                  | `ai-0001` … sorted by state, government, date                                                                        |
| `state`, `government`, `population`, `gov_id`             | Census of Governments name and population; `governments.id` in the civic directory                                   |
| `platform`                                                | `legistar`, `civicclerk` or `escribe`                                                                                |
| `kind`                                                    | What the AI is for (below)                                                                                           |
| `cls`                                                     | What the government did (below)                                                                                      |
| `date`, `body`, `item_number`                             | Meeting date and body as the platform gives them                                                                     |
| `matter_file`, `matter_type`                              | The platform's file number and type                                                                                  |
| `action`, `outcome`, `outcome_raw`                        | The recorded action and its result (`passed` / `failed` / `other`; blank = nothing recorded yet). One row per motion |
| `votes`, `vote_attribution`                               | Named-vote counts on the item as stored (`yes:7;no:1`). Shown as stored, see Limits                                  |
| `amount`, `vendor`                                        | Dollar figures and vendor names found in the item text (`vendors.csv`)                                               |
| `matter_key`                                              | Groups one matter across meetings (Legistar matter id, else platform + tenant + normalized title)                    |
| `evidence`                                                | Public page: the Legistar matter, else the meeting's page                                                            |
| `source_file`                                             | The agenda answer the quote is in                                                                                    |
| `quote`                                                   | The item text as published; names of private individuals replaced by `[name removed]` (`redact.txt`)                 |
| `agenda_item_id`                                          | `agenda_items.id`                                                                                                    |
| `snapshot_row`, `snapshot_sha256`, `r2_key`, `fetched_at` | The stored raw answer                                                                                                |
| `stored_check`                                            | `sha_match+exact`: stored bytes match the recorded sha256 and the quote is in them                                   |
| `live_check`, `live_sha256`, `live_same_bytes`            | Re-fetch of 2026-12-03: `exact` or `not_rechecked`                                                                   |
| `surveillance_pilot_row`                                  | The same agenda item's `st-` row in the surveillance-tech pilot, if any                                              |

**Kinds (`kind`).** `governance` (the government's own AI policy, strategy, task force, training,
general discussion), `genai_productivity` (ChatGPT, Copilot, Gemini, Grammarly, AI features in
office and data software), `chatbot` (public-facing chatbots), `transcription_translation`,
`permitting_planning` (AI plan review and permitting), `public_safety` (AI in policing, dispatch,
probation and jails other than the next two), `facial_recognition`, `gunshot_detection`,
`traffic_infrastructure` (traffic analytics, video detection, predictive infrastructure models,
street-imagery analysis), `health`, `regulation_private` (rules or resolutions about others' use
of AI), `ai_company_funds` (money or credits from AI companies), `other_software`.

**Classes (`cls`).** `contract_new`, `contract_renewal` (renewal, amendment, addendum, payment for
past service), `funding_grant` (budget, investment memo, grant application or acceptance,
donation), `policy_rules` (use policies, codes of ethics, ordinances), `task_force` (working
groups, AI boards and their bylaws), `training` (staff AI training), `discussion`
(presentations, updates), `oversight_review` (status or usage reports), `other_resolution`
(resolutions of intent, support or urging), `ai_use_disclosure` (an agenda item saying minutes or
transcripts were machine-generated). No item in the window banned or paused a government's own
use of AI; the closest are workplace rules on wearable AI devices (Winter Park, Oklahoma Co).

## Precision

- **Search precision:** 176 of 346 title hits kept (50.9%) in the first pass; 156 of 303 (51.5%) in
  the re-run. The short word "AI" and the substring
  `ai-` drew most of the collisions.
- **Verification:** 332 / 332 against the stored raw answer; 106 / 106 against the live record
  (78 first pass, 28 re-run sample).
- **Classification:** one reader, no second check. Borderline calls: the Riverside
  transportation grant (AI video detection is one line of a larger grant) and Texarkana's
  "Predictive LSL Model" (lead service lines; the title does not say AI or machine learning) were
  kept; Washtenaw's OpenAI community grant and Boston's Anthropic credits are counted as money
  from AI companies, not AI use.

## Limits and blind spots

- **Coverage.** 558 governments with an API meeting platform, skewed to large places;
  AgendaCenter and self-hosted sites were not searched.
- **Window.** January to December 2026 on all three platforms after the re-run (the first pass had
  CivicClerk and eScribe only from 2026-10-03).
- **Titles only.** The search read item titles, not attachments or minutes. Software bought with
  AI features that the title does not mention (most of it, likely) is missed, and so are AI
  clauses inside larger technology contracts.
- **Amounts are as written in the title.** The first figure is often a whole package or grant, not
  the AI part: Fresno's $26.6M Axon agreement covers body cameras, Tasers, ALPR and drones as
  well as "AI Era tools"; Riverside's $9.9M is the whole school-safety grant; Pomona's AI call
  triage is $51,000 of a $326,508 renewal. `SUMMARY.md` states the AI part by hand where the title
  gives it.
- **Outcomes and votes are as recorded.** 112 of the first 176 rows and 119 of the 156 re-run rows
  have no outcome yet (231 of 332). Two stored records
  conflict with their action text: Denver's Citibot amendment (2026-10-13, outcome failed, stored
  tally 3 yes, 9 no, action "adopted") and Dane Co's bid waiver (outcome failed, action
  "approved"). Check the minutes before citing either.
- **An outcome is the motion's, not the item's.** 2 rows whose motion only put the item off are `passed`. Read `action` beside it ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **Texas training items.** Several Texas counties enrolled staff in AI training to meet Texas
  Government Code 2054.5191; these are state-mandated, not local initiatives.

## Attachments and minutes (follow-up, 2026-12-03)

The agenda titles left 112 rows without an outcome. Vendor, amount, term and policy scope were
often only in the attachments. A second pass read those documents. **Findings:
[`attachments.csv`](attachments.csv)**: 252 quoted findings in 117 rows (57 governments, 18
states). `evidence.csv` is unchanged. It still holds what the agenda recorded, and
`attachments.csv` adds to it by `row_id`.

| Field          | Findings | What it holds                                                                  |
| -------------- | -------: | ------------------------------------------------------------------------------ |
| `amount`       |       59 | Dollar figures, with the AI part named where the papers separate it            |
| `vendor`       |       54 | Company in the contract, memo or minutes (resellers and funders named as such) |
| `term`         |       41 | Contract or grant period, renewals                                             |
| `outcome`      |       36 | What minutes or the Legistar matter history say happened                       |
| `product`      |       34 | What is bought                                                                 |
| `policy_scope` |       28 | Who and what a policy covers                                                   |

Of the 74 purchase, renewal and funding rows, 59 now have an amount and 53 a vendor from the
documents.

**What was read.**

- **CivicClerk (53 rows) and eScribe (3 rows).**
  - The 54 meeting answers were re-fetched (54 GETs) for fresh attachment links.
  - The 61 item attachments were fetched (61 GETs).
  - Minutes were fetched for 20 of the meetings: 19 CivicClerk files and the eScribe minutes
    page. Polk Co TX's minutes file was over the 30 MB limit and was not read.
  - 16 CivicClerk rows have no attachment.
- **eScribe attachments are walled.** The three Mammoth Lakes attachments (`filestream.ashx`)
  answered 403. That was recorded and not worked around. The minutes page gave the outcomes.
- **Legistar (120 rows, 96 matters with ids): 171 GETs to `webapi.legistar.com`, the budget the
  maintainer agreed.** The requests were at least 5 s apart (the roll-call pass shares the host), and
  the run was set to stop at the first 429 or 5xx. None came.
  - 47 matter histories: every matter with no outcome. 16 have a recorded action; the other 31
    tenants publish no history.
  - 62 version lists and 62 matter texts: every purchase, grant and policy matter, using the
    latest version's text (`MatterTextPlain`). 50 texts have body text; the other 12 are a
    title only or empty.
  - Legistar attachment files (`legistar1.com`, `legistar2.granicus.com`) are disallowed by
    robots.txt. They were not fetched or listed.
- **Etiquette.** Every request went through `projects/gap-map/scripts/check-fetch.mjs`: robots.txt
  read first, at least 5 s per host, walls recorded. There were 0 robots refusals, and the only
  walls were the 3 eScribe files.

**How the findings were made.**

- **Text.** PDFs were read with `pdftotext -layout`. Eight scanned PDFs were read by OCR
  (`attachments_ocr.py`, RapidOCR, 150 dpi; `text_method = ocr`). OCR can misread names and
  figures, so check the stored PDF before citing those rows, including Winkler Co's 3-1 vote.
  eScribe minutes are tag-stripped HTML. Legistar histories are the raw JSON. Legistar matter
  texts are the `MatterTextPlain` field decoded from the stored JSON
  (`text_method = json:MatterTextPlain`).
- **Reading.** Each finding was read by hand (`attachments_grep.py`) and recorded with
  `attachments_add.py`, which refuses a quote that is not word for word in the file's text.
- **Build.** `attachments.py` rebuilds the CSV and checks every quote again. It refuses to run
  without the names list (`REDACT_FILE`, kept outside the repo; rulings/odw-no-private-names).
- **Names.** Quotes name only public officials acting in office, agencies and companies.
  Private people named in the documents are left out of every quote: speakers, applicants'
  agents, honorees, payees and vendor staff.

**Raw sources.** Every answer read is stored byte for byte in R2 under
`sources/local_ai_research/` and registered in `source_snapshots`: 219 distinct files (see
`snapshots.csv`; `archive.csv` shows 219 / 219 sha256 match). Identical answers, such as empty
histories, are stored once. CivicClerk file links carry a one-day access token. `source_url`
drops the token, so re-fetch through the meeting answer.

**What changed in the picture.**

- **Outcomes.** 33 of the 112 rows with no outcome now have one, so 79 still have none. Most are
  presentations, discussions and board reviews that end in "no action". Several purchases
  passed on consent agendas: Galveston's Clearview AI, Urban SDK and ChatGPT Enterprise
  purchases, and Chaffee Co's $100,000 website and AI budget line. Boston's ShotSpotter
  resolution was referred to committee after an objection.
- **"Passed" was not always adoption.**
  - Washington Twp MI voted 7-0 to table its AI policy and send it to the IT Committee
    (`ai-0097`).
  - Green Bay's arts commission referred an AI-in-public-art policy to staff (`ai-0162`).
  - Modoc Co's chatbot contract was first pulled by the department to rework its terms
    (`ai-0038`), then passed two weeks later (`ai-0039`).
- **The biggest AI-specific amounts**, from the papers:
  - Denver: Citibot chatbot amendment +$3.89M, to $4.34M through 2031. ComplyAI plan review
    $4.59M through 2031.
  - Fresno Co: Cognisen probation analytics $3.09M over five years.
  - Harris Co: Archistar permitting $1.999M for two years, plus a $754,000 subscription.
  - San Bernardino Co: Aidoc medical-imaging AI +$1.14M, to $1.58M through 2030.
  - Hernando Co: SwiftGov extended from one year to four.
  - San Mateo Co: Anaplan AI budget features +$827,306, and Cognisen's PearlChat for probation
    +$659,082.
- **Policing AI.**
  - Clearview AI appears at $49,375 a year in Amarillo, $39,900 for two years in North Port,
    $43,950 for three years in Orange Beach, about $28,500 a year in Galveston and $288,000 a
    year in Harris Co (sole source).
  - Fontana's police are buying Closure Intelligence investigative AI, sole source, for $375,000
    from asset-seizure funds.
  - Fresno's $26.6M Axon package includes the "AI Era" bundle (Draft One report drafting,
    transcription, translation). The papers do not price the AI part.
- **Policy scope.** Most policies cover all employees, contractors and volunteers.
  - Crowley TX exempts police use of AI against crime and security incidents (`ai-0122`).
  - Harris Co bars departments from buying or piloting AI with wide impact without IT review.
  - Galveston, Watauga and Ingleside name officials too.
- **Classification flags for a second reader.**
  - Fayette Co TN's "AI Regulation Committee" (`ai-0118`) works on AI and data-center
    rezonings under a moratorium. That is land use, and it may belong in the data-center pilot.
  - Green Bay's two rows are about AI in public art, not government AI use.
  - Texarkana's "Predictive LSL Model" contract papers (`ai-0131`) never say AI or machine
    learning.
  - Several "AI" purchases are mostly something else, and their amounts are package totals:
    Ocala's $578,413 Microsoft renewal, Santa Barbara's $510,675 Box agreement and Fresno's
    Axon package.

**Limits of this pass.**

- One reader, no second check. Outcomes come from minutes as published, and draft minutes can
  change.
- 79 rows still lack an outcome. Many Legistar tenants publish no matter history, and many
  CivicClerk meetings had no minutes yet.
- Two texts disagree with themselves. Orland Park's Citibot year 1 is $43,500 in the motion and
  $45,500 in the financial note. San Mateo's PearlChat end date is 2030-04-10 in the title and
  2030-04-30 in the fiscal note. Both values are recorded.
- Attachments were read for the fields above only. Clauses on data use, model training and
  audit rights were not extracted.

## Files

- `evidence.csv` — the 332 rows (ai-0001 to ai-0176 first pass, ai-0177 to ai-0332 re-run). `summary.py` — every number in this README and `SUMMARY.md`.
- `rerun_search.sql`, `rerun_hits.txt`, `rerun_triage.csv`, `rerun_build.py` — the re-run after the
  2026 backfill (query, new hit ids, decisions, the script that appends the new rows).
- `search.sql` — the two D1 queries. `export.sql` — the per-item export. `terms.csv`, `vendors.csv` — term and vendor lists.
- `triage.csv` — kept agenda-item ids with `kind` and `cls`. `redact.txt` — how names are removed (the list stays outside the repo; `REDACT_FILE`).
- `read_stored.mjs`, `quote_check.py` — copied unchanged from the surveillance pilot.
  `build.py` — writes `evidence.csv`.
- `attachments.csv` — findings from attachments, minutes and matter histories, one per row and
  field, with quote, source URL, sha256 and R2 key. `attachments.py` builds it from
  `attachments_findings.jsonl` (hand-read findings) and `attachments_files.json` (which stored
  file each finding is in). `attachments_add.py`, `attachments_grep.py` and `attachments_ocr.py`
  are the reading tools. `snapshots.csv` and `archive.csv` list the stored files.

**Reproduce.** Run `search.sql` with the D1 tool and read the titles; put the kept ids in
`triage.csv`; export their rows with `export.sql` to `items.json`;
`ADMIN_SECRET=proxy-injected node read_stored.mjs items.json STORED/`;
`python3 -I quote_check.py items.json STORED/ qc_stored.json`; re-fetch the `source_file` URLs
with `check-fetch.mjs --min-delay-ms 5000`, save each body as `LIVEB/<snapshot_id>.body` and run
`quote_check.py` on that folder; `REDACT_FILE=NAMES.txt python3 -I build.py items.json qc_stored.json qc_live.json
live_shas.json STORED/stored.json`; `python3 -I summary.py`.

## Next steps

- Re-read CivicClerk minutes and Legistar histories as they are published, for the 79 rows
  still without an outcome.
- A second reader for the classification flags in the attachments section.
- Re-run weekly over the agenda-items index as an alert feed for new AI policies (a query, no crawl).
- Search the item text and attachments for AI clauses in general technology contracts.
