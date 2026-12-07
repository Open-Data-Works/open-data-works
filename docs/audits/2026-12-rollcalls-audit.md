# Roll-call audit, 2026-12-06 (2026 Legistar import, for the v1 release)

Read-only on data; the one change is a registry fix (see "Fix"). A seeded, stratified hand check
of 120 votes against Legistar's live roll calls, the vote-value distribution, the 335 unknown raw
values with proposed mappings, and duplicate and orphan checks. Per-vote verdicts:
[`rollcalls-2026-12/checks.csv`](rollcalls-2026-12/checks.csv). Draw:
[`rollcalls-2026-12/sample.sql`](rollcalls-2026-12/sample.sql). Sample name
`rollcalls-2026-12-seed20261206`.

## Frame

The 2026 import is the votes whose snapshot is source `agenda_votes_legistar`, fetched on or after
2026-12-03T15:30Z: 494,351 votes on 69,368 items in 139 governments. 371,735 are `direct`
(51,297 items, 139 governments) and 122,616 `inherited` (18,071 items, 63 governments). These match
the load report exactly. `civic-directory` holds 600,968 `agenda_votes_legistar` votes in all; the
other 106,617 are from earlier loads and are not part of this audit.

## Results

95% Wilson intervals. A vote is right when Legistar's live roll call shows that member with the
stored value, on the vote-event item we stored as the source.

| Stratum   | Judged / n | Correct | Accuracy | 95% CI   |
| --------- | ---------: | ------: | -------: | -------- |
| Direct    |    60 / 60 |      60 |     100% | 94.0–100 |
| Inherited |    60 / 60 |      60 |     100% | 94.0–100 |
| All       |  120 / 120 |     120 |     100% | 96.9–100 |

- Checked per vote: the member is on the roll call exactly once; the stored `vote_raw` equals
  Legistar's value; the roll call's `VoteEventItemId` equals the stored `source_vendor_item_id`;
  the stored class is the registry's class for that value (118 of 120; the other two are the
  unknown values `None` and `Voting Yes`, below).
- Inherited votes, one more check: Legistar's live roll call for the stored item itself points to
  the source item (`VoteEventItemId`), 60 of 60. That is the evidence behind `inherited`.
- One value differs as a string: Legistar's value is `"None "` with a trailing space, stored as
  `"None"`. Counted right. Read strictly, that is 119/120 (99.2%, 95.4–99.9).
- Zero 429s, zero other errors: 180 requests to `webapi.legistar.com` (plus one robots.txt read),
  2026-12-06 06:17–06:24Z, with `check-fetch.mjs` (our user agent, robots first, 2 s per host).

### What this does and does not show

- It checks that we stored what Legistar says now. It does not show that Legistar matches what a
  clerk printed. Legistar's agenda and minutes PDFs are closed to crawlers.
- One vote per government (one per government and attribution), so each government weighs the
  same. The sample is not proportional to votes. Rows cluster by government; the interval assumes
  independence.
- The 60 inherited votes come from 60 of the 63 governments that have any.
- The member's name is checked, not the person: a name that Legistar lists twice would show as two
  matches, and none did.

## Vote values

All 494,351 votes in the import:

| vote    |       n | share |
| ------- | ------: | ----: |
| yes     | 440,942 | 89.2% |
| absent  |  39,435 |  8.0% |
| no      |   7,141 |  1.4% |
| other   |   4,603 |  0.9% |
| abstain |   1,737 |  0.4% |
| recused |     493 |  0.1% |

`other` is mostly known non-votes: `NO VOTE`/`No Vote` 1,308, Non-voting spellings 2,416, `Chair`
232, `REMOTE` 115, `Present` 92, `LATE` 69, `By Phone` 36. 335 are unknown to the registry.

Legistar lists some members with no value at all (`VoteValueName` null, 30 of 1,349 live rows read
in the sample). The parser skips them on purpose ("a member listed with no value cast nothing we
can report"), so for those roll calls we store fewer rows than Legistar lists (for example 5 of 11
on one item). That is a design choice; it is not counted as an error here.

## The 335 unknown raw values (`--unknown`)

| vote_raw       |   n | Live evidence                                                                                            | Proposed class     | Done here                  |
| -------------- | --: | -------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------- |
| `Voting Yes`   | 175 | Legistar VoteResult 1 (10 of 10 read); twin of `Voting Aye`, already `yes`                               | yes                | **yes**                    |
| `NAYES`        |   4 | Typo of Nayes/Nays                                                                                       | no                 | **yes**                    |
| `None`         | 130 | Value has a trailing space; VoteResult 2 on the rows read; stays beside real votes on the same roll call | other (not a vote) | listed as `other`          |
| `Out of Room`  |   9 | Member out of the room for the vote                                                                      | other              | listed as `other`          |
| `NonVoter`     |   8 | Non-voting member                                                                                        | other              | listed as `other`          |
| `Not Voting`   |   3 | Not voting                                                                                               | other              | listed as `other`          |
| `Presided`     |   1 | Chair presided                                                                                           | other              | listed as `other`          |
| `VoteViaPhone` |   1 | Attendance mode                                                                                          | other              | listed as `other`          |
| `Abstain, COI` |   4 | Abstained for a conflict of interest                                                                     | recused or abstain | **not done: owner's call** |

Listing a value as `other` changes no row. It only stops the value from showing as unknown, so
the next `--unknown` run lists only new values. After `--apply`: 175 `other→yes` and 4 `other→no`
(179 rows), and the unknown list is 4 rows (`Abstain, COI`). `None` is the one to look at again if
Legistar ever documents it; 130 rows is 0.03% of the import.

## Duplicates and orphans

Whole `agenda_item_votes` table (949,511 rows), read-only queries on 2026-12-06:

| Check                                                                 | Result                        |
| --------------------------------------------------------------------- | ----------------------------- |
| Votes whose `agenda_item_id` has no item (orphan)                     | 0                             |
| Votes whose `snapshot_id` has no snapshot (orphan)                    | 0                             |
| Duplicate (item, motion, member) after case and space folding         | 0 (the UNIQUE key also holds) |
| Empty member names                                                    | 0                             |
| `vote_raw` NULL                                                       | 0                             |
| 2026 import: item's government differs from meeting source or meeting | 0                             |
| 2026 import: votes on superseded items                                | 0                             |
| 2026 import: `direct` whose source item is not its own item           | 0                             |
| 2026 import: `inherited` whose source item is its own item            | 0                             |
| 2026 import: `source_vendor_item_id` NULL                             | 0                             |

Notes, none a defect:

- 321 votes sit on superseded CivicClerk items (not Legistar, not in this import). They are marked
  superseded with reason `not_listed`; readers skip superseded items.
- 348,543 CivicClerk votes have a NULL `attribution`. CivicClerk votes are minutes motions, not
  roll calls that can be inherited.
- 122,462 of 122,616 inherited votes name a source item that is not itself a stored agenda item of
  that meeting (the shared vote is taken on an item the load did not keep as a row). The live check
  confirms the pointer (60 of 60), so this is not an orphan: `source_vendor_item_id` is Legistar's
  own id, not a foreign key.

## Fix (in this PR)

`core/src/vote-values.ts`: `Voting Yes` → yes, `NAYES` → no, and six non-vote values listed as
`other`. Tests: new cases in `vote-values.test.ts`; `fixtures/vote-raw-values.json` gains the nine
values so the completeness test covers them; the dry-run and apply counts in the test move by +1
and +1 (5 yes, 3 no; 12 rows changed). After the merge, run the renormalize `--dry-run` then
`--apply` (PR #308 script); it is idempotent and needs no refetch.

## Proposed next steps

1. Owner: `Abstain, COI` as recused or abstain (4 rows).
2. After merge: renormalize `--apply`, then re-run `--unknown` (expect 4 rows).
3. A second reader on a 100-vote slice of the opposite stratum if the funders want one; the check
   here has one reader.

## Update, 2026-12-06 (after #379 merged)

- Renormalize `--apply` ran on `civic-directory`: 179 rows changed (175 `other→yes`, 4 `other→no`),
  as the dry run predicted. 2026 import: yes 440,942→441,117, no 7,141→7,145, other 4,603→4,424.
- `--unknown` now lists one value: `Abstain, COI` (4 rows). The chief ruled it `abstain`; a follow-up
  PR adds it to the registry, then `--apply` is run once more (4 rows).
