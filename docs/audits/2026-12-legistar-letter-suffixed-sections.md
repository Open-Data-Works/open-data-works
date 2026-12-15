# Legistar: letter-suffixed items take their numbered heading's section (2026-12-14)

Desk task `odw-build-legistar-sections`, from the 2026-12-14 re-check (Legistar agenda items
52/60; six of eight failures were section calls). Counts and shapes only; no item text.

## Causes found (seed-20261214 draw reproduced from D1, answers re-parsed from R2 snapshots)

1. **Letter-suffixed numbers under a numbered heading.** "3. CONDUCT OF BUSINESS" over "3A.", "3B."
   and "2. Regular Agenda" over "2A." to "2E.": `numberedUnder` read only "3.1" / "3-1" (and
   letters over letters with digits) as a child, so the heading never headed its rows. The rows
   took the running heading printed above them (a stale "ZOOM WEBINAR INVITATION" notice) or none.
   Fix: a digit row is the parent of the same digits plus one or two letters when it reads as a
   heading: no recorded result, a heading's shape, not an act ("2. Roll Call"; approving the
   minutes still heads the minutes). Such a header alone does not mark the agenda as laid out in
   sections, so ALL-CAPS acts ("CALL TO ORDER") stay items. Independent review found these three
   cases; each has a test.
2. **Attachments cut at 40.** 1,293 stored items sit at exactly 40; one matter has 61. The cap is
   now 200 (a runaway ceiling, not a number real matters reach).

## Seen, not fixed here

- A numbered heading whose number is a typo that is no valid number ("IIII. BUSINESS OF THE
  MEETING"): its rows keep the heading above. One stored answer.
- Kane Co IL-style rows printed "A." under "6." are stored as "6.A" (parent-prefixed) by design,
  so the printed number differs from Legistar's; not changed.
- A person's name printed as a running heading between a section name and its rows (Westchester
  Co NY "R. ..." under "Acquisition & Contract."): not changed.
- The CivicClerk outcome and the eScribe misattachment from the same re-check are separate tasks.

## Replay (old parser vs new, 555 stored Legistar answers)

355 answers chosen for letter-suffixed numbers + 200 with sub-numbered or lettered numbers.
**27 meetings change, 278 rows change section, 0 rows added, 0 other fields change** (numbers,
titles, outcomes, matter ids, sequences). **60 rows are no longer items:** numbered headings with no
matter that now head their lettered rows ("5. Agency Reports" over "5a." to "5e."), as "2." over
"2.1" always did. Attachment counts: 0 changed in the sample (none reached the old cap).

Per the brief the reshape is **not** applied while any row drops: the 65 are headings that were
wrongly stored as items, so the dry run after deploy decides.
