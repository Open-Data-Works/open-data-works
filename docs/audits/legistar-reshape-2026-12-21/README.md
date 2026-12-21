# Legistar headings, part 2: the reshape and a fresh check on live data

Counts and ids only (ruling `odw-no-private-names`). Item text, agendas and reader sheets stayed
outside git. The parser change and its replay: `docs/audits/legistar-headings-2-2026-12-21/`.

## Reshape

`scripts/agenda-items-reshape.mjs --keep-dropped` over every stored Legistar answer, after PR #56
deployed: a full dry run, then the apply, one page of 25 meetings at a time with backoff.

|                                    | Dry run | Applied |
| ---------------------------------- | ------: | ------: |
| Meetings with stored items scanned |  39,505 |  39,505 |
| Not final yet (left alone)         |   1,450 |   1,450 |
| Meetings changed                   |   1,250 |   1,250 |
| Rows changed                       |  12,053 |  12,053 |
| Rows dropped                       |       0 |       0 |
| Rows the parser no longer lists    |     565 |     565 |

- The 565 rows stay live (`--keep-dropped`). All 565 were checked in D1 before the apply: none has a
  matter, action, outcome, vote or attachment. Most are headings, but a read of 42 of their titles
  found some that look like real items (a budget update, an arts-grant item), so they need a
  hand check before any are retired.
- The applied changes match the dry run on every row recorded in both (6,753 of 6,753).
- 12,053 rows are 4.5% of the 266,341 live Legistar rows.
- **A regression, found after the apply.** Fontana CA prints an unnumbered heading ("CONSENT
  CALENDAR:") over its own `A.` row and then its lettered matters. The new parser ends the heading
  at the `A.` row, so rows that had the right section now have none: at least 46 (10 consent
  calendar, 17 new business, 19 unfinished business). The reshape script records a sample of
  changes (7,006 of 12,053 here), so the full count can be higher. The replay review and the dry-run
  read missed it. Every answer is still stored, so a parser fix and a reshape restore them.
- 257 recorded rows lose a section (77 meetings); 211 are not Fontana. In the three other meetings
  read, the old section was wrong or stale. In two of those the item really sits under a consent
  agenda that the platform lists as an item, so empty is not complete either.

The 18 rows that failed the 2026-12-21 check, as D1 holds them now: 14 have the reading the
readers asked for (12 through this reshape, Galveston 136722 and 791493 earlier); 85032 and 438911
belong to meetings read less than 14 days after they were held, which the reshape skips and the
loader reads again; 918209 is a heading kept live by `--keep-dropped`; 580771 is out of scope.

## Fresh seeded check

`check-harness.mjs` draw (seed 20261223, n 60, the 120 ids of the last two draws excluded), fetch,
triage, two blind readers, a third reading of every row by the builder against the whole agenda.

| Drawn | Judged | Correct | Rate  | Wilson 95% | Not judged |
| ----: | -----: | ------: | ----- | ---------- | ---------- |
|    60 |     59 |      52 | 88.1% | 77.5–94.1  | 1 (403)    |

**Below the 95% bar.** The 2026-12-21 check before the fix scored 42 of 60 (70.0%). Most of that
difference is not this reshape: it changed 4.5% of live rows and only 4 of the 59 judged here (all 4
correct). The samples are small and their intervals overlap (57.5–80.1 and 77.5–94.1).

Wrong, by kind (agenda_item_id):

- `section_wrong_heading` 3: a list heading that no longer covers the item (835022); a consent
  heading worded "Approval of ..." not read as a heading, so the one before it runs on (661011); a
  category carried past the next timed block of hearings (517594).
- `section_minutes_copy` 1: a minutes copy of an agenda matter has no section by design (902540).
- `number_missing` 1: a "PH-B" style number is not read as a number (528282).
- `outcome_stale` 1: the result was recorded after our read (1064449).
- `attachments_stale` 1: three files were added after our read (85240).

Stale values count against accuracy, as in earlier checks; they are not parser errors.

## How the readings went

The two readers agreed on all 59 rows: 52 correct, 3 wrong, 2 uncertain, 2 unreadable. Their tool
logs show neither opened the other's folder. They are the same model, so agreement is weak
evidence, and the builder read all 59. Three
final verdicts differ from theirs, and two more got a definite kind:

- Window limits: the packets start 40 rows above the item, so both readers could not
  see the heading of two rows. On the whole agenda one is right (464925) and one wrong (902540).
- 85240 was passed by both; the mechanical title and attachment check found the missing files.
- 1064449 and 517594 were "uncertain" and are counted wrong with a kind.

The builder also wrote the parser change, so the third reading is not independent of it.

Shadow rule `legistar_nearest_heading`: 7 of 7 agreed.

## Next

1. Fix the Fontana regression above, test-first, and reshape those meetings.
2. Give a packet every heading above the item, not a 40-row window.
3. Compare title and attachments inside `triage`, so no separate script is needed.
4. Read "PH-B" numbers and "Approval of Consent Agenda Items:" headings.
5. Hand-check the 565 kept rows and retire the ones that are headings.
6. Read a meeting again when its result or files can still change.
