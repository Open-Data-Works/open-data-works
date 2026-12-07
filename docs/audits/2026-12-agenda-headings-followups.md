# Agenda item headings: Fort Lauderdale, City of Orange; CivicClerk mismatch triage, 2026-12-06

Follow-up to `2026-12-agenda-lettered-lines.md` (Desk task `odw-agenda-headings-followups`). Code
in `core/src/agenda-items.ts` (`sectionsByNumber`), test-first in
`core/src/__tests__/agenda-items.test.ts` (blocks "section rows numbered with a word" and "two
sessions in one event that share numbers"). Nothing published, no migration, no vendor traffic:
every figure was read from our own stored answers and PDFs through the api
(`/admin/agenda-items/snapshot/:id`, `/receipts/snapshot/:id`) and from D1.

## 1. Fort Lauderdale FL: section rows numbered with a word

Fort Lauderdale numbers its section rows `PRES`, `OSR`, `OFR`, `BGT`, `BUS` over `PRES-1`,
`OSR-1`, ... `isItemNumber` reads only one or two bare capitals as a number (Dallas's `M`, `AA`),
so those rows headed nothing. Their items fell to the running heading above: `PRES-1` under
"Approval of MINUTES and Agenda", `OSR-1` and `OFR-1` under "CONSENT AGENDA", `BGT-n` under
"RESOLUTIONS CONTINUED" or nothing.

Fix: in a Legistar answer, a row with no matter numbered with a bare word of 3 to 8 letters heads
the rows numbered `<word>-<n>` or `<word>.<n>`. `isItemNumber` is unchanged (a word alone is still
no item, and no item changes number); eScribe does not use the rule.

## 2. City of Orange CA: two sessions in one event share numbers

City of Orange prints a 5:00 PM closed session and a 6:00 PM regular session in one event, both
numbered `1.` to `5.`. `sectionsByNumber` took the first header with the item's stem in the
answer's JSON order, so the regular session's consent items `3.1`–`3.11` sat under the closed
session's "3. RECESS TO CLOSED SESSION", `4.1` under "CLOSED SESSION REPORT", `5.1` under
"ADJOURNMENT".

Fix: of the headers that share the stem, the item's is the nearest one printed above it (agenda
sequence). With none above it, or no sequence (the minutes' rows), the old choice stands.

Tried and dropped: keep the first of headers repeated back to back with nothing of their level
between, to leave Brazoria Co TX's "H. CONSENT" over its department rows ("H. County Clerk",
"H. Engineer" over `H.1`–`H.36`). Ann Arbor MI prints "DC Unfinished Business - Council:" then
"DC New Business - Council:" the same way, and that rule put `DC-2`–`DC-4` (new business) under
"Unfinished". The old code's "first" was the JSON order, which already differed between the two
tenants. The nearest heading is the one consistent rule, and it matches the Coral Gables fix (the
nearer subheading over the lettered section). **Chief ruling (2026-12-06): consent membership must not be lost.** Items carry no consent
field of their own, so a subheading printed under a consent heading with its number keeps the
consent heading in the section: Brazoria's "H. Engineer" items read "CONSENT — Engineer", and
Olympia's "4. FIRST READINGS (Ordinances)" under "4. CONSENT CALENDAR" reads "CONSENT CALENDAR —
FIRST READINGS (Ordinances)". Only within one run of the number: an earlier session's consent
heading, with other numbers printed between, is no later heading's parent (City of Orange).

## Replay (old vs new parser, stored answers)

1,407 stored Legistar answers: all 535 meetings with a word-prefixed number or from City of
Orange, plus a seeded sample of 900 meetings (28 overlap). **66 meetings change, 687 rows change
section; 0 rows dropped, 0 added, no other field changes** (ids, numbers, titles, outcomes, votes
the same).

| Tenant                        | Rows | What moves                                                                                                                                                                 |
| ----------------------------- | ---: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| cityoforange (16 meetings)    |  278 | consent 3.x to "CONSENT CALENDAR"; regular 1.x to "OPENING/CALL TO ORDER"; 4.x/5.x to "REPORTS FROM ..."                                                                   |
| fortlauderdale (25)           |  174 | `PRES` to "PRESENTATIONS", `OSR`/`OFR` to "ORDINANCE SECOND/FIRST READING", `BGT` to "FIRST/SECOND BUDGET HEARING" / "BUDGET ITEMS", `BUS` to "OLD/NEW BUSINESS"           |
| brazoriacountytx (3)          |  166 | consent and discussion items to their department subheading (see above)                                                                                                    |
| a2gov (18)                    |   63 | `INT-1` to "INTRODUCTIONS"; `DC-n` to the "DC" heading printed above each                                                                                                  |
| olympia, sanjose, alameda (4) |    5 | Olympia first/second readings under their own heading; San José 10.2 under "Land Use - Regular Agenda"; Alameda's closed-session 3-A under "ADJOURNMENT TO CLOSED SESSION" |

Every tenant's moves were checked by hand against the printed row order of one or more answers;
each lands under the heading printed nearest above it. The exact field count comes from the
post-deploy `agenda-items-reshape.mjs` dry run (below).

## Reshape plan (after deploy)

`ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-reshape.mjs --platform
legistar` (dry run), report meetings/rows changed and rows dropped; `--apply` only if 0 dropped.
Legistar only: CivicClerk and eScribe parsing is unchanged.

## 3. The 77 CivicClerk cross-check mismatches

The 77 `mismatch` verdicts from the 2026-12-05 re-run on reshaped CivicClerk meetings. A sample of
20 (seeded order of meeting id) was read against its stored agenda PDF (`pdftotext -layout`).

| Cause                                                                                                                                             | Sample | Whose        | Tenants (of the 77)                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -----: | ------------ | -------------------------------------- |
| Tree holds items the published PDF does not (added at or after the meeting: motions, recess, executive-session steps), numbers shifted after them |      7 | source       | Hancock Co MS (20), Burton MI          |
| Tree wording or numbering differs from the PDF ("Gibson IV", "Tuesday,", one-off numbering, a minutes note row)                                   |      3 | source       | Green Bay WI, Richfield MN, Red Oak TX |
| PDF text layer misreads ("287(9)" for 287(g), "lnterlocal", "11 .")                                                                               |      1 | source (PDF) | Erath Co TX                            |
| Tree title holds an unrendered platform token `[AGENDA_OFFICIAL_BODY]` (PDF: "City Council")                                                      |      4 | ours to fix  | Clovis CA (all 10)                     |
| Tree nests the items under an unnumbered notice row: we compose `4.A.A`, the PDF prints `4.` / `A.`                                               |      3 | ours to fix  | Prescott AZ (11)                       |
| Tree prefixes a section number the PDF does not print (`5.1`; PDF `1.` under an unnumbered heading)                                               |      1 | ours to fix  | Shady Shores TX (6)                    |
| Item number printed after text on the same line ("551.0411. 1. Pledge of Allegiance.")                                                            |      1 | ours to fix  | Erath Co TX                            |

**Sample: 9 of 20 (45%) are ours** (the cross-check's number and title reading, not the item
parser: no item is wrong in the tree), **11 of 20 (55%) are the source** (the tree is not the
agenda that was published). By tenant, the four "ours" causes account for about 28 of the 77
(Clovis 10, Prescott 11, Shady Shores 6, part of Erath); Hancock Co MS alone is 20 of the source
side. A source mismatch is the gate doing its job (the tree is not the published agenda); the
"ours" causes are candidates for a matcher follow-up:

1. Read `[AGENDA_OFFICIAL_BODY]` in a CivicClerk title as a wildcard in the match (and render or
   strip it in published titles).
2. Accept a printed number that is the tree number's last part under its printed parent (Prescott
   `4.` / `A.`, Shady Shores `1.` under an unnumbered heading).
3. Find an outline number that follows other text on the same PDF line.

Each needs its own dry run on the stored PDFs (no vendor traffic) before a gate change.

## Independent review

An Opus reviewer found no regressions on the stored fixtures and four edge cases, all fixed
test-first (block "word headings and repeated numbers: review cases"): a word heading after a
digit heading lost to `restartSections`; a minutes row with no sequence still took the first of
repeated headers (it now takes its matter's agenda row's place); a numbered "CONTINUED" heading
or a voted motion row could become the nearest heading; the word pass took any title (now only a
heading's shape, never a decided row). Left as it was: in that mixed digit/word case the item's
number is still prefixed by the digit heading (`5.PRES-1`), an older behaviour no stored answer
in the replay shows.

## Post-merge dry run and the decided-heading fix

The Legistar reshape dry run on deployed #372 (e17c941): 28,461 answers scanned, **139 meetings,
1,906 rows changed, 0 dropped**: more than the replay's 66 / 687, which covered 1,407 answers.
The extra meetings are the same patterns in governments the replay sampled lightly (Alameda's
closed and regular sessions, Olympia, San José) plus two it never saw: Mountain View CA (study
and regular sessions both numbered "3.", correct) and North Richland Hills TX, which was
**wrong**: its regular meeting's "B. CONSIDER APPROVAL OF CONSENT AGENDA ITEMS" records the
consent vote, and the review fix that lets a decided heading go on with the one above it reached
past the session boundary to the work session's "B. FUTURE AGENDA ITEMS". Not applied.

Fix (test-first): a decided or "CONTINUED" heading goes on with the heading above it only within
the same run of its number; across another number of its level it stands. Replay, merged → fix:
1 meeting, 2 rows (North Richland Hills back under its consent heading), nothing else; pre-#372 →
fix on the same answers: 67 meetings, 688 rows, 0 dropped (North Richland Hills 295037's "B.1" now
under its own "B. MINUTES", was the work session's "B.").
