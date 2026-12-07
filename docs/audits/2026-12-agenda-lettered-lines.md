# Lettered lines folded into one agenda row, and Coral Gables subheadings, 2026-12-05

Follow-up to PR #343 (`2026-12-civicclerk-held-recovery.md`), whose hand check found Bristol CT
and Clovis CA storing one item that folds in lettered lines the PDF prints one per line; and to
the field reshape after PR #347 (Coral Gables). Desk task `odw-agenda-lettered-lines`. Code in
`core/src/agenda-items.ts`, test-first (`core/src/__tests__/agenda-items.test.ts`, blocks
"lettered lines folded into one CivicClerk row" and "Coral Gables subheadings"). Nothing
published, no migration, no vendor traffic: every figure below was read from our own stored
answers and PDFs through the api (`/admin/agenda-items/snapshot/:id`, `/receipts/snapshot/:id`).

## How common it is

Live items whose title holds two lettered markers (`a.`, `b)`, `(c)`, a SQL `GLOB` over D1):

| Platform   | Items | Meetings | What the raw answer holds                                                        |
| ---------- | ----: | -------: | -------------------------------------------------------------------------------- |
| CivicClerk | 2,476 |    1,643 | 563 row names break into 2+ lettered lines (`<br>`, `<p>`, `<div>`); rest inline |
| Legistar   | 5,931 |    1,934 | 144 of 23,349 raw rows (885-meeting seeded sample) break into lettered lines     |
| eScribe    |     0 |        0 | none                                                                             |

Legistar is measured, not split: 95 of its 144 are matters (one legislative file, one vote, one
roll call; Santa Barbara Co's "as follows: a) Approve ... b) Authorize ..."). Splitting would give
one file several items and no vote. A ruling is needed before Legistar gets the same treatment.

## The CivicClerk rule

A row's raw name is split on line breaks; it becomes several items only when every line after the
first lettered one is lettered, in one case, in order with none missing, at least two of them:

- text with no outline mark of its own, then `a.`, `b.`, ... → the row keeps the text, the lines
  are its children (Clovis 9 → `9.a`, `9.b`, `9.c`), with a consent motion the row records;
- the row's own letter in its own case, then the next letters → the row keeps its first line as
  printed (`c. Resolution ...`, which the PDF prints after the row's `c.`), the lines are its
  siblings (Bristol 8.c → `8.d` ... `8.hh`), unless a sibling already prints one of those letters.

Refused (tests): a wrapped or trailing line ("Suggested Action:"), letters inline in a sentence
("to discuss: a. Personnel b. Legal"), a gap, mixed case, roman numerals, a numbered line above
the letters, a list (`<ul>`), a row with rows under it or with no outline number, and the row's
letter in another case (`a.` over `A. ...<br>B. ...`, found by the hand check). New items are
`<row id>:<letter>`, with no file, attachments or motion of their own.

## Replay (old vs new parser, stored answers)

All 1,643 candidate CivicClerk meetings: **188 change, 295 rows give 1,034 new items, no other
item changes** (same ids, numbers, sections, outcomes, votes; titles change only for the split
rows). Rows that are not candidates cannot split (a split needs two lettered markers in the title).

## Cross-check dry run (stored PDFs, `pdftotext -layout`, stored trees)

The 106 changed meetings whose latest verdict is `match`: **105 still match**. The first draft
stripped the run-on row's letter and lost 3 matches (Bristol 66611; Austin MN 106038 and
Richfield MN 89511, which print `a.   a. Chair`); keeping the first line as printed fixed them.

The one left: West Bloomfield MI 388658. Its new `10.1.b` and `10.1.c` are printed (`b) Approval
of ...`), but the cross-check reads the wrapped line above them, `26 of the Charter Township ...`,
as an outline number `26` and stops climbing to the parent. That is the gate's own reading, not
changed here (loosening it needs its own audit); the meeting would be held, which errs toward
holding back.

A reshape changes each affected meeting's tree key, so those meetings need a new cross-check run
before their items are publishable again (`scripts/agenda-crosscheck.mjs`).

## Hand check (20 meetings, seed `(meeting_id * 2654435761) % 1000003`, one per tenant)

First pass: 18/20 right. Wausau WI 80973 and Abington PA 68397 print row `a.` as `A. ...` /
`B. ...`, the row's own list, and were split into a sibling `B`; fixed (same case required), both
now stay one item. Two replacement meetings (next in seed order, new tenants: Shady Shores TX
179499, Burton MI 392186) were right. Final build: **20/20 meetings, 128 new items**, each printed
in the PDF as a lettered line under the row it was split from, with the right letter and title.
Notes: Prescott AZ prints `A.` lines under its own row `A.` (`4.A.A`), Scottsbluff NE `a)` under
`a)` (`7.a.a`), as their trees nest them.

## Coral Gables (Legistar)

An unnumbered heading printed below an item's numbered heading and above the item is its section
again ("ORDINANCES ON SECOND READING" under "E. PUBLIC HEARINGS"); items numbered under a letter
printed after them take the heading printed above them (Board of Adjustment `F.-1.`, `F.-2.` →
"NEW BUSINESS", not "F. ADJOURNMENT").

Only an ALL-CAPS heading or a section's name counts, and only when a numbered heading is printed
above the item (independent review: a note row such as "Close Public Hearing", or a meeting title
far above, must not become a section).

| Sample                                   | Meetings changed | Items changed | Other changes |
| ---------------------------------------- | ---------------: | ------------: | ------------: |
| All 257 Coral Gables meetings with items |               29 |  151 sections |             0 |
| 885 seeded Legistar meetings (11,840)    |                1 |    4 sections |             0 |

The one in the seeded sample is Coral Gables (21744).

## Independent review

An Opus reviewer given the brief, plan and diff found four real defects, all fixed test-first
(block "review cases"): (1) a mixed-case note row between items taken for their section; (2) with
no numbered heading above the item, a far-away unnumbered row (a meeting title) taken; (3) a
run-on row whose only extra line is "i" after "h." (a roman sub-line) split into a sibling, and a
first line ending in ":" that introduces a list; (4) a joined lead title past the title cap. Also
fixed: a sibling printed as "4d" now blocks a run-on "d". Left: split lines count toward the
500-item cap (only agendas near 500 rows). None of the fixes changed the CivicClerk replay, the
dry run or the hand check above.

## After merge

1. `scripts/agenda-items-reshape.mjs --platform civicclerk` dry run, then `--apply`; the same for
   `--platform legistar`.
2. Re-run the cross-check on the reshaped CivicClerk meetings (their tree keys change).

## Follow-ups

- Cross-check: a wrapped line that opens with a two-digit number and a lowercase word ("26 of
  the") is read as an outline number (West Bloomfield 388658).
- Legistar lettered lines inside one matter: needs a ruling (one item, or one per line).
