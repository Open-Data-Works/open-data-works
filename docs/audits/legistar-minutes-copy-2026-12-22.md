# Legistar minutes copies take their agenda item's section

Counts and ids only (ruling `odw-no-private-names`). Item text stayed outside git.

When a vote is recorded, Legistar often prints the item again in the minutes, with no agenda place.
We stored that copy with no section, on purpose. Blind readers marked it wrong in four checks
(902942, 86163, 902540, 486127), and the chief ruled on 2026-12-22 that it takes its item's section.

## The rule

`parseLegistarItems` (`core/src/agenda-items.ts`): a minutes row with no section of its own takes the
section of the agenda row with the same matter, when the agenda lists that matter exactly once and
that row has a section. Two conditions were added to the ruling, and both leave the copy as it was,
with none:

- the agenda row's action says the item was moved, removed or pulled ("Moved to Old Business");
- the section is a consent block. It is voted as one, so an item with a vote of its own was usually
  pulled from it and taken up elsewhere.

Two older tests expected no section and now expect the item's section. Each says why.

## Replay

main at 7f7da33 (with #81) vs this change, 2,152 stored answers (27,078 items, 488 minutes copies
whose matter is on the agenda):

- 377 copies in 136 meetings and 48 clients gain a section. No other row or field changes.
- On the 2026-12-22 check sample it fixes 486127 and changes no row that was judged right. That
  sample prompted the rule, so it says nothing about accuracy.

## Seeded sample

The first version of the rule, without the two conditions, changed 394 copies. 80 of them (seed
20261226, at least one from each of 49 clients) went to a reader who saw the agenda and the minutes
around each row and the two answers in random order.

| Rule                 | Rows | Named section right | Wrong | Unsure |
| -------------------- | ---: | ------------------: | ----: | -----: |
| First version        |   80 |                  74 |     3 |      3 |
| Final, the rows left |   75 |                  71 |     2 |      2 |

71 of 75 is 94.7% (Wilson 87.1–97.9), counting unsure as not right. The two conditions were partly
shaped by this sample, so read the second row as a description, not as a fresh measurement.

- **Wrong (2):** event items 512795 and 159379. The agenda item's own section is a procedural line read
  as a heading, and the copy repeats it.
- **Unsure (2):** 84282 and 166383.
- **What the conditions removed (5):** 212312 (moved to old business), 250700 (pulled from consent),
  and three the reader had passed: 217961, 40896 and 122759. Those three keep no section.

The independent review found the consent case. Of the 14 consent copies in all 2,383 stored answers,
it found 3 clearly printed elsewhere in the minutes (119940, 121872, 250700) and 1 likely (179306).
