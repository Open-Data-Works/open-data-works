# Legistar headings, part 4: replay (tasks/odw-v-legistar-check-3)

Counts and ids only (ruling `odw-no-private-names`). Item text and agendas stayed outside git.

The 2026-12-22 check judged 118 rows and failed 21 (audit note and benchmark in #80).
This change settles the 14 that a rule can settle. **It was written against that sample, so the
sample says nothing about accuracy after the change.** Only a fresh draw, after deploy and reshape,
can.

## What changed in the parser

`core/src/agenda-items.ts`, test-first, synthetic fixtures.

| Rows           | Rule                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 459869         | an unnumbered heading that records a vote heads its items when it prints their span, or its name says it holds several |
| 917817         | where a dash marks the agenda's headings, a voted dash row in capitals is one too, unless it names an act              |
| 460271         | "SEC. 4." marks a section; a start time may follow a section's name                                                    |
| 571576         | an undecided "Approval of ..." right over a lettered file that restarts heads it                                       |
| 557502         | sections and items both numbered 1, 2, 3, only when the whole agenda fits                                              |
| 683199         | a voted consent heading over letter-suffixed items heads them and stays an item                                        |
| 487617, 482308 | a district's row heads its items when the first one is printed right under another heading                             |
| 1100059        | a surname that a committee's heading names as its chair heads nothing                                                  |
| 859365         | "AGENDA" as the first line printed is the document's title                                                             |
| 611242         | a row numbered "Non Agenda" has no section                                                                             |
| 159380, 916733 | numbered lines on how to attend or comment are not items                                                               |
| 865798         | an empty "Tabled items" heading is not an item                                                                         |

One older test changed: the Oklahoma Co fixture's item 16. now reads its own district, the layout
both blind readers failed in the check.

## Replay: old vs new on stored answers

`scripts/agenda-items-replay.mjs`, main at eb0d205 vs this branch, 2,152 stored answers from 140
clients. The check's own meetings were left out.

| Answers | Unreadable | New build fails | Meetings changed | Rows changed | Section | Number | Title, outcome, attachments | Rows dropped | Rows added |
| ------: | ---------: | --------------: | ---------------: | -----------: | ------: | -----: | --------------------------: | -----------: | ---------: |
|   2,152 |          0 |               0 |               66 |          210 |     210 |     13 |                           0 |           51 |          0 |

- **Section, 182 rows (82 gained one, 100 moved).** One case per meeting and change, 75 in all, went
  to a reader who saw the two readings in random order and not which was new. The new reading was
  right in 74. The other is 151356 (Castle Rock, "COUNCIL COMMENTS" over an appointments item): the
  layout of 917817, where the check's readers also split. The rule was kept.
- **Section, 28 rows lost.** All are the title "AGENDA" as the first line (Maui, Cincinnati) and now
  read as no section. These came after the blind reading; the evidence is the rule itself and 859365.
- **Dropped, 51 rows.** All were read, and none carries a matter: 44 are attendance lines (Napa) and 7
  are an approval row over the file it approves (Waukesha, lsmo).

**Rules the replay does not test:** sections and items numbered alike, chairs' surnames, "Non Agenda"
and "Tabled items" change nothing in these answers. They rest on their tests and on the one checked
row each.

## Tried and not kept

- Any voted row in capitals as a heading: wrong on Duluth ("PUBLIC COMMENTS") and Orland Park.
- No section under "AGENDA" printed after other rows (El Paso, Washoe, Hampton): it may be a section.
- Giving a minutes copy its agenda item's section (486127): existing tests say "no section" on
  purpose. Blind readers have marked it wrong in four checks (902942, 86163, 902540, 486127), so
  that choice is worth another look.

An independent review ran twice. The first pass found two rules that could drop real items (a place
name after an item with no file; "Use Permit ..." with a contact) and four weaker spots. The second
found variants of four of them. Every input it reported is now a test or parses as before. None of
these shapes is in the replayed answers, so the replay did not show them.

## Before the stored rows change

Merge, deploy, then `agenda-items-reshape.mjs` with `--keep-dropped` and a judged `--gate`. With
`--keep-dropped` the attendance lines already stored stay live.
