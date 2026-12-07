# Pilot: police, sheriff and jail settlements in local agendas (2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. Window: meetings dated
2026-01-02 to 2026-12-22 that ODW had loaded on 2026-12-03.
**Canonical file: [`evidence.csv`](evidence.csv)**: 40 decisions in 9 governments (34 from the
first pass, 6 from the re-run after the 2026 backfill, below), each with its official meeting link,
the platform record it came from, and that record's stored copy (R2 + `source_snapshots`). One-page summary for funders and journalists: [`SUMMARY.md`](SUMMARY.md).

Same approach as the [opioid-settlements pilot](../opioid-settlements-pilot/README.md): a query over
agenda items ODW already holds and stored raw, not a new crawl.

## Summary

- **Now, after the re-run over the 2026 backfill (below):** 577,552 live items of 561 governments
  searched, 2,180 hits (1,200 new), **40 decisions (48 agenda items) in 9 governments, 7 states,
  2.93M people; $13.57M stated.** The bullets below are the first pass.
- **Searched** about 209,000 live agenda items of the **558 governments** (49 states, 66.3M
  people) whose 2026 agendas ODW has loaded from Legistar, CivicClerk and eScribe.
- **980 items matched** the candidate query ([`candidates.sql`](candidates.sql)): every item whose
  title says settle or judgment (minus mass-tort, tax, land and labour topics), plus any claim,
  lawsuit or case item whose title names police, a sheriff, a jail or a civil-rights marker.
- **Kept 34 decisions (38 agenda items) in 5 governments, 2.07M people:** Denver (25), Oklahoma
  County (6), Yonkers, Gaston County NC and Ann Arbor (1 each). They cover 21 lawsuits or claims.
- **Amounts:** 31 decisions state one, $12.89M in all: police $4.12M (26 decisions), sheriff
  $0.40M (2), jail $8.38M (6). Largest: Oklahoma County, $6,000,000 (ps-0034).
- **Set aside 942** ([`excluded.csv`](excluded.csv)), by category: 749 settlements and judgments
  whose record has no police, sheriff or jail marker; 67 items that mention police, a sheriff or a
  jail but are not claim settlements; 59 closed-session items that mention one without stating a
  settlement; 31 counsel, defence or expert contracts; 19 vendor settlements; 6 Denver claims
  stated to involve other departments; 2 claims received; 9 others dropped by hand with a reason.
- **Precision:** every quote (34/34, and all 38 items) found word for word in the stored,
  hash-checked platform answer; all 24 source files fetched again live, all 24 byte-identical.

## Re-run after the 2026 backfill (2026-12-03)

Two backfills loaded January to September 2026 agenda history after the first pass: Legistar items
first seen from 2026-12-03T03 (the first pass read while that load was running) and CivicClerk and
eScribe meetings dated before 2026-10-03. The re-run extends the first pass; it does not redo it,
and it does not repeat the attachment and staff-report passes (see Next steps).

1. **Search.** [`candidates.sql`](candidates.sql), unchanged, over the whole live index (577,552
   items, `superseded_at IS NULL`): 2,180 hits.
2. **Old hit set.** The first pass lists all 980 of its candidates by id (`evidence.csv` +
   `excluded.csv`). All 980 are still live hits (none superseded, so no first-pass row changes),
   and they are exactly the hits first seen before 2026-12-03T08:12; every other hit was first seen
   from 08:17. **1,200 new hits** ([`rerun_hits.txt`](rerun_hits.txt): ids, snapshot, platform, vendor
   item, government, date; no titles).
3. **Triage** ([`rerun_triage.py`](rerun_triage.py) -> [`rerun_triage.csv`](rerun_triage.csv), ids and
   decisions only). The 842 stored platform answers behind the new hits were read back through
   `GET /admin/agenda-items/snapshot/:id` (no platform traffic) and `build.py`'s marker rules applied
   to each item's title, action, description and attachment names; all 1,200 titles were then read
   by hand. Every title without a marker was also checked for other police words (officer, deputy,
   patrol, custody and the like): none was a police claim settlement. **10 items kept**, grouped into
   **6 decisions**; 1,190 set aside (998 with no police, sheriff or jail marker; 92 that mention one
   but settle nothing; 22 closed sessions; 13 counsel or indemnification contracts; and 65 with a
   hand reason, such as Kansas City's police legal-settlement fund transfers, Milwaukee County's
   settlement reports, workers' compensation for officers, forfeiture judgments, labour settlements
   with a deputies' association, and two Mount Vernon civil-rights settlements whose record names no
   department).
4. **Rows** ([`rerun_build.py`](rerun_build.py)): ps-0035 to ps-0040 are appended; ps-0001 to
   ps-0034 pass through byte for byte. Kept: Larimer County CO ($625,000, the Sheriff a named party),
   Town of Parker CO (an ordinance indemnifying a judgment under the peace-officer statute, C.R.S.
   13-21-131; **a judgment call**: it is an indemnity, not a settlement, and neither the title nor
   the employee names the police; only the item's description cites the statute), Lake Charles LA (a crash with a police unit, stated in the item's description), Yonkers
   NY twice ($25,000 and $27,000, police vehicles) and Galveston County TX (a settlement naming the
   Sheriff's Office). Three of these (Yonkers 852583 and 852673, Galveston 790560) were already in
   `staff_report_findings.csv` from the staff reports; their titles name the department, so the
   title method now counts them too. Larimer's item has no recorded outcome on the platform.
5. **Verification.** Stored: 10/10 items found word for word in the stored answer (title length
   equal to D1's), sha256 equal to `source_snapshots` (10/10); 6/6 rows `quote_check = exact`. Live
   ([`rerun_recheck.py`](rerun_recheck.py) -> [`rerun_recheck.csv`](rerun_recheck.csv)): every source
   file of the new rows, `random.seed(20261203)` order, `check-fetch.mjs --min-delay-ms 5000`:
   webapi.legistar.com 5/5 byte-identical (5 data GETs + robots.txt once, under the 10 allowed);
   CivicClerk 5/5 quote found, bytes differ only because the answer stamps the current time (5 data
   GETs on 3 hosts + each host's robots.txt, under the 30 allowed); eScribe 0.
6. **Privacy.** Quotes name no private person: plaintiffs, family members, a minor's initials,
   individual defendants and the officers named in claims are `[name removed]`, from a names list
   kept outside the repo (`REDACT_FILE`) and then `captions.py`. Officials acting in office (a town
   attorney who brought an item) stay. `rerun_triage.csv` and `rerun_hits.txt` carry no titles.

| Step                                    | First pass               | After re-run                                   |
| --------------------------------------- | ------------------------ | ---------------------------------------------- |
| Live items searched                     | about 209,000            | 577,552                                        |
| Governments in the index                | 558                      | 561                                            |
| Raw hits (`candidates.sql`)             | 980                      | 2,180 (1,200 new)                              |
| Kept agenda items                       | 38                       | 48                                             |
| Evidence rows (decisions)               | 34                       | 40                                             |
| Lawsuits or claims                      | 21                       | 27                                             |
| Governments with a row                  | 5                        | 9                                              |
| States                                  | 5                        | 7                                              |
| Population of those governments         | 2,071,960                | 2,930,965                                      |
| Amount stated                           | $12.89M                  | $13.57M                                        |
| Stored check (sha256 = D1, quote found) | 578/578 answers, 980/980 | + 10/10 items, 6/6 rows                        |
| Live check                              | 24/24 byte-identical     | + 5/5 Legistar identical, 5/5 CivicClerk found |
| GETs: webapi.legistar.com / CivicClerk  | 25 (+ robots) / 0        | + 5 (+ 1 robots) / + 5 (+ 3 robots)            |

Platform window of the index the re-run searched (live items; "before" = first seen before the
first pass's read):

| Platform   |   Items | Governments | Meeting dates            | Items before |
| ---------- | ------: | ----------: | ------------------------ | -----------: |
| Legistar   | 252,249 |         157 | 2026-01-02 to 2026-12-22 |      142,827 |
| CivicClerk | 316,319 |         394 | 2026-01-01 to 2026-12-22 |       64,818 |
| eScribe    |   8,984 |          10 | 2026-01-05 to 2026-12-11 |        1,689 |

Next (not done here; GET estimates counted from the new hits):

- Legistar staff reports for the new settlement items with no police marker (the round b/c method,
  2 `webapi.legistar.com` GETs per matter): 450 items in 354 matters, ~708 GETs, once the roll-call
  pass frees the host. Milwaukee (city) alone, whose suits against the city "et al." include a
  payment of judgment: 23 matters, ~46 GETs.
- CivicClerk attachments of the new claim and settlement items (the claims pass method): 240 items
  with 1 to 10 files, ~174 meeting re-reads for fresh links + ~414 file GETs.
- Minutes for settlements reported out of the 22 new closed sessions that name police, a sheriff or
  a jail: one minutes file per meeting, ~22 GETs (Legistar minutes only where robots allow).

## Scope

A decision is kept when its **own official record** (title, action, description or attachment
names) says both:

1. the body settles a claim, pays or accepts a judgment, or pays a claim in full satisfaction; and
2. the claim is against a police department, a sheriff's office, a jail, or a named officer or
   deputy.

Jail claims are kept and marked `agency_kind = jail`. All six are Oklahoma County's, against the
Oklahoma County Criminal Justice Authority (OCCJA) or, in one case, the county with "The Oklahoma
County Jail Trust" as co-defendant. The county's own record ties OCCJA to the jail: its items are
requested by the "Jail Administrator" (for example item 485191).

Not kept: closed-session listings, defence or counsel contracts, claims received but not settled,
vendor settlements that happen to involve a sheriff's office, and a $2.8M Dallas settlement whose
named defendant is the police officers' association, not the department.

## Method

1. **Candidates.** One read-only D1 query ([`candidates.sql`](candidates.sql), `d1_database_query`)
   over live `agenda_items` (`superseded_at IS NULL`), joined to `meetings`, `governments`,
   `meeting_sources`, `source_snapshots` and live roll calls (`agenda_item_votes`, skipping
   `misattributed`). 980 items, 578 stored platform answers.
2. **Stored copy check** (`verify_snapshots.py`, from the opioid pilot). Each item's raw platform
   answer was read back from R2 through `GET /admin/agenda-items/snapshot/:id` (578 answers), its
   sha256 compared with `source_snapshots.sha256` (578/578 equal), the item located by its vendor
   id, and the title found word for word in the decoded answer (980/980). The same pass pulled the
   item's action text, description and attachment names.
3. **Markers** (`build.py`). The item's full record is searched for police, sheriff, jail,
   detention, inmate, excessive force, civil rights, 1983, false or wrongful arrest, wrongful death,
   malicious prosecution and similar terms. Denver's resolutions end with "Settles a claim involving
   the &lt;department&gt;", read as stated.
4. **Hand read.** Every item with a marker was read by a person. Kept items are listed in `KEEP`
   in `build.py` with the department as stated and where it is stated; dropped items with a
   marker are in `DROP` with the reason, or fall into a category by rule.
5. **Grouping.** One row per decision. Oklahoma County often takes one case up twice (settlement and
   stipulated judgment, then the terms or the treasurer's purchase of the judgment); those items
   share a row, which cites the latest passed item and lists every meeting date.
6. **Live re-check** (`recheck.py`). `projects/gap-map/scripts/check-fetch.mjs` (robots.txt read
   and obeyed, `--min-delay-ms 5000`) fetched all 24 source files of the 38 kept items: 25 data
   requests to `webapi.legistar.com` (one retry after a dropped connection) plus its robots.txt
   once per run (twice), at the ~25-request cap the maintainer set while a backfill uses that host. Result in [`recheck.csv`](recheck.csv): 24 byte-identical, 0 walls, 0
   robots refusals.
7. **Fields pulled by rule from the official text:** `amount_stated` (the first dollar figure in
   the decision's items), `case_number`, `claim_type_stated` (only an allegation the record states;
   a law firm's name does not count), `decision_stated` (settlement, stipulated judgment, judgment
   with appeal waived, judgment purchased by the county treasurer), `vote` (yes-no from the
   recorded roll call).

## Privacy

- Names of people (plaintiffs, claimants, estates' decedents and representatives, payees,
  individual defendants and officers) are replaced by `[name removed]` in `quote` by
  `captions.py`, which `build.py` applies (changed 2026-12-03). Governments, agencies, companies
  and law firms stay, and so do officials acting in office who requested an item. A role word
  stays ("Detective [name removed]"). `quote_check` was run on the published text before
  redaction. The names remain in the official record each row links to. No column copies a name
  out of the title.
- No other personal details and no email addresses. `excluded.csv` copies no titles at all: many
  candidates name private people or home addresses unrelated to any police claim.

## Files

| File                                                                          | What it is                                                                                |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `evidence.csv`                                                                | The 34 decisions. Columns below.                                                          |
| `excluded.csv`                                                                | The 942 candidates set aside: government, date, category, link, agenda item id.           |
| `staff_report_findings.csv`                                                   | 22 police and sheriff settlements found in Legistar staff reports (2026-12-03 follow-up). |
| `recheck.csv`                                                                 | The 24 live re-fetches: outcome, live and stored sha256, which items they cover.          |
| `rerun_hits.txt`, `rerun_triage.csv`                                          | The re-run's 1,200 new candidates and the decision on each (ids only, no titles).         |
| `rerun_recheck.csv`                                                           | The re-run's 10 live re-fetches.                                                          |
| `rerun_triage.py`, `rerun_build.py`, `rerun_recheck.py`, `rerun_kept_d1.json` | The re-run pipeline and the D1 facts of its kept items.                                   |
| `SUMMARY.md`                                                                  | One page; every number computed by `summary.py` from the CSVs.                            |
| `candidates.sql`                                                              | The candidate query.                                                                      |
| `verify_snapshots.py`, `build.py`, `recheck.py`, `summary.py`                 | The pipeline.                                                                             |

### `evidence.csv` columns

| Column                                                   | Meaning                                                                                      |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `row_id`                                                 | `ps-0001` ..., stable within this release, sorted by state, government, date                 |
| `state`, `government`, `population`, `gov_id`            | Census of Governments name and population; `governments.id`                                  |
| `platform`                                               | `legistar` for all 34                                                                        |
| `date`, `body`                                           | The meeting cited (the latest one that passed it) and its body                               |
| `outcome`, `action`                                      | ODW's normalized outcome and the platform's action words                                     |
| `vote`                                                   | `yes-no` from the per-member roll call, when the platform recorded one; names are not copied |
| `amount_stated`                                          | Dollar figure as stated (blank: none stated)                                                 |
| `agency_kind`                                            | `police`, `sheriff` or `jail`                                                                |
| `decision_stated`                                        | What the body did, in the record's words (see Method 7)                                      |
| `department_stated`, `department_source`                 | The department as the record names it, and where (the title, or a same-case item)            |
| `claim_type_stated`                                      | The allegation if the record states one, else `not stated`                                   |
| `case_number`                                            | Court case number from the title, when given                                                 |
| `meeting_dates`                                          | Every meeting that took the decision up                                                      |
| `evidence`                                               | Official public meeting page (cite this)                                                     |
| `source_file`                                            | The Legistar API `eventitems` answer the quote is in                                         |
| `quote`                                                  | The item title from `source_file`, up to 600 characters, people's names removed (Privacy)    |
| `snapshot_row`, `snapshot_sha256`, `snapshot_fetched_at` | The stored raw answer: `source_snapshots.id`, its sha256, when ODW fetched it                |
| `quote_check`                                            | `exact`: found word for word in the stored answer (all 34)                                   |
| `agenda_item_ids`                                        | `agenda_items.id` of every item in the decision                                              |

## Raw sources (R2)

Every quote's source file is already stored byte for byte in R2 `civic-sources` and registered in
`source_snapshots` by the agenda-items loader (source `agenda_items_legistar`); `snapshot_row`
gives the id. This pilot read those copies and stored nothing new, so it added no R2 storage and
no cost, and needed no new research-archive topic. The live re-fetches were checks only; their
sha256 is in `recheck.csv`.

## Limits and blind spots

- **Most settlements do not say who the claim was against.** 749 settlements and judgments name
  only parties or a case. Denver is the exception because its resolutions name the department;
  that is why Denver dominates the file. Counts across governments compare agenda-writing habits
  as much as police claims.
- **Closed sessions.** Many bodies discuss police lawsuits in closed session and report the
  settlement elsewhere (minutes, a later consent item, or not at all). 59 closed-session items
  mention police, a sheriff or a jail; Oklahoma County's "settlement funding" sessions for two
  jail cases (Hawley, Slavens) state no terms and are not counted.
- **Titles, not documents.** Staff reports and attachments were not read (see the follow-up
  below for a first pass). Legistar attachments
  sit on `legistar1.com`/`legistar2.granicus.com`, which robots.txt disallows.
- **Claims filed are not settlements.** Items such as Madison's "Civil Rights Violation - $X"
  claims and West Allis's claim notices are amounts claimed, not paid; they are not counted.
- **Coverage is uneven in time.** Most of the 558 governments have items only from October 2026
  (backfill still running). Only API platforms (Legistar, CivicClerk, eScribe): 558 of the 38,736
  general-purpose governments, skewed to larger places.
- **Amounts** are what each item states. Not money paid, not audited, and insurance may cover part
  (Oklahoma County's Davis judgment is "for payment of amounts owed after payment of insurance").
- One reader; no second reader.

## Next steps

- Re-run after the Legistar backfill finishes: same query, full year for all 558 governments.
- Read minutes (eScribe and CivicClerk serve them; Legistar minutes only where robots allow) for
  settlements reported out of closed session.
- Add Madison-style claim notices as a separate "claims filed" table: they show what was claimed,
  by department, before any settlement.
- Cross-check Denver against its published liability-claims reports, if any.

## Reproduce

```
# 1. candidates: candidates.sql on D1 (read-only), result saved as cands.json
# 2. stored answers: GET /admin/agenda-items/snapshot/<id> for each snapshot_id -> SNAP_DIR/<id>.json
python3 verify_snapshots.py cands.json SNAP_DIR ver.json
python3 build.py cands.json ver.json          # evidence.csv, excluded.csv
node projects/gap-map/scripts/check-fetch.mjs --out FETCH_DIR --urls URLS --min-delay-ms 5000
python3 recheck.py FETCH_DIR cands.json       # recheck.csv
python3 summary.py                            # SUMMARY.md
```

## Follow-up: claims and settlements pass through attachments (2026-12-03)

Why: the pilot found only 34 decisions because settlements are usually titled "claims",
"settlement agreement" or "closed session: litigation" without the word police. This pass reads
past the title: CivicClerk attachments, eScribe item text and a Legistar staff-report sample.
**Data: [`claims_pass.csv`](claims_pass.csv)** (findings), [`claims_funnel.csv`](claims_funnel.csv)
(counts), [`legistar_sample.csv`](legistar_sample.csv) (staff reports read).

**Result (CivicClerk and eScribe): no new police, sheriff or jail settlement. The Legistar staff-report rounds found 22 (see "Police and sheriff settlements found in staff reports").** 8 records name a police department, a
sheriff's office or a jail, and none of them settles anything:

- 2 claims **rejected** by the City of Imperial CA on its insurer's advice: one "involving the
  Imperial Police Department" (a traffic stop), one naming "The Imperial County Sheriff's Office"
  among the agencies (a collision with a sheriff's truck).
- 1 claim **received** by Winnebago County WI over medical care in the county jail.
- 1 Wausau WI closed session "deliberating on claims", whose attachment lists two claims for a
  "Police break in" (outcome not on the record).
- 4 **closed-session listings** that name a police department as defendant (Mammoth Lakes CA twice,
  one case; Bakersfield CA, two cases). No terms on the record: `settled = unclear`.

Every quote is checked word for word (`quote_check = exact`, 8/8) against the attachment's text or
the stored platform answer (HTML tags removed).

### CivicClerk and eScribe (funnel in `claims_funnel.csv`)

1. **Candidates:** the 849 stored CivicClerk and eScribe answers (R2, read back through
   `GET /admin/agenda-items/snapshot/:id`) that hold an item whose title says claim, settle,
   judgment, litigation or lawsuit: 1,212 items (`claims_extract.py`, which walks nested items too,
   so it finds a few the loader keeps no row for, such as the Winnebago claim).
2. **Narrowing** (`claims_narrow.py`): 294 bill-paying "claims" (claims dockets, vouchers, rosters)
   and off-topic titles (quit-claim deeds, opioid/PFAS/tobacco money, utility rate settlements,
   right-of-way, tax appeals, proclamations) set aside; 542 liability-type items remain, 296 of them
   closed-session listings.
3. **Attachments:** the 142 items with 1 to 10 attachments. The 111 CivicClerk meeting records were
   re-read for fresh file links (`claims_attlinks.py`; signed links expire in a day) and the 198
   files fetched with `check-fetch.mjs` (robots obeyed, ≥ 2 s per host): 198 fetched, 0 walls. Text
   by `pdftotext`; 55 scans by `tesseract` (first 12 pages; 3 gave no text). eScribe's 24
   attachment files answered **403 (a wall)** and were not read; their item text in the stored
   answer was.
4. **Markers and hand read:** each file's text searched for police, sheriff, deputy, jail,
   detention, inmate, civil rights, 1983, false arrest, wrongful death, law enforcement, officer and
   similar; 51 items had a hit and all 51 were read. Most hits are claim-form boilerplate ("Police in
   attendance?"), employment releases that list 42 U.S.C. § 1983 among waived claims (none of the four such
   settlements names a police or sheriff employee; two name tourism and public works staff), or incident notes ("the
   sheriff responded"). The 8 findings above are the rest.

Items with no attachments (the 296 closed-session listings and most "claims" items) were read
through their stored item text only; they stay unclear unless the text names the department.

### Legistar staff-report sample

Legistar holds the most settlement items (787 matters in 86 governments), but reading a staff
report costs 2 `webapi.legistar.com` requests per matter. Legistar attachment files stay unread
(robots.txt on `legistar1.com` / `legistar*.granicus.com`). Data:
[`legistar_sample.csv`](legistar_sample.csv), 165 staff reports, column `round`.

**Round a** (24 requests, the ~25 cap while the backfill shares the host): one matter from each of
the 12 governments with the most settlement items (Denver left out: its titles already name the
department). Of 12: 6 state a non-police cause, 5 state nothing about the department, 1 is the
Oklahoma County jail case the pilot already set aside.

**Round b** (option B, approved by the maintainer 2026-12-03): 306 requests, ≥ 5 s apart, the run set
to stop at the first answer other than 200; **306/306 answered, 0 refused, no 429 or 5xx**. Pool:
[`legistar_pool.sql`](legistar_pool.sql) on live D1 (1,190 settlement or claim matters, 98
governments, Denver out); [`legistar_select.py`](legistar_select.py) took the 86 governments with
the most matters, two matters each (one for the 12 read in round a): 153 matters. Each report was
read by hand and sorted by `kind`:

| kind | what                                                                 | matters | names police / sheriff / jail   |
| ---- | -------------------------------------------------------------------- | ------: | ------------------------------- |
| L    | liability settlement (a claim or suit against the government)        |      28 | 4 (2 police, 2 sheriff)         |
| C    | claim received, denied, or late-claim application                    |       9 | 0                               |
| W    | workers' compensation                                                |      14 | 0                               |
| X    | closed-session listing                                               |      13 | 1 (Oklahoma County jail)        |
| R    | report on, or funding for, settlements                               |       9 | 3                               |
| O    | other settlement (vendor, tax, land, rate, opioid, labour, money in) |      40 | 2 (sheriff; not conduct claims) |
| N    | not a settlement or claim (title matched "Settlement", "Settlers")   |      31 | 2 (police purchases)            |
| E    | staff report empty                                                   |       9 | 0                               |

**Hit rate on the 28 liability settlements:** the staff report names the department or agency in
**5 (18%)**; it states a cause in 13 (46%: 4 police or sheriff, 9 not police, such as a sewer
lateral, a sanitation truck, a park, a tree crew); it says nothing usable in **15 (54%)**. Claims
(9) never name the department. Across both rounds, 37 liability settlements: 4 police or sheriff,
14 not police, 19 unclear.

**Police and sheriff settlements found only through the staff report.** Three items the pilot set
aside as "no police, sheriff or jail marker" (`excluded.csv`) are police or sheriff matters:

- Ann Arbor (543704): $400,000 for a crash with a police vehicle, paid from the "General Fund
  Police Department budget".
- Bergen County NJ (480095): $1,300,000 civil-rights settlement with "the Bergen County Sheriff’s
  Office and its employees".
- Contra Costa County (63444): a monthly settlement report; one case "resolved issues related to
  concealed carry firearm licensing policies in the Sheriff’s Office", with no payment.

Two more are new since the pilot's query and name the department in the title as well: Yonkers
(852673, a pedestrian struck by a police vehicle, $27,000) and Galveston County TX (790560, a
settlement naming the Sheriff's Office). Kansas City's two items (156442, 882911) move $5.9M to a
police legal-settlement fund. The five settlements are in `staff_report_findings.csv` (below).

**Governments whose staff reports name the department:** Yonkers, Ann Arbor, Galveston County
TX, Kansas City, Contra Costa County, Dallas, St. Paul and Oklahoma County (Bergen County has no
other matter). Most other governments' reports are a caption, an amount and the County Attorney's
name.

**Round c** (option C, approved by the maintainer 2026-12-03, 7 of those 8; Oklahoma County left out,
its items being mostly closed-session jail listings the pilot already covers): every unread
matter of the 7 in `legistar_pool.sql`'s result (`legistar_select.py --round c`), 132 matters.
265 requests at ≥ 5 s; one dropped connection (no answer, not a 429 or 5xx) was retried once
after 3 minutes; 0 refused.

| government       | matters | liability settlements | report names the department | police |
| ---------------- | ------: | --------------------: | --------------------------: | -----: |
| Dallas           |      34 |                    31 |                          30 |     12 |
| St. Paul         |      17 |                    15 |                          12 |      2 |
| Yonkers          |      16 |                    12 |                           8 |      1 |
| Ann Arbor        |       6 |                     4 |                           3 |      3 |
| Kansas City      |       6 |                     4 |                           0 |      0 |
| Galveston County |      24 |                    14 |                           0 |      0 |
| Contra Costa     |      29 |                     0 |                           0 |      0 |

Dallas names the department in every vehicle case ("involving a Dallas Police Department officer
operating a city-owned vehicle"); St. Paul names the department's tort fund that pays. Galveston
County's reports repeat the title; Kansas City names only the fund ("Public Official Liability
Fund"); Contra Costa's monthly reports give the case type ("excessive force", "civil rights")
but not the department, and its other items are workers' compensation.

### Police and sheriff settlements found in staff reports

**Data: [`staff_report_findings.csv`](staff_report_findings.csv)** (`staff_report_findings.py`).
22 settlements in 7 governments (Dallas 11, Ann Arbor 4, Yonkers 2, St. Paul 2, Bergen County,
Contra Costa County and Galveston County 1 each): 19 police, 3 sheriff; stated amounts
$2,830,916.48 (largest: Bergen County, $1,300,000, a Sheriff's Office civil-rights case). **18 of
the 22 are items the pilot set aside** as "settlement or judgment; no police, sheriff or jail
marker in the item's record" (`excluded.csv`); the other 4 were loaded after the pilot's query.
Most are vehicle crashes involving police cars; others are a traffic-stop suit, attorney fees in a
tire-chalking case paid from the police budget, the Bergen civil-rights case and a sheriff's
licensing-policy case settled with no payment.

The quote comes from the staff report (stored in R2, `snapshot_row`), not the agenda answer, so
these rows are kept apart from `evidence.csv`. Dallas items carry no recorded outcome on the
platform and Yonkers items are Rules Committee referrals: `outcome` and `action` are as the
platform records them. Not kept: a Dallas suit over donations delivered to police headquarters
(not a conduct claim), and civil-rights or excessive-force settlements whose report does not name
the department (Yonkers 155095, Contra Costa's reports, Newark 157949).

### Raw sources

The 4 attachment files behind the findings and the 297 Legistar staff-report texts (12 in round a,
153 in round b, 132 in round c) are stored in R2 under source `police_settlements_research`
(`scripts/research-snapshots.mjs --topic police_settlements`, files from these passes, no new
requests): 301/301 sha256 match, `source_snapshots`
ids in [`archive.csv`](archive.csv), list in [`snapshots.csv`](snapshots.csv) (CivicClerk files by
blob path; the signed query string is dropped). The other 194 attachments read only to rule items
out are not stored (proof of a negative; their blob paths can be re-derived from the stored meeting
answers).

### Limits

- Settlements reported out of closed session live in minutes, which this pass did not read.
- eScribe attachments are walled (403). Legistar attachments are robots-disallowed.
- CivicClerk items mostly cover Oct–Dec 2026; items with more than 10 attachments (packets for
  whole meetings) were not opened.
- One reader. Claimants' names appear only where the agenda title prints them; quotes from
  attachments leave names out.

### Next

- Fold `staff_report_findings.csv` into the published evidence (trust page) once the receipt
  pipeline can cite a staff report as well as an agenda answer.
- Dallas and St. Paul: read every settlement matter for the full year (their reports always name
  the department), and check Dallas outcomes in the minutes.
- Minutes (CivicClerk and eScribe publish them) for settlements reported out of closed session.
- A "claims filed and rejected" table by department: Imperial, Winnebago and Wausau show that claim
  notices name the department far more often than settlements do.

### Reproduce (this pass)

```
# stored answers: GET /admin/agenda-items/snapshot/<id> for each answer -> SNAP/<id>.json
python3 -I claims_extract.py SNAP cands_cc.json
python3 -I claims_narrow.py cands_cc.json liab.json        # sel.json = liab items with 1-10 attachments
node projects/gap-map/scripts/check-fetch.mjs --out m1 --urls meeting_urls.txt
python3 -I claims_attlinks.py sel.json m1 att_urls.txt att_map.json
node projects/gap-map/scripts/check-fetch.mjs --out a1 --urls att_urls.txt   # then pdftotext / tesseract
WORK=. python3 claims_pass.py
node projects/gap-map/scripts/check-fetch.mjs --out lgv --urls versions.txt --min-delay-ms 5000
node projects/gap-map/scripts/check-fetch.mjs --out lgt --urls texts.txt --min-delay-ms 5000
# round b: legistar_pool.sql on D1 (read-only) -> WORK/pool.json
WORK=. python3 -I legistar_select.py              # sel.json, versions.txt
node projects/gap-map/scripts/check-fetch.mjs --out lgv_b --urls versions.txt --min-delay-ms 5000
#   texts.txt: /matters/<id>/texts/<Key of the highest Value> for each versions answer
node projects/gap-map/scripts/check-fetch.mjs --out lgt_b --urls texts.txt --min-delay-ms 5000
# round c: the same with --round c -> sel_c.json, versions_c.txt, lgv_c, lgt_c
WORK=. python3 -I legistar_select.py --round c
WORK=. python3 -I legistar_sample.py              # keeps round a's rows when lgt/ is absent
python3 -I staff_report_findings.py               # staff_report_findings.csv
```

## Follow-up: staff reports and attachments for the 2026 settlement matters (2026-12-06)

Why: the re-run set aside 484 CivicClerk and 500 Legistar settlement items because the agenda
title names no department. This pass reads the staff reports and attachments behind them, as the
first pass did for the 2025 matters ([Legistar sample](#legistar-staff-report-sample)). It ran once the
roll-call pass freed `webapi.legistar.com`. Read-only: no D1 writes, no admin calls, no LLM calls,
nobody contacted.

**Result: 11 more police and sheriff settlements** in 7 governments, `sample_round = d`, rows
sr-0023 to sr-0033 of [`staff_report_findings.csv`](staff_report_findings.csv) (sr-0001 to sr-0022 are
unchanged). Amounts stated: $5,182,048.80 in 9 rows with an amount (Washtenaw County MI $4,300,000;
Macon-Bibb County GA $135,000; Douglas County CO $315,198.80 (the county's remaining retention);
Milwaukee $125,000 and $150,000 (one lawsuit, two resolutions); Newark $80,000; Mount Vernon
$75,000, $1,000 and $850). Maui County and Douglas County's second item state none. Nine are vehicle
collisions or property claims; the two Douglas County rows concern an arrest and the
sheriff's deputies' civil-rights litigation.

| Step                                            | Legistar             | CivicClerk                   |
| ----------------------------------------------- | -------------------- | ---------------------------- |
| Set-aside items (no police marker in title)     | 500                  | 484                          |
| Matters / items read                            | 377 matters, 281 new | 262 items with 1 to 10 files |
| Files read                                      | 281 staff reports    | 445 attachments              |
| Text found                                      | 271 (10 empty)       | 387 (58 scans, not read)     |
| Police or sheriff settlements, department named | 9 rows (5 govs)      | 2 rows                       |

Method, per item: Legistar `GET /matters/<id>/versions`, then `/texts/<latest>` (as round b; 96 of
the 377 matters were already read in rounds a to c and are skipped). CivicClerk: the item's meeting
event (`/v1/Events/<id>`, for its `agendaId`), the meeting record (`/v1/Meetings/<agendaId>`) for fresh
file links, then each file; text by `pdftotext`. Every text was searched for police, sheriff, deputy,
jail, detention, inmate, civil rights, 1983, arrest, custody, officer and similar; every hit was read.
Most CivicClerk hits are payment registers, bond statements, deputy clerks, "special deputy county
attorney" and opioid exhibits. A row is kept only when the report names the department whose
vehicle, deputy or officer the claim concerns, as in rounds a to c. Quotes are checked word for word
against the fetched text and carry no private person's name (the quotes stop before any name). The claim documents name claimants; the raw answers are not committed,
only their sha256.

Requests (etiquette: `check-fetch.mjs`, robots obeyed before every request, at least 2 s per host,
stop at the first 429): about 281 + 281 `webapi.legistar.com` GETs and 196 + 196 + 445 CivicClerk
GETs, plus each host's robots.txt per batch of 40. No 429, no wall. One Legistar request gave no
answer (timeout, retried after 30 s, fine). The CivicClerk meeting ids are not the event ids: the
first try with event ids was discarded.

**Read, not counted (department not named).** Five civil-rights settlements whose staff report names
individual defendants but not the department: Newark ($100,000), and four Milwaukee
resolutions ($950,000, $95,000, $170,000, $575,000). They stay `unclear`, as Yonkers 155095 did. Douglas
County's first row (sr-0023) names the sheriff's office by its initials in the report; its amount is
not in the report.

**Not done / limits**

- 58 CivicClerk files are scans (no text layer) and `tesseract` is not installed in this session. They
  belong to items whose other files were read; list: `WORK/cctext.json` entries under 50 characters.
- `snapshot_row` is filled for sr-0023 to sr-0033 (2026-12-06): the 11 staff reports are stored raw in
  R2 under source `police_settlements_research` and listed in `archive.csv`; sha256 equal to the
  recorded one (11/11).
- 10 Legistar staff reports have no text (the matter has only attachments, which sit on
  `legistar1.com` and stay unread: robots.txt).
- Minutes for the 22 new closed sessions (the third item in the re-run's next steps) are not read.

Reproduce: `WORK=dir python3 -I staff_report_findings_2026.py` (needs the fetched texts under WORK).
