# Legistar minutes copies take their agenda item's section

Counts and ids only (ruling `odw-no-private-names`). Item text stayed outside git.

When a vote is recorded, Legistar often prints the item again in the minutes, with no agenda place.
We stored that copy with no section, on purpose. Blind readers marked it wrong in four checks
(902942, 86163, 902540, 486127), and the chief ruled on 2026-12-22 that it takes its item's section.

## The rule

`parseLegistarItems` (`core/src/agenda-items.ts`): a minutes row with no section of its own takes the
section of the agenda row with the same matter, when the agenda lists that matter exactly once and
that row has a section. Otherwise it stays with none. It also stays with none when the agenda row's
recorded action says the item was moved ("Moved to Old Business").

Two older tests expected no section and now expect the item's section. Each says why.

## Replay

The build of #81 vs this change, 2,152 stored answers (27,078 items, 488 minutes copies whose matter
is on the agenda):

- 390 copies in 140 meetings and 49 clients gain a section. No other row or field changes.
- On the 2026-12-22 check sample it fixes 486127 and changes no row that was judged right. That
  sample prompted the rule, so it says nothing about accuracy.

## Seeded sample

80 of the changed copies (seed 20261226, at least one from each of the 49 clients), judged by a
reader who saw the agenda and the minutes around each row and the two answers in random order.

| Judged | Named section right | Wrong | Unsure |
| -----: | ------------------: | ----: | -----: |
|     80 |          74 (92.5%) |     3 |      3 |

Wilson 95%: 84.6–96.5, counting unsure as not right.

- **Wrong, this rule (1):** 212312 (event item), moved from consent to old business on the night. The
  "moved" condition was added for it, and it takes four rows out of the replay's first count of 394.
- **Wrong, the agenda item's own section (2):** 512795 and 159379 sit under a procedural line read as
  a heading. The copy repeats the error.
- **Unsure (3):** 84282, 166383 and 250700. In 250700 the minutes print the item after others, so it may
  have been pulled from consent with nothing on record saying so. The rule cannot see that.
