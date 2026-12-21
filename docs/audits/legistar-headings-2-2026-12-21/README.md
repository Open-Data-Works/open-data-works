# Legistar headings, part 2: replay and fresh check (tasks/odw-v-legistar-headings-2)

Counts and ids only (ruling `odw-no-private-names`). Item text, agendas and reader sheets stayed in
the builder's scratch folder, outside git.

## What changed in the parser

`core/src/agenda-items.ts`, test-first, shapes from stored answers with placeholder text:

1. Running headings close at the next top-level numbered heading; attendance and location notices
   are not headings; rows like "CLOSED SESSIONS - Item # 9-14" are; minutes-only rows take their
   minutes neighbour's place on the agenda.
2. Office and person labels ("Commissioner, Precinct 4", "Chairman <name>", "R. <name>") are not
   headings.
3. The nearest label under a numbered section is kept as `PARENT — Label` when the section holds
   two or more labels.
4. Lettered or numbered rows under an opening act ("1. Call to Order" over a., b., c.) go under it
   when kinds alternate; the acts stay items.
5. Numbers that run on across lettered headings stay as printed (`11.`, not `B.11`).

## The 18 failing rows of the 2026-12-21 check

Old vs new parse of their stored answers: 15 now read as the readers judged them; Galveston
(136722, 791493) was already fixed by #50 and needs the reshape; Kenai 580771 (`7)` read as not an
item) is out of scope.

## Replay: old vs new on stored answers

`scripts/agenda-items-replay.mjs` (one answer at a time, `withRetry`), main at 2071e60 vs this
branch, on 1,600 Legistar snapshots drawn by a seeded key over the snapshots of live items.

| Answers | Unreadable | New build fails | Meetings changed | Rows changed | Section | Number | Title, outcome, attachments | Rows dropped | Rows added |
| ------: | ---------: | --------------: | ---------------: | -----------: | ------: | -----: | --------------------------: | -----------: | ---------: |
|   1,600 |          0 |               0 |              115 |        1,081 |   1,056 |    122 |                           0 |           44 |          0 |

None of the 44 dropped rows carries a matter, action, result, vote or attachment. A sample of 400
changed rows was read: every dropped row (21 in the sample) is a heading that heads rows below it ("1. Call to Order" over its acts, roman
sections over unnumbered matters); number moves are rule 4 (`a.` → `1.a`) and rule 5 (`A.1` →
`1.`); section moves are rule 1–3 readings. The reshape after deploy changes these rows; it needs
`--keep-dropped` for the dropped headings.

## Fresh seeded check (pre-deploy, as the branch reads the live answers)

`check-harness.mjs draw --type agenda_items --platform legistar --seed 20261222 --n 60` (the
2026-12-21 sample excluded), `fetch`, `triage --as-parsed` (number, section, title, outcome and
attachments from this branch's parse of the live answer), two blind readers, third readings by the
builder, `tally`. Title and attachments were checked mechanically for all 58 readable rows (copied
verbatim), so readers judged number, section, action-derived outcome and whether the row is an
item.

| Drawn | Judged | Correct | Rate  | Wilson 95% | Not judged |
| ----: | -----: | ------: | ----- | ---------- | ---------- |
|    60 |     58 |      52 | 89.7% | 79.2–95.2  | 2 (403)    |

For 57 of the 58 rows the branch reads the same number and section that D1 stores today, so this
draw mostly measures patterns the change does not touch; the before/after evidence is the 18 rows
above and the replay. Not a published benchmark: it becomes one only after deploy and the
reshape, when the stored rows equal what was judged.

Wrong, by kind (agenda_item_id):

- `not_an_item` 2: numbered attendance notices under a "How to watch" notice (915560, 916723).
- `section_minutes_copy` 2: minutes copies of agenda matters sit under no section by design
  (902942, 86163).
- `section_missing` 1: a `1)` sub-row under a lettered hearing under a numbered section (83782).
- `section_parent_only` 1: a committee label above items under an unnumbered running heading
  (1100004).

Readers agreed on 46 of 58 rows; 17 third readings. The fixes made after the independent review
(below) change none of the 58 judged rows. Shadow rule `legistar_nearest_heading`: 6 of
6 agreed. Not judged: 545886, 543998 (403).

## Independent review

An independent reviewer reproduced seven over-matches with synthetic rows: lettered sections read as
person labels ("B. Resolutions"), lettered rows under an unnumbered heading losing it, a numbered
document reference in capitals dropped as a heading, a note naming one item or ending in a period
read as a heading, "PUBLIC PARTICIPATION" read as an attendance notice, and hearing steps ("Staff
Presentation") read as labels. Each has a test and a fix. On the 1,600 replayed answers the fixed
build differs from the build before the review on one row (Ashe Co NC, as main reads it). Tooling:
the replay counts answers only the new build cannot read apart (`newFailed`), refuses a folder
inside the repository through a symlink, and `tally` refuses `--benchmark` and leaves shadow calls
out for an `--as-parsed` check.

A second review of those fixes found six more, each now tested and fixed: a heading opened above
the sections now ends at a later section named as one or after its own matters; "-ings" surnames
("Supervisor Jennings") are people again and singular section words after a letter ("B.
Resolution", "D. Appeals") are not; a numbered document reference ("ORDINANCE NO. 15 ...") is an
item whatever its digits; a bare "Discussion" is a label again; mixed-case headings with an item span
("Consent Calendar - Items 1-3") and "Closed Session." are headings. The replay counts above are
from the final build; it still differs from the build before the reviews on the one Ashe Co row,
and none of the 58 judged rows changed.
