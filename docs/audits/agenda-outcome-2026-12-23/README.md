# What an agenda item's `outcome` means

Counts and ids only (ruling `odw-no-private-names`). Measured on the public nightly file built
2026-12-23 (467,857 agenda items). Readings and ids: `sample.json`.

## Result

`outcome` is the result of the recorded **motion**, not of the item. **2,635 of the 139,000 items
marked `passed` (1.9%) were not approved by that motion**, as far as the action beside it shows:

| The recorded action beside `passed`        | Legistar | CivicClerk | Total |
| ------------------------------------------ | -------: | ---------: | ----: |
| Deny, disallow, reject, or recommend that  |      865 |        107 |   972 |
| Refer, table, continue, postpone, withdraw |    1,164 |        481 | 1,645 |
| "Failed" or "not adopted"                  |       17 |          1 |    18 |

Two wider groups are not in that total. 3,286 passed motions were only about an amendment or
procedure. 107 passed items have a plain action but a file status of failed, dead, denied,
disallowed, rejected, defeated, vetoed, perfection failed or recommended for denial, which
is often a later meeting's result.

Of the 987 items marked `failed`, 209 have an action that denies the item and 139 were motions to
put it off, amend it or change procedure. eScribe records no outcome.

## Against the official record

A seeded sample (20261223), drawn by group, 142 items; 140 matched their row in the platform's own
record. Two readers on different models judged what happened to each item, without our outcome or the
group. They agreed on 137.

| Group                               | What both readers found | Rows    | Rate  | Wilson 95% |
| ----------------------------------- | ----------------------- | ------- | ----- | ---------- |
| Passed, action denies               | turned down             | 35 / 39 | 89.7% | 76.4–95.9% |
| Passed, action puts off             | put off                 | 19 / 19 | 100%  | 83.2–100%  |
| Passed, action says failed          | not approved            | 10 / 10 | 100%  | 72.2–100%  |
| Passed, amendment or procedure      | item not decided by it  | 12 / 12 | 100%  | 75.7–100%  |
| Passed, any other action            | approved                | 19 / 20 | 95.0% | 76.4–99.1% |
| Passed, plain action, status failed | not approved, or unsure | 5 / 12  | 41.7% | 19.3–68.0% |
| Failed, action denies               | turned down             | 10 / 16 | 62.5% | 38.6–81.5% |
| Failed, put off or amendment        | item not decided by it  | 12 / 12 | 100%  | 75.7–100%  |

- Of the 4 "action denies" rows not counted, 2 have titles that themselves ask for a denial, so the
  item was approved, and 2 were unclear.
- "Failed" beside "denied" goes both ways: the item was denied, or the motion to deny it failed.
- The one plain row not counted has no motion in the record today.
- Some rows marked as passed say in their full minutes text that the motion failed. The nightly file
  does not carry that text, so no rule on it can find them.

The groups come from `outcomeReading` (`projects/gap-map/core/src/agenda-outcome.ts`). It reads the
action's wording only, so an unusual sentence can land in "any other action".

## In the public file since 2026-12-24

The agenda items file now says both things itself, in two columns: `outcome_reading` (the groups
above) and `outcome_from` (whether the outcome is the platform's result or our reading of the action
or the votes). The first build with them agrees with this check:

| Items marked `passed`                         | This check |    Share | Build of 2026-12-24 |    Share |
| --------------------------------------------- | ---------: | -------: | ------------------: | -------: |
| All                                           |    139,000 |          |             164,261 |          |
| `against`                                     |        972 |    0.70% |               1,063 |    0.65% |
| `put_off`                                     |      1,645 |    1.18% |               2,023 |    1.23% |
| `contradicts`                                 |         18 |    0.01% |                  19 |    0.01% |
| **Not approved by that motion (these three)** |  **2,635** | **1.9%** |           **3,105** | **1.9%** |
| `subsidiary`                                  |      3,286 |    2.36% |               3,522 |    2.14% |

Every nightly build by the Worker counts the three again (`agenda_passed` in its manifest; a build run
by hand with `nightly-export.mjs` does not). The daily report says so
when their share is more than half away from 1.9%.
