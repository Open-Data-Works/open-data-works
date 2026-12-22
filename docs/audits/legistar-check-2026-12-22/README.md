# Legistar agenda items: fresh check after headings part 3

Counts and ids only (ruling `odw-no-private-names`). Item text, agendas and reader sheets stayed
outside git. Benchmark: `docs/benchmarks/agenda-items-legistar-recheck-2026-12-22.json`.

## Result

| Drawn | Judged | Correct | Rate  | Wilson 95% | Not judged |
| ----: | -----: | ------: | ----- | ---------- | ---------- |
|   120 |    118 |      97 | 82.2% | 74.3–88.1  | 2 (403)    |

**It does not clear the 95% bar**, and the whole interval is below it. The last check scored 52 of
59 (88.1%, 77.5–94.1). The intervals overlap, so this is not evidence that the data got worse.
This sample is twice the size, and its readers saw every heading above an item (before: 40 rows).

Read with the parser from before #56, the live answers give a different number or section for 5 of
the 118 rows. #56, #63 and #73 made four of them right (59109, 915959, 556108 and 1063730, the last not yet in the stored copy) and **one
wrong: 611242**, a minutes-only item that had no section before and now has the wrong one.

## The sample

`check-harness.mjs` draw over live Legistar rows, seed 20261224, n 120, 76 Legistar clients. Left
out: 499 ids. That is every Legistar id judged in the checks of 2026-12-05 (both), 2026-12-14,
2026-12-21 (both) and the pre-deploy check of 2026-12-21. For 2026-12-14 and the pre-deploy check,
whose ids are not in git, the first 80 rows of the redrawn seed were left out.

## What is wrong, by kind

| Kind                    | Rows | agenda_item_id                                  |
| ----------------------- | ---: | ----------------------------------------------- |
| `section_missing`       |    6 | 1063730, 571576, 459869, 917817, 557502, 460271 |
| `section_wrong_heading` |    4 | 683199, 1100059, 859365, 611242                 |
| `section_parent_only`   |    3 | 637969, 487617, 482308                          |
| `not_an_item`           |    3 | 159380, 865798, 916733                          |
| `outcome_stale`         |    3 | 1058997, 79999, 438908                          |
| `number_missing`        |    1 | 137040                                          |
| `section_minutes_copy`  |    1 | 486127                                          |

By field: section 14, not an item 3, outcome 3, number 1. No title was wrong.

## Causes

**Old copy, not the parser (5 rows).**

- 137040, 1063730, 1058997 and 438908 were read 6 days before to 2 days after their meeting and
  not again. Today's parser reads the first two rightly from the live answer. A meeting is read
  again 14 days after it is held (`agenda-items-load.mjs --pending`), which falls on 2026-12-21 to
  2026-12-23 for these four.
- 79999 was read 27 days after its meeting, a final read. The city recorded the result later.

**A rule can settle (15 rows).** Each names what the printed agenda shows:

| Rows           | What the parser misses                                                        |
| -------------- | ----------------------------------------------------------------------------- |
| 459869, 917817 | an unnumbered heading that records a vote                                     |
| 460271         | a heading numbered "SEC. 7." with a start time after its name                 |
| 571576         | a numbered act right above a lettered file that restarts ("5." over "A.")     |
| 557502         | a list whose sections and items are both numbered 1, 2, 3                     |
| 683199         | a voted consent heading over letter-suffixed items ("5." over "5I")           |
| 487617, 482308 | a district's own heading ("District No. 3")                                   |
| 1100059        | a council member's surname read as a heading                                  |
| 859365         | the document's title, "A G E N D A", read as a heading                        |
| 486127         | a minutes copy of an agenda item, kept under no section                       |
| 159380, 916733 | numbered lines on how to attend or comment, kept as items                     |
| 865798         | an empty "Tabled items" heading, kept as an item                              |
| 611242         | a minutes-only row numbered "Non Agenda", put under the agenda's last heading |

**No rule yet (1 row).** 637969: a subheading that is a street address.

## How the readings went

- The harness settled 3 rows (2 walled, 1 flat agenda). Two readers on different models, blind to
  each other, judged the other 117 and agreed on 113.
- The builder of this check read all 25 rows that either reader failed or questioned against the
  whole agenda, and looked over the headings above the 92 both passed (none changed).
- Four of the 25 were passed by the third reading. 564602 and 556108 sit under a numbered opening act,
  which earlier checks counted right and this check's written rubric did not say. 472434 is an
  adjournment. 914905 has the action "approve" and no result. **Counting all four wrong gives 93 of 118
  (78.8%).**
- Shadow rule `legistar_nearest_heading`: 10 of 11. It passed 859365, whose nearest heading is
  the document's title, so it is not ready to decide rows.

Run card: 120 rows, 3 settled by rule, 117 read, 25 third readings, about 934,000 reader tokens.
