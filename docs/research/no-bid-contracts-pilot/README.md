# Pilot: no-bid and emergency contracts in local agendas (2026-12-03)

Read-only research. No D1 writes, no LLM calls from ODW code, nobody contacted. Same approach as
the [police-settlements](../police-settlements-pilot/README.md) and
[tax-incentives](../tax-incentives-pilot/README.md) pilots: a query over the agenda items ODW has
already loaded and stored raw, not a new crawl.
**Evidence: [`evidence.csv`](evidence.csv)**, 3,750 contract decisions (2,041 from the first pass,
1,709 added by the [re-run after the 2026 backfill](#re-run-after-the-2026-backfill-2026-12-03)). One page for funders and
journalists: [`SUMMARY.md`](SUMMARY.md). Every number below comes from `summary.py`.

## Summary

- **Searched** the 577,029 live agenda items (2026 meetings) of the **561 governments** whose
  agendas ODW loads from Legistar (157 governments), CivicClerk (394) and eScribe (10). The first
  pass searched 240,695 items of 558 governments.
- **Candidates:** 13,668 items whose title names a route around competitive bidding
  ([`candidates.sql`](candidates.sql)), grouped into **9,591 matters** (repeats of one Legistar
  matter, or the same title in the same government, count once). First pass: 7,893 items, 5,193
  matters.
- **Rule pass** ([`classify.py`](classify.py)) set aside 5,292 matters (re-run: 2,393 more, same
  rules; the first pass's 2,899 were): 1,201 where the words mean
  something else (mostly Ohio and Washington ordinances "declaring an emergency", "emergency
  medical/management"), 7 more emergency items with no purchase, 288 not purchases (grants, tax
  credits, bonds, job titles), 71 with no procurement act, and 1,332 change orders that do not state both the change and the contract
  amount (1,158) or add less than 25% or $50,000 (174).
- **Read by hand:** the other 4,299 matters (2,294 first pass, 2,005 re-run); 4,246 had a
  confirmed stored answer (2,271 + 1,975) and were each read (first pass: four readers; re-run:
  one reader; rubric in [`reader_rubric.md`](reader_rubric.md)). Readers dropped 195
  (agreements with other governments, nuisance assessments, competitive awards, withdrawn items,
  memberships with no purchase, 6 rule changes; [`excluded.csv`](excluded.csv)); the re-run's
  reader dropped 264 more (459 in all).
- **Kept 3,750 decisions in 256 governments, 38 states, 46.9M people** (first pass: 2,041 in
  175 governments, 33 states, 38.7M):

| Route stated in the record                  | Decisions | Governments | Amount stated |
| ------------------------------------------- | --------: | ----------: | ------------: |
| Cooperative / piggyback / state contract    |     1,984 |         153 |         1,528 |
| Sole or single source                       |       728 |         111 |           519 |
| Bidding waived, exempted, "non-competitive" |       475 |          53 |           275 |
| Emergency procurement or ratification       |       327 |         112 |           157 |
| Change order / amendment adding >= 25%      |       236 |          35 |           230 |

- **Checks:** every quote found word for word in the stored, hash-checked platform answer; every
  vendor, amount and justification found word for word in the item's record; hand check 59/60
  right; 348 rows' source files fetched again live (178 files, 0 walls, 0 refusals), every quote
  still present. Re-run: every new quote found in its hash-checked stored answer (1,709/1,709);
  a seeded live sample of 88 new rows (25 files) all still hold their quote.

## Notable items (all in `evidence.csv`, quoted from the official record)

| Row     | Government         | What the record says                                                                                                                                        | Date       |
| ------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| nb-0677 | DeKalb Co GA       | Ratifies an emergency purchase: Snapfinger wastewater plant Phase 3C, Ruby-Collins, Inc., not to exceed $32,371,087                                         | 2026-05-12 |
| nb-1511 | Dallas TX          | Five-year 9-1-1 software and network contract, "AT&T Enterprises, LLC, sole source", not to exceed $28,242,272.05                                           | 2026-04-08 |
| nb-1856 | Harris Co TX       | "Sole source exemption from the competitive bid requirements" for the toll back office system, $14,500,000                                                  | 2026-07-30 |
| nb-1383 | Toledo OH          | Five-year refuse and recycling contract with Republic Services, up to $13,200,000 a year, "waiving the competitive bidding requirements of TMC Chapter 187" | 2026-05-26 |
| nb-0279 | Contra Costa Co CA | Jail food service amendment, Summit Food Service: +$12,000,000 to a new limit of $21,000,000                                                                | 2026-09-08 |
| nb-1247 | Washoe Co NV       | Report of an emergency procurement contract (NRS 338.011) after a flash flood, Sierra Nevada Construction, est. $4,300,000                                  | 2026-09-08 |
| nb-0338 | Fresno Co CA       | "A suspension of competition is warranted" to hire special legal counsel, Manning Kass LLP, $7,500,000                                                      | 2026-11-17 |

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded Jan-Sep 2026 agenda history (Legistar, and CivicClerk + eScribe). The same
`candidates.sql` was run over the whole live index and the same rules, rubric and checks applied.

- **Old set reproduced exactly:** hits with `first_seen_at <= 2026-12-03T10:09:31.392Z` (the latest
  first-seen time of any id the first pass listed) are 7,893 items in 5,193 matters, the README's
  counts. None of the first pass's ids is superseded (0 of 5,875 listed ids).
- **New hits:** 5,775 items (Legistar 2,533, CivicClerk 3,176, eScribe 66), 4,425 matters. 27 matters
  (103 items) are other meetings of a first-pass matter and were left as they were; the rule pass set
  aside 2,393; the other **2,005 were read by hand**, one reader, against
  [`reader_rubric.md`](reader_rubric.md) (no LLM calls). Every decision, by agenda item id, is in
  [`rerun_triage.csv`](rerun_triage.csv); the reader's fields are in
  [`rerun_reader_calls.json`](rerun_reader_calls.json).
- **Kept 1,709 new rows** (`nb-2042` to `nb-3750`, appended by [`rerun_build.py`](rerun_build.py);
  the first-pass rows are unchanged except one privacy fix below). Not written: 264 reader drops,
  2 private-individual vendors, 30 eScribe matters whose stored answer `verify_snapshots.py` cannot
  parse into items (`stored_answer_not_confirmed`, as in the first pass).
- **Verification:** 1,214/1,214 stored answers re-hashed to `source_snapshots.sha256`; 1,709/1,709
  kept quotes found word for word in their stored answer; every copied vendor, amount and
  justification found word for word in the record. Live: a seeded sample (`random.seed(20261203)`)
  of 9 Legistar and 16 CivicClerk source files covering 88 new rows, fetched with `check-fetch.mjs`
  at >= 5 s per host: 25/25 fetched, 8 byte-identical, 17 changed bytes with every quote still
  present, 0 missing ([`rerun_recheck.csv`](rerun_recheck.csv)). GETs: `webapi.legistar.com` 10
  (9 + robots.txt), CivicClerk 30 (16 + 14 robots.txt), eScribe 0.

|                         | First pass (2026-12-03) |   After the re-run |
| ----------------------- | ----------------------: | -----------------: |
| Live items searched     |                 240,695 |            577,029 |
| Raw hits                |                   7,893 |             13,668 |
| Matters                 |                   5,193 |              9,591 |
| Kept rows               |                   2,041 |              3,750 |
| Governments             |                     175 |                256 |
| States                  |                      33 |                 38 |
| Population served       |                   38.7M |              46.9M |
| Quotes in stored answer |             2,041/2,041 |        3,750/3,750 |
| Live re-check (rows)    |     348/348 (178 files) | + 88/88 (25 files) |

| Platform   | Rows before | Meeting dates before     | Rows after | Meeting dates after      |
| ---------- | ----------: | ------------------------ | ---------: | ------------------------ |
| Legistar   |       1,774 | 2026-01-05 to 2026-12-08 |      2,427 | 2026-01-05 to 2026-12-08 |
| CivicClerk |         267 | 2026-10-05 to 2026-12-03 |      1,323 | 2026-01-05 to 2026-12-03 |

Reproduce: `REDACT_FILE=names.txt EXPORT_DIR=dir python3 -I rerun_build.py` (inputs listed in its
docstring; the names list stays outside the repo), then `python3 summary.py`.

## Scope

A decision is kept when its **own official record** (title, action text, description) shows the
body, or an official it authorizes, awarding, approving, ratifying, renewing or increasing a
specific contract or purchase, and states one of these routes:

1. `sole_source`: sole or single source, proprietary, only available provider.
2. `emergency`: an emergency purchase, procurement, contract or repair, its ratification, or an
   emergency finding that authorizes specific work without bids (California "continuation of
   emergency" findings included).
3. `bid_waiver`: bidding, quotes or procurement rules waived, exempted, dispensed with or excepted;
   "non-competitive", "no-bid", "suspension of competition", "exempt from procurement".
4. `cooperative`: a purchase through a contract another agency competed (cooperative program,
   piggyback, state contract, GSA, Sourcewell, OMNIA, BuyBoard, H-GAC, TIPS, NASPO, ...). These are
   legal and were competed once by the lead agency; they are here because the buying government
   ran no competition of its own. Filter them out for a strict "no competition at all" list.
5. `change_order`: a change order or amendment adding money to an existing vendor contract, where
   the title states the increase and the prior or new total, and the increase is at least 25% of
   the prior amount and at least $50,000 (`co_increase`, `co_prior`, `co_share`).

If several apply, the route is the one the record gives as the reason competition was not used.
Not kept: advertising for bids, awards to the low bidder, contracts competitively let for
"emergency repair services", agreements with other governments, grants, nuisance-abatement
assessments, memberships in a cooperative with no purchase, items withdrawn, and policies that only
change procurement rules (6, counted in `excluded.csv`).

## Method

1. **Candidates** (`candidates.sql`, read-only `d1_database_query`, run in four pages): live
   `agenda_items` (`superseded_at IS NULL`) whose title matches route words, joined to the
   meeting, government and stored answer (`source_snapshots`).
2. **Rule pass** (`classify.py`): route patterns that need the route words and a procurement act;
   noise phrases removed for "emergency"; the change-order size test from the title's own figures.
3. **Stored copy check** (`read_stored.mjs`, `verify_snapshots.py`): each item's raw platform
   answer read back from R2 through `GET /admin/agenda-items/snapshot/:id` (no platform traffic),
   re-hashed against `source_snapshots.sha256` (1,205 of 1,208 answers; 3 could not be read back,
   23 matters not reported), the item found by its vendor id, the title found word for word, and
   the item's action text and description pulled as its `record`.
4. **Hand read:** four readers (one subagent per batch of ~568, one after another) read every
   record against [`reader_rubric.md`](reader_rubric.md), set the route, and copied the vendor,
   amount and stated justification **as exact substrings**. Their calls are in
   [`reader_calls.json`](reader_calls.json). `build.py` checks every copied field is in the record
   (all were) and writes nothing that is not.
5. **Hand check** ([`hand_check.csv`](hand_check.csv), 60 rows drawn with seed 20261203): each
   row's route and fields read against the full record. 59 right; 1 wrong (a Head Start
   "Competitive and Non-Competitive Purchase" authorization naming no vendor or contract; dropped).
   One build defect found and fixed: change orders that a reader re-routed (from "emergency
   repair services") had no computed share; they now pass the same 25% test (6 failed it and were
   dropped).
6. **Live re-check** (`recheck.py`, [`recheck.csv`](recheck.csv)), with
   `projects/gap-map/scripts/check-fetch.mjs` (robots.txt read and obeyed first, our User-Agent,
   > = 2 s per host): all 173 CivicClerk meeting answers behind the sheet (154 behind kept rows),
   > and 24 Legistar answers for 24 kept rows in 24 different governments at >= 5 s (24 requests to
   > `webapi.legistar.com` plus its robots.txt once: 25, the cap the maintainer set while a backfill uses
   > that host). 178 files cover 348 rows: 21 byte-identical (Legistar), 157 changed bytes (CivicClerk
   > answers carry fresh signed links; 3 Legistar meetings were edited) with every quote still
   > present, 0 missing.
7. **Fields:** `outcome` is ODW's normalized outcome; `vote` is yes-no from ODW's per-member roll
   call or Legistar's `EventItemTally` (counts only, no names).

## Privacy

- No private individuals: 28 kept decisions whose vendor is a person (hearing officers,
  physicians, a financial adviser, artists, and 4 sole proprietors named as "<person> dba
  <business>", found by a scan of the kept quotes) are excluded and counted, not listed by name.
  Their vendor is `[individual]` in `reader_calls.json`.
- `quote` is the item title as the government printed it (up to 600 characters, emails and phone
  numbers removed). Officials' names appear only where a title names a sponsor or presenter.
- `excluded.csv` copies no titles.
- Re-run: 2 new decisions whose vendor is a person (a sole proprietor named as "<person> dba
  <business>" and a one-person law office) are excluded and counted; one new quote naming four
  firefighters who receive gear has their names replaced with `[name removed]`. A scan of every
  first-pass row in every CSV and JSON of this folder (vendor, subject, justification, quote,
  reader calls) found one private name, a vendor's sales manager in the quote of `nb-1229`; it
  is now `[name removed]` (the only first-pass row changed).

## Files

| File                                                       | What it is                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `evidence.csv`                                             | The 3,750 decisions. Columns below.                                            |
| `excluded.csv`                                             | Every matter set aside, by rule or reader, with the reason and agenda item id. |
| `reader_calls.json`                                        | The readers' call on each of the 2,271 read matters.                           |
| `hand_check.csv`, `recheck.csv`                            | The 60-row hand check; the 178 live re-fetches.                                |
| `rerun_triage.csv`, `rerun_reader_calls.json`              | Re-run: every new hit's decision (ids only); the hand read of each new matter. |
| `rerun_build.py`, `rerun_recheck.csv`                      | Re-run: appends the new rows; the 25 live re-fetches of its seeded sample.     |
| `SUMMARY.md`                                               | One page; every number computed by `summary.py`.                               |
| `candidates.sql`, `classify.py`                            | The candidate query and the rule pass.                                         |
| `read_stored.mjs`, `verify_snapshots.py`                   | Read the stored answers back and confirm each item.                            |
| `reader_rubric.md`, `build.py`, `recheck.py`, `summary.py` | The reading rules, the writer, the live check, the numbers.                    |

### `evidence.csv` columns

| Column                                                   | Meaning                                                                               |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `row_id`                                                 | `nb-0001` ..., sorted by state, government, date                                      |
| `state`, `government`, `population`, `gov_id`            | Census of Governments name and population; `governments.id`                           |
| `platform`                                               | `legistar` (2,427) or `civicclerk` (1,323)                                            |
| `route`                                                  | See Scope                                                                             |
| `vendor`, `amount_stated`, `justification_stated`        | Exact text from the record ("" when not stated); amounts are not summed or comparable |
| `subject`                                                | The reader's plain words for what was bought                                          |
| `date`, `body`, `outcome`, `vote`                        | The meeting cited (the latest), its body, ODW's outcome, yes-no counts when recorded  |
| `co_increase`, `co_prior`, `co_share`                    | Change orders only: increase, prior amount, increase / prior                          |
| `meeting_dates`                                          | Every meeting that took the matter up                                                 |
| `evidence`                                               | Official public meeting page (cite this)                                              |
| `source_file`                                            | The platform API answer the quote is in                                               |
| `quote`                                                  | The item title, up to 600 characters                                                  |
| `snapshot_row`, `snapshot_sha256`, `snapshot_fetched_at` | The stored raw answer: `source_snapshots.id`, its sha256, when ODW fetched it         |
| `quote_check`, `field_check`                             | `exact` for all rows; which copied fields were found word for word                    |
| `agenda_item_ids`                                        | `agenda_items.id` of every item in the matter                                         |

## Raw sources (R2)

Every quote's source file is already stored byte for byte in R2 `civic-sources` and registered in
`source_snapshots` by the agenda-items loader (`agenda_items_legistar`, `agenda_items_civicclerk`);
`snapshot_row` gives the id. This pilot read those copies and stored nothing new: no R2 storage, no
cost, no new research-archive topic. The live re-fetches were checks only; their sha256 is in
`recheck.csv`.

## Limits and blind spots

- **Agenda-writing habits drive the counts.** Harris Co TX (316), Bergen Co NJ (124), Contra Costa
  Co CA (98), Westchester Co NY (94) and DeKalb Co GA (89) are 35% of rows because they put the
  route in the title. Many governments approve sole-source and emergency buys under a title that
  never says so; this pilot misses them.
- **Titles and action text only.** Staff reports, which usually hold the justification, were not
  read; for most rows `justification_stated` is only the label ("sole source", "via: State
  Contract", "Section 3(a)(xxi)"). Legistar attachments sit on hosts whose robots.txt disallows
  crawlers.
- **Change orders** count only when the title states both figures: 1,158 change-order matters did
  not and are not assessed.
- **Emergency ratifications below a council's threshold** never reach an agenda. Emergency
  "continuation" findings (California) often name no vendor or amount.
- **Coverage:** only the 561 API-platform governments (of 38,736), skewed to larger places. After
  the backfill the window is Jan-Dec 2026 on both Legistar and CivicClerk. eScribe answers are HTML pages that
  `verify_snapshots.py` did not parse into items, so eScribe matters were not reported.
- **An outcome is the motion's, not the item's.** 27 `passed` rows include a meeting where the motion only referred or deferred the item. `evidence.csv` has no `action` column, so open the record before citing an outcome ([check](../../audits/agenda-outcome-2026-12-23/README.md)).
- **Outcome** is blank for 1,439 rows (agendas, not minutes); 1 row failed (`nb-0566`, Ocala), kept
  as recorded; `nb-3739` (Wausau committee) records a 1-4 vote with no outcome, kept as recorded. Amounts are as stated: caps, estimates, annual figures; not money paid.
- Readers were language models following the rubric, one per batch; the 60-row hand check is the
  only second read.

## Next steps

- Read staff reports (CivicClerk attachments, Legistar matter texts via `webapi.legistar.com`) for
  the sole-source, emergency and waiver rows to record the stated reason.
- Re-run weekly as an alert feed as the backfill fills in 2026; add eScribe item parsing.
- Join cooperative rows to the master contract (Sourcewell, BuyBoard, DIR numbers) to show which
  national contracts local governments use most.

## Reproduce

```
# 1. candidates.sql on D1 (read-only, 4 pages) -> WORK/cands.json
python3 classify.py WORK/cands.json WORK/groups.json
ADMIN_SECRET=proxy-injected node read_stored.mjs WORK/kept_items.json WORK/snaps   # kept items only
python3 verify_snapshots.py WORK/cands.json WORK/groups.json WORK/snaps WORK/ver.json
# 2. meeting links + roll calls for kept items -> WORK/details.json; source_snapshots rows -> WORK/snapmeta.json
# 3. reading sheet (sheet.json) -> readers write WORK/out0..3.json per reader_rubric.md
WORK=dir python3 build.py
node projects/gap-map/scripts/check-fetch.mjs --out WORK/live_cc --urls cc_urls.txt
node projects/gap-map/scripts/check-fetch.mjs --out WORK/live_leg --urls leg_urls.txt --min-delay-ms 5000
python3 recheck.py WORK/cands.json WORK/live_cc WORK/live_leg
python3 summary.py
```
