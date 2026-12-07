# CivicClerk held recovery: why 7,282 meetings stay held, and what can move, 2026-12-05

Follow-up to `2026-12-civicclerk-crosscheck-v2.md` (PR #331), which left CivicClerk meetings
whose latest verdict is `mismatch`. Desk task `odw-civicclerk-held-recovery`. Code in
`core/src/agenda-crosscheck.ts`, test-first (`core/src/__tests__/agenda-crosscheck.test.ts`,
block "held recovery"). Nothing published, no migration, no vendor traffic.

## The held set

`GET /admin/agenda-items/crosscheck?pending=0&verdict=mismatch`: **7,282 meetings, 370 tenants**
(Wausau WI 222, Green Bay WI 208, Burlington VT 155, Fayetteville AR 145, Brookline MA 138,
Hamden CT 115, Jo Daviess Co IL 113, Ontario Co NY 112).

Every meeting was judged against our own stored copies, through our api only:

- the agenda PDF the 2026-12-04 re-check stored (`GET /receipts/snapshot/:id`, the verdict's
  `snapshotId`), text by `pdftotext -layout` as the script does;
- the raw CivicClerk tree that verdict judged (`GET /admin/agenda-items/snapshot/:id`, its
  `treeSnapshotId`), items from today's parser (`parseCivicClerkAgenda`);
- `crosscheckAgenda` with the old build (origin/main) and the new build.

The old build reproduces the stored verdict for every sampled meeting (60/60 and 974/976
`mismatch`; the other 2 trees changed after their verdict). No PDF was fetched from a vendor, so
robots and the 2 s per host rule did not come into play.

## Reading 60 held meetings

Seeded (`(meeting_id * 2654435761) % 1000003`), at most 2 per tenant, each read against its PDF.

| Why it is held                                                   | Meetings | Movable?                   |
| ---------------------------------------------------------------- | -------: | -------------------------- |
| **Layout the matcher could not read** (below)                    |   **14** | **11 now match**           |
| Tree numbered differently from the PDF (or orders, drops a row)  |       14 | no: the tree is wrong      |
| A title not printed, or worded differently                       |       12 | no                         |
| Template-like standing rows / unfilled merge fields              |        6 | no (template, parser)      |
| Unnumbered PDF (titles under headings only)                      |        4 | no (Spearfish rule)        |
| Wrong document (minutes, cancellation, quorum notice)            |        3 | no                         |
| A lone child printed with no letter under its parent             |        3 | needs a ruling (see below) |
| PDF prints numbers the tree lacks                                |        2 | no                         |
| "None" rows stored as items (FNSB)                               |        1 | parser follow-up           |
| A numbered instruction line between parent and child (Arlington) |        1 | no                         |

Of the 14 layout cases, 3 are read correctly now but stay held for another row in the same tree
(Hancock Co MS and two Ontario Co NY meetings: a title not printed, or numbered differently).

## What changed (each with a negative test)

| Layout                                                                                                  | Seen in                                   |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| A line indented under a sibling (its own list, a wrapped line) is neither a sibling nor a flat parent   | Hancock Co MS, Windsor CO                 |
| Siblings may drift left of the item (page break, column shift) if the chain runs unbroken to the parent | Tahlequah OK, Prescott AZ, Wellington CO  |
| A wrapped line opening with a 3-digit number ("368 LLC") is not a sibling                               | Windsor CO                                |
| Roman children ("i.", "ii.") printed flat beside their letter parent                                    | Greenwood Village CO, New Berlin WI       |
| A short dash label before the title: a name, kind, department or file number                            | Ontario Co NY, Smithtown NY, Brunswick NC |
| A `SUBJECT:` label, on the number's line or under a department line                                     | Oxnard CA                                 |
| `1e` printed alone over its title                                                                       | Clallam Co WA                             |
| Roman numerals of up to 8 letters (`XXXVIII.`)                                                          | Jackson Co IL                             |
| Lettered lists past z (`z)`, `aa)`, ... `ii)`, `jj)`)                                                   | Tahlequah OK                              |

Refused on purpose (tests): another parent or grandparent; a broken chain; a sibling's own list
running to the parent's next number; a child list restarting at the parent's number; "C." or an
uppercase "I." beside "ii."; a sentence or another item's title before the dash; a lowercase
phrase as a label; a `SUBJECT:` under the next item's bare number; `4A` or `12` alone.

## Results (dry run, seeded sample of the held set)

976 held meetings (`(meeting_id * 2654435761) % 1000003 < 140000`, intersected with the held
list), judged old vs new:

| New verdict                                    | Meetings | Live items |
| ---------------------------------------------- | -------: | ---------: |
| **match**                                      |   **92** |  **1,688** |
| mismatch                                       |      882 |          — |
| (match before: tree changed since its verdict) |        2 |          — |

- **9.4% of the held set flips** (95% CI 7.6–11.3%): about **690 meetings (550–820) and
  12,600 items** across all 7,282, if the sample holds. Top tenants in the sample: Smithtown NY
  7, Trinity Co CA 6, Oxnard CA 6, Wellington CO 5, Ontario Co NY 5, De Pere WI 5.
- **Regression:** 400 seeded current `match` meetings, same way: **400/400 still `match`**.
- The full set was not judged: listing every held meeting's two snapshot ids means reading
  ~7,400 `flow_runs` details through the D1 console, which was not worth it for a dry run. The
  real re-run after merge (below) counts it exactly.

## Hand check: 20 flips

Seeded, one per tenant, read in full against the PDF text by an independent reader: **20/20
meetings have every stored item right (number, parent, title).** All 20 still match after the
review fixes. Two notes, both pre-existing gaps, not caused here:

- Bristol CT 66611: stored 8.c's title is a whole block of bond resolutions ("c. ... d. ... r.
  ..."); the PDF prints 8.d–8.hh as lettered lines no stored item covers.
- Clovis CA 380673: stored item 9's title holds its sub-items a–c, which the PDF prints as
  lines no stored item covers.

Lettered lines are never checked for coverage (`pdfNumberedLine` reads digit numbers only, as
v2 noted), so a tree that folds lettered rows into one item can match. See follow-ups.

## Independent review

Two rounds by an Opus reviewer given the brief, plan and diff.

Round 1 found four confirmed false matches: roman mode made "C." a sibling of "ii."; the
`SUBJECT:` look-ahead ran past the next item's bare number; a dash label could be another item's
title (swapped titles matched); skipping deeper lines hid a shifted parent-level line. It also
suspected that unpunctuated lists lost the chain guard and that "4A" counted as a list number.
All six were fixed, each with a test.

Round 2 found three more: a dash label that is a title the tree lacks; an uppercase "I." taken
for roman "i"; a one-entry child list restarting at the parent's number standing in for the
parent. Fixed: labels must look like labels (at most 4 capitalised words or a number); a roman
"i" must share the item's letter case; a shifted line may only end the parent's list, never
stand in for it. Tests added; the 400 regression sample and the 20 hand-checked flips are
unchanged.

The sibling next in line counts as a sibling whatever its letters look like, so Tahlequah's
"hh)", "ii)", "jj)" chain reads too.

## After merge (not done here)

1. Deploy (merge to `main`).
2. Re-run the cross-check over the held set: `scripts/agenda-crosscheck.mjs --verdict mismatch`
   (robots, ≥ 2 s per host, stops on walls). It refetches each PDF from the vendor and posts
   verdicts, which makes the new matches publishable: the chief's call.
3. Report `/admin/agenda-items/status` before and after (that endpoint returned 500 on
   2026-12-04; see the v2 task).

## Follow-ups

- Coverage of lettered lines (Bristol CT, Clovis CA above): count a PDF's lettered lines under a
  numbered parent the tree holds, like digit lines.
- Lone unlettered child (Jo Daviess Co IL, Spokane Co WA): may an item's number come from its
  position when its parent prints one unnumbered paragraph? Needs a ruling.
- "None" rows stored as items (Fairbanks North Star Borough): a parser rule plus a reshape.
- Unfilled merge fields (Green Bay WI "[ meeting date ]", Brecksville OH
  "[AGENDA_OFFICIAL_BODY]"), from v2.
