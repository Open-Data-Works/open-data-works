# Legistar agenda items: accuracy re-check, 2026-12-21

Desk task `odw-v-legistar-sections`. The 2026-12-14 re-check put Legistar agenda items at 52/60.
The section fix and the attachment cap it asked for were merged as #13 and the Legistar reshape was
applied on 2026-12-15 (`docs/audits/2026-12-legistar-letter-suffixed-sections.md`). This check
measures where that leaves the published data, finds what is still wrong, and fixes the one cause
that was in scope (numbers Legistar prints with a consent asterisk or with spaces).

Read-only against the data: nothing in D1 changed. Counts and ids only here; the packets the
readers saw (item titles, live agendas) and their notes stay out of git. The numbers feed
`release/v1/TRUST.md` and `/accuracy` through
`docs/benchmarks/agenda-items-legistar-recheck-2026-12-21.json`.

## Method

- **Fresh draw (seed 20261221).** Frame: live Legistar items (`superseded_at IS NULL`; every live
  Legistar item passes the publishing gate). Key `((id*48271 + 20261221) mod 2147483647) *
((id*16807 + 20261222) mod 2147483647) mod 2147483647`, ordered by key then id; the first 60, plus
  the next 2 in place of 2 whose answers were walled (403). No id was in an earlier sheet.
- **The 2026-12-14 draw (seed 20261214)** was reproduced: the same key with the old seed over the
  items live on 2026-12-14 (`first_seen_at` before and `superseded_at` null or after the check). It
  holds the three snapshots #13 named (124297, 110459, 122677), so it is the same 60.
- **Kept heading rows.** A seeded sample of 40 of the 739 rows the 2026-12-15 reshape left live
  with `--keep-dropped` (order: sha256 of `20261221:<meeting>:<vendor item>`).
- **Fetch.** Each meeting's live answer once from Legistar's web API
  (`/events/<id>/eventitems?Attachments=1`) with `scripts/check-fetch.mjs`: our user agent,
  robots.txt obeyed, at least 3 s apart; 158 requests, 156 answered, 2 walls (403, not judged).
- **Reading.** Two readers (AI assistants, blind to each other) judged all 160 rows from a packet:
  our stored values (from D1) and the live agenda in order with the stored row marked. One written
  rubric: title; number as printed, or composed from an outline that restarts under a numbered
  heading; section as the nearest heading the item sits under; outcome by the loader's rule;
  public attachment count; and whether the row is a real item. A row is right only when every
  field is right. The builder read every row either reader failed, both disagreements and the two
  rows a reader could not judge (one agenda of 1,000 rows was cut in the packet), and that third
  reading stands.
- **Consistency.** For 119 of the 120 drawn rows, today's parser run on the live answer gives
  exactly the number, section and outcome stored in D1 (the 120th is a kept heading row; today's
  parser drops all 40 sampled kept rows). So the stored data is current, and what is wrong below
  is the parser's reading, not stale data. One attachment count differs because Legistar added a
  file after our read.

## Results

Gate: 95% and at least 60 judged; "meets gate" means the Wilson 95% lower bound is at or above it.

| Draw                               | Judged | Correct (strict) | Rate  | Wilson 95% | Lenient (see below) | Against the bar |
| ---------------------------------- | -----: | ---------------: | ----- | ---------- | ------------------: | --------------- |
| Fresh, seed 20261221 (published)   |     60 |               42 | 70.0% | 57.5–80.1  |          48 (80.0%) | below bar       |
| 2026-12-14 draw on today's data    |     60 |               51 | 85.0% | 73.9–91.9  |          52 (86.7%) | below bar       |
| 2026-12-14 check as published then |     60 |               52 | 86.7% | 75.8–93.1  |                   – | below bar       |

Readers agreed on 58 of 60 verdicts on the fresh draw, 60 of 60 on the old draw and 40 of 40 on
the kept rows.

**Strict and lenient.** The rubric counts an item wrong when we file it under a subheading's
parent only ("CONSENT CALENDAR" where the agenda prints "Public Works" under it; 4 fresh rows, 1
old) and when a call-to-order heading's lettered acts are read as top-level rows (2 fresh rows).
The 2026-12-14 checker did not apply the nearest-subheading reading; the lenient column counts
those rows right. Read either way, the fresh draw is below the 2026-12-14 figure: this check is
stricter, and its draw happens to hold more of the patterns below.

## What is wrong, by kind

| Kind                                                                                              | Fresh | 12-14 draw | Whose  | Fixed here |
| ------------------------------------------------------------------------------------------------- | ----: | ---------: | ------ | ---------- |
| Running heading that another heading has closed (a notice, "CLOSED SESSIONS - Item #"…)           |     4 |          2 | parser | no         |
| Filed under the parent only, the nearer subheading missed (strict only)                           |     4 |          1 | parser | no         |
| A person's name or office label taken as the section ("Chairman …", "R. …")                       |     2 |          1 | parser | no         |
| Number hidden by a consent asterisk ("\*24.", Galveston Co TX) or spaces ("28 - A")               |     2 |          2 | parser | **yes**    |
| Lettered or numbered row not placed under its numbered heading ("A." under "3.", "1." under "A.") |     2 |          1 | parser | no         |
| Number prefixed with a heading's letter where the agenda numbers straight on ("B.15")             |     2 |          0 | parser | no         |
| Not an item: hearing-procedure steps, a heading over its lettered rows                            |     2 |          1 | parser | no         |
| Minutes-only duplicate of an agenda row (one matter, several minutes rows)                        |     0 |          1 | parser | no         |

(The fresh draw's 18 failures and the old draw's 9; one fresh row is both a person-name section
and a file added after our read, counted once by its section.)

The 2026-12-14 sheet is not kept, so its eight failures are known by kind only. In the same draw
today, the two letter-suffixed sections #13 reproduced ("3A." under "3. CONDUCT OF BUSINESS",
"2E.") and the 61-file item cut at 40 are right now. That item still fails, for another reason:
it is one of several identical minutes-only rows of one matter. Still wrong: two running headings
(an attendance notice; a heading under the typo "IIII."), a person's name, two hidden numbers, a
lettered row not under its parent, a kept heading row, and (strict only) one parent-only
section.

## Fix in this change: Legistar numbers with an asterisk or spaces

`legistarItemNumber` (core `agenda-items.ts`) reads `EventItemAgendaNumber` before
`isItemNumber`: a consent asterisk before or after the number is dropped ("\*24." → "24.", "8.\*" →
"8."; Galveston prints "ALL ITEMS MARKED WITH A SINGLE ASTERISK (\*) ARE PART OF THE CONSENT
AGENDA"), and spaces between the parts are closed up ("28 - A" → "28-A", "5. A." → "5.A."), only
when the result is an item number made of short parts ("SEC. 1." is left alone). Test-first:
`describe("legistarItemNumber")` in `agenda-items.test.ts`.

**Replay** (old parser vs new over 1,500 stored Legistar answers, a seeded sample of the answers
behind live items, read back through `/admin/agenda-items/snapshot/:id`, no vendor traffic):
**15 meetings change, 262 rows gain a number, 9 rows change section, 7 rows drop, 0 added, no
title, outcome, matter or attachment changes.** The 9 section changes are rows that now sit under
their numbered heading (Ledyard CT: "\*3."–"\*10." under "VIII." instead of the stale "WORKING
DRAFT"; "11.2\*" under "PUBLIC HEARINGS"). The 7 drops are all in one meeting whose "5. A."-style
rows now read as numbered under "5.", "6.", "7.": the agenda is then sectioned, and its empty
ALL-CAPS rows ("CALL TO ORDER", "ROLL CALL", "OLD BUSINESS", "ADJOURNMENT") become headings under
the existing rule for sectioned agendas (`looksLikeEmptySection`, 2026-12-05 audit). Per the
standing rule the reshape is therefore **not** applied as a plain reshape: after deploy, run the
dry run and apply with `--keep-dropped`, or rule on those rows first.

Seen in the replay and not changed: Roman-and-capital numbers with a hyphen ("VIII-A", "V-A", 12
rows in the sample) are still read as no number; a fix needs care with abbreviations.

## The 739 kept heading rows

All 40 sampled rows are headings, not items, on both readings (40/40; e.g. "6. Agency Reports"
directly over "6a."–"6e."). Today's parser drops all 40, and the stored rows have no result,
matter or attachment. Proposal: let a plain reshape (or the loader's next read) supersede the 739,
which is what the 2026-12-15 keep-dropped run deferred to "a later judgement".

## Proposed next tasks

1. Running headings: end a running heading at the next numbered heading of the agenda's top
   level and do not take attendance notices ("WAYS TO PARTICIPATE…", "In-Person: …") or "Item #
   n-m" range rows as headings closed by nothing (4 + 2 rows).
2. Office and person labels ("Chairman …", "Commissioner, Precinct 4", "R. …") as headings of their
   own, not names to skip (Harris Co TX, Fresno Co CA, Westchester Co NY).
3. Nearest subheading under a numbered section (the Brazoria "CONSENT — Engineer" rule, for
   unnumbered department rows under a consent section: Contra Costa, Napa, West Allis, Kane Co).
4. Numbers that run on across lettered headings ("B." then "8.", "9.") kept as printed.
5. Supersede the 739 kept rows (above) and apply this change's reshape with `--keep-dropped`.
