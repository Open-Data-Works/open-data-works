# Agenda items audit, 2026-12-05 (per platform: Legistar, CivicClerk, eScribe)

Read-only; no data changed. A seeded random sample of 100 publishable agenda items per platform
and 50 recorded votes, each read against the official source. Five fields were checked per item:
title, item number, section, outcome and attachments. Votes were checked member by member. Per-row
verdicts: [`agenda-items-2026-12/checks.csv`](agenda-items-2026-12/checks.csv). Draw:
[`agenda-items-2026-12/sample.sql`](agenda-items-2026-12/sample.sql). Sample name
`agenda-items-2026-12-seed20261205`.

## Results

95% Wilson intervals. A row is right only when every checked field is right and it is a real
agenda item. Wrong and stale both count against accuracy. The release checklist's bar is 95%.

| Dataset      | Platform   | Judged / n | Correct | Accuracy | 95% CI    | Against the 95% bar        |
| ------------ | ---------- | ---------: | ------: | -------: | --------- | -------------------------- |
| Agenda items | eScribe    |  100 / 100 |     100 |     100% | 96.3–100  | passes (lower bound ≥ 95%) |
| Agenda items | CivicClerk |  100 / 100 |      96 |    96.0% | 90.2–98.4 | point passes               |
| Agenda items | Legistar   |  100 / 100 |      94 |    94.0% | 87.5–97.2 | point below                |
| Votes        | Legistar   |    25 / 25 |      25 |     100% | 86.7–100  | point passes               |
| Votes        | CivicClerk |    18 / 25 |      17 |    94.4% | 74.2–99.0 | point below                |

Pooled, unweighted: items 290/300 (96.7%, 94.0–98.2), votes 42/43 (97.7%, 87.9–99.6). The strata
are equal-sized, not in proportion to each platform's size, so quote the per-platform rows.

### By field

| Field                  | Legistar | CivicClerk     | eScribe       |
| ---------------------- | -------- | -------------- | ------------- |
| Title                  | 100/100  | 99/100         | 100/100       |
| Item number            | 98/100   | 100/100        | 100/100       |
| Section                | 99/100   | 100/100        | 100/100       |
| Outcome                | 99/100   | 10/10 recorded | none recorded |
| Attachments (file ids) | 100/100  | 100/100        | 100/100       |
| Real agenda item (row) | 98/100   | 97/100         | 100/100       |
| Vote: member and value | 25/25    | 17/18 judged   | none recorded |
| Vote: whose roll call  | 25/25    | n/a            | n/a           |

All field intervals are in `checks.csv` terms. For example, 99/100 is 94.6–99.8 and 100/100 is
96.3–100. eScribe's agenda view records no outcomes or votes. Of the CivicClerk items, 10 had an
outcome stored.

## Every error (11 of 343 judged rows)

| Row id | Platform   | Field   | Cause                                                                                                                                                                           |
| -----: | ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  76764 | Legistar   | outcome | **Stale.** Legistar recorded Pass on 2026-12-03 15:00 UTC, after our read of the 2026-12-02 meeting. Stored outcome is none. The loader's `--pending` re-read picks it up       |
| 155841 | Legistar   | number  | Printed number `VIII.h.` not kept; stored none                                                                                                                                  |
| 618529 | Legistar   | number  | Printed number `E.-1.` not kept; stored none                                                                                                                                    |
| 146914 | Legistar   | row     | A minutes-only row (no agenda sequence, no result, action "amended") that repeats the agenda's item 4. The parser's own rule drops such rows; this one is still live            |
| 647627 | Legistar   | row     | The same pattern: a minutes-only row ("Cosponsor added", no result) for a matter the agenda already lists                                                                       |
| 504938 | Legistar   | section | Row `B.` sits under `6. Executive Session`; stored section none. The parser does not make a decided row (6. has Pass) a section                                                 |
| 221384 | CivicClerk | row     | Department heading `11.C PUBLIC WORKS` over one item, stored as an item. Its siblings 11.A and 11.B in the same meeting are stored the same way                                 |
| 821973 | CivicClerk | row     | Employer heading `C.1` over five lettered job items (a.–e.), stored as an item                                                                                                  |
| 597451 | CivicClerk | row     | `5.a Exhibit` is a file label under Citizen's Comments, not an agenda item                                                                                                      |
| 684224 | CivicClerk | title   | **Site.** The portal's item name is the whole description block, with unfilled merge fields (`[AGENDA_ITEM_CREATED_BY]`). The posted PDF prints the filled values               |
| 375988 | CivicClerk | vote    | **Site.** Minutes say "carried by voice vote, with no negative votes" and list 9 members present, not this member. The portal's yes list names 4 people the minutes do not list |

Error patterns, in order of size:

1. **Group headings and file labels stored as items** (CivicClerk, 3). The same kinds of row the
   2026-12-03 check found as empty template headings, now with something under them: a heading
   over sub-items, and a file label.
2. **Legistar minutes-only rows kept** (2). In a sequenced agenda, rows with no
   `EventItemAgendaSequence` and no result should be dropped. Both rows were still live.
3. **Legistar item numbers not recognized** (2): `VIII.h.` and `E.-1.`.
4. **Stale outcome** (1): the result arrived the day after we read the meeting.
5. **Section missing under a decided parent** (1).
6. **Site errors** (2): a portal title holding the description template, and a portal vote list
   that disagrees with the posted minutes.

## Counted right, with notes

- Composed numbers count as right: eScribe `4.b.3` is printed as `3.` under `b.` under `4.`, and
  Legistar `6.A` is printed as `A.` under `6.`. The same rule was used in the 2026-12-03 check.
- Legistar prints `*` in the number column for one row; we store none. Counted right.
- One Cincinnati title drops two `<https://…>` links that Legistar's title carries; the text is
  otherwise the same.
- A CivicClerk section that is the agenda's presenter line ("9:45 AM <name>, Assistant County
  Engineer"), stored without the time. It is the heading the item sits under, as printed.
- A placeholder slot printed as an item (`D.1 City Manager` under Additions/Deletions), and a
  title joining two bullets printed under one item number.
- Legistar action `approve` with no result flag is stored as no outcome, as the rule says.
  A Milwaukee minutes row recording `SUBSTITUTED`/Fail is kept by design, because it records a
  result.
- CivicClerk `Tabled` is stored as `other` (passFail −1); the minutes say `MOTION: Tabled`.
- Eight Legistar votes are a shared consent vote taken on another item of the same meeting. All
  eight are stored as `inherited`, and Legistar's live `VoteEventItemId` agrees.

## What could not be judged (7 of 350 rows)

All are CivicClerk votes. All 7 match the portal's live record, but the minutes cannot confirm
them:

- No minutes posted (5). Two of these are consent-agenda votes recorded on the section.
- Minutes are a scan with no text layer (1).
- Minutes record a voice vote with no names. The member was present, but the vote is not stated
  as unanimous (1).

If all 7 were wrong, CivicClerk votes would be 17/25 (68%).

## Method

- **Draw.** One seeded order (seed 20261205; a hash of the row id; `sample.sql`):

  ```
  k = ((id*48271 + 20261205) mod 2147483647) * ((id*16807 + 20261206) mod 2147483647) mod 2147483647
  ```

  Items: the first 400 live items per platform in (k, id) order are candidates. The publishing
  gate (`agendaItemPublishableSql` in `core/src/agenda-crosscheck.ts`, written out in
  `sample.sql`) is applied to them, and the first 100 that pass are kept. Legistar and eScribe
  items pass when live. A CivicClerk item also needs its meeting's latest cross-check to be
  `match` for the tree and agenda as they are now. Votes: live votes (`LIVE_VOTE_SQL`) on
  publishable items, 25 per platform, drawn the same way; eScribe records none. Of 400 CivicClerk
  vote candidates, 190 were on publishable items. The sample covers 300 items in 292 meetings and
  150 governments (Legistar 61, CivicClerk 79, eScribe 10), plus 50 votes.

- **Frames on 2026-12-05.** Live items: Legistar 252,249, CivicClerk 315,461, eScribe 8,984. The
  status page reports 451,835 items passing the publishing gate in all (updated 2026-12-03).
- **Stored values** were read from each row's public receipt (`/receipts/agenda-item/<id>`,
  `/receipts/vote/<id>`). Vendor ids and attachment ids came from `civic-directory` (D1). Three
  receipts show a tracker's quote instead of the title; for those, the title and section came
  from D1.
- **Fetch.** Every source was fetched once on 2026-12-05, 10:21–10:33 UTC, with
  `projects/gap-map/scripts/check-fetch.mjs`. That means our user agent, robots.txt read before
  every request, at least 2 s per host, and walls recorded and never worked around. All 469
  requests were answered (no wall, robots block or error). Each answer's sha256 is in
  `checks.csv`. The files were not stored in R2.
- **What counts as the official source.**
  - eScribe items: the public agenda page (`Meeting.aspx`): counter, title, heading level, and
    `filestream.ashx?DocumentId=` links.
  - CivicClerk items: the agenda PDF the meeting links to now, for title, number and section.
    Attachments come from the portal's live meeting record (`/v1/Meetings/<id>`), because the
    PDF does not list files. Outcomes come from the posted minutes PDF, or the portal's live
    record when no minutes are posted (3 of 10).
  - CivicClerk votes: the posted minutes PDF.
  - Legistar items and votes: Legistar's web API (`webapi.legistar.com`):
    `/events/<id>/eventitems?Attachments=1` and `/eventitems/<id>/votes`. Legistar's agenda and
    minutes PDFs are closed to crawlers by robots.txt. Its public meeting pages hide closed
    meetings ("not viewable by the public") and page long agendas. So Legistar rows were checked
    against Legistar's own live data: this shows we stored what Legistar says now, not that
    Legistar matches the clerk's printed record.
- **Verdicts.**
  - Title: same text after decoding entities and folding whitespace and quote marks.
  - Number: as printed, or composed from the printed outline.
  - Section: the heading the item sits under.
  - Outcome: Legistar's flag and action under the loader's rule; CivicClerk's minutes.
  - Attachments: the same set of file ids.
  - Row: the row is a real agenda item, not a heading, file label or duplicate.
  - Vote: the record shows that member casting the stored vote on that item. A unanimous or
    n–0 vote counts when the member is shown present.
- **Reading.** Scripts compared each field. Every row a script flagged was read in full by the
  checker (an agent session): 14 CivicClerk items, 59 Legistar items (mostly items with no
  recorded result), 1 eScribe item, and all 25 CivicClerk votes.
- **Requests.**
  - Legistar (`webapi.legistar.com`): 125, plus one robots.txt read, at least 5 s apart while
    the roll-call pass ran. That is 25 over the brief's "about 100": 100 item reads (one per
    meeting) plus 25 roll calls. No 429 or 5xx.
  - CivicClerk: 252 requests to 90 hosts.
  - eScribe: 92 requests to 10 hosts.

## Limits

- With n = 100 per platform, only eScribe shows ≥ 95% at the 95% level. About 400 items per
  platform are needed to separate 95% from 97%.
- Legistar rows are a consistency check against Legistar's live data (see Method).
- CivicClerk attachments were checked against the portal, not the PDF.
- CivicClerk votes: 7 of 25 could not be judged against minutes. The 18 judged are mostly
  recorded roll calls, which may be easier than voice votes.
- Rows cluster by government and meeting. eScribe's 100 items come from 10 governments. The
  intervals assume independence and are somewhat optimistic. Counts are unweighted by population.
- One checker read every flagged row; there was no second reader.
- Private names: `checks.csv` holds ids, URLs, verdicts and short notes, with no item titles or
  member names.

## Compared with the 2026-12-03 check

The 2026-12-03 check ([`2026-12-vendor-handcheck.md`](2026-12-vendor-handcheck.md)) drew from
live items, not publishable ones. It checked fewer fields (title, number, Legistar outcome). It
scored CivicClerk items 89/95, Legistar 50/50 and eScribe 50/50. This audit adds sections,
attachments and the "is it a real item" test. That test found the Legistar minutes-only rows and
the CivicClerk headings. The CivicClerk publishing gate (cross-check `match`) is in place, and
CivicClerk items rose to 96/100.

## Proposed fixes (not done here)

1. Legistar: drop or supersede the minutes-only rows with no result in sequenced agendas that are
   still live. Measure how many there are first: re-shape dry run.
2. Legistar: accept `VIII.h.` and `E.-1.` as item numbers in `isItemNumber`, with fixtures.
3. CivicClerk: treat a non-section row whose only role is to group sub-items, and file labels
   ("Exhibit"), as headings. Re-shape from stored answers.
4. Re-run this draw with about 400 per platform once the fixes land.

## Fixes and a fresh Legistar check (2026-12-05, branch `chief/odw-agenda-audit-fixes`)

The parser errors above were fixed test-first, with fixtures cut from the stored answers (no
vendor traffic). The two site errors and the stale outcome are not parser bugs.

| Audit case                                                   | Root cause                                                    | Fix                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Legistar minutes-only rows kept (146914, 647627)             | The drop rule counted any action name ("amended") as a result | Drop unless the row records a result: pass flag 1/0, or an action `outcomeFromAction` reads as a decision                  |
| Legistar numbers `VIII.h.`, `E.-1.` dropped (155841, 618529) | `isItemNumber` rejected `.-` and numbers with no digit        | Accept `.-` joiners, and a capital mark (letters or roman) followed by one lower-case letter or roman numeral              |
| Legistar section missing under a decided row (504938)        | A decided row never heads the rows after it                   | It heads a run in another numbering kind (`A.` after `6.`) only when its own numbering resumes after the run (`7.`)        |
| CivicClerk group headings stored as items (221384, 821973)   | Rows with a file number were never taken for sections         | A row heading only numbered or filed rows, with no motion, result, file or description of its own, and a heading-like name |
| CivicClerk file label stored as an item (597451)             | No file-label rule                                            | "Exhibit(s)", "Attachment(s)", "Staff Report", "Staff memo", "Backup", "Supporting document(s)" with nothing under them    |
| Stale Legistar outcome (76764)                               | Result recorded after our read                                | None in code; the loader's `--pending` re-read picks it up. Still stale in D1 at 10:50 UTC                                 |

**Replay of stored answers** (old parser vs new, no vendor traffic): 200 random Legistar and 200
random CivicClerk answers, plus the audit's 8.

- Legistar: 47 minutes-only rows dropped in 6 meetings (28 of them in one meeting: "introduced
  and referred"). 18 numbers filled and 8 sections filled, in 2 meetings each.
- Also on Legistar: 12 ALL CAPS procedural rows ("CALL TO ORDER", "ADJOURN") are now dropped as
  empty headings, in the 2 meetings whose numbers became nested. This is the existing rule for
  sectioned agendas.
- CivicClerk: 41 group rows became headings in 10 meetings. 3 file labels were dropped. Six rows
  that were dropped before (Grove City's appointments) are now kept.
- No outcome, CivicClerk number or CivicClerk section changed.

Stored rows change only when the affected meetings are re-shaped from their stored answers
(`agenda-items-reshape.mjs`, dry run first) after this change is deployed.

**Fresh Legistar check.** Seed 20261206; the first 99 live Legistar items in the same seeded order
(all Legistar items pass the publishing gate); 99 meetings from 61 Legistar clients. Rows:
[`agenda-items-2026-12/legistar-recheck.csv`](agenda-items-2026-12/legistar-recheck.csv). The
branch's parser was run on each item's stored answer and compared with Legistar's live web API
(`/events/<id>/eventitems?Attachments=1`, fetched 10:44–10:53 UTC). That is 99 requests plus one
robots.txt read, at least 5 s apart, and no 429. One item fewer than 100 kept the total at the
cap.

| Parser          | Correct / 99 | Accuracy | 95% CI    | Against the 95% bar             |
| --------------- | -----------: | -------: | --------- | ------------------------------- |
| This branch     |           96 |    97.0% | 91.5–99.0 | point passes, lower bound below |
| `main` (stored) |           94 |    94.9% | 88.7–97.8 | point below                     |

- Two minutes-only rows with no result are wrong on `main` and dropped by the branch.
- Errors left on the branch:
  - An unnumbered row holding a person's name is taken as the section of the items after it. This
    is the running-heading rule and already happens on `main`.
  - "6b." under "6. Consent Agenda" gets no section, because "6a."-style numbers are not read as
    children of "6.". This also already happens on `main`.
  - One stale attachment list: Legistar added a file after our read.
- All titles, numbers and outcomes were right on the 97 kept rows.
