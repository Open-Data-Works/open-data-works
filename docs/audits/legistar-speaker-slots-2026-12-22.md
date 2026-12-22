# Legistar: a slot for speakers heads no other business

Counts and ids only (ruling `odw-no-private-names`). Item text stayed outside git.

The chief's gate of the full reshape failed on 2026-12-22. Of 30 sampled rows that gained a section,
27 were right (90%, bar 95%), so nothing was applied. Two of the three wrong rows took a public or
council comment heading that only came before them. The third missed a line that opens a list. Two
were minutes copies repeating the wrong section of their own agenda item.

## The rules

`runningHeadings` in `core/src/agenda-items.ts`:

- **A slot for speakers** (`SPEAKER_SLOT_RE`: public, citizen, council, board or commission comments,
  open forum, public appearances, an applicant's presentation) heads only what is said there. The
  item is, for example, the comment period itself, a speaker, or letters received (`isSpeakerItem`,
  read from the matter type and the start of the title).
- **Other business after a slot** takes the heading printed right above the slot, if that names a part
  of the agenda that holds items (agenda, calendar, hearings, business, work session) and no item came
  in between. Otherwise it has no section. An empty "PRESENTATIONS" above a slot takes nothing.
- **A slot printed three times or more**, or an applicant's step, belongs to each item. The heading
  above goes on past it (Seminole Co FL's public hearings).
- **A list line** whose number is a bare mark, "... the following ...:", heads the numbers after it
  (Galveston Co TX). A sentence is a notice and heads nothing.

An officer's comments (Milwaukee Co's county executive) and names that join comments to something else
stay sections. So does a numbered heading over items numbered under it ("2." over "2.a"): the agenda's
own numbering says so. No stored answer read here has other business under a numbered comment heading.

## Replay

main at a4ea2c5 vs this change, 3,275 stored answers read before the re-read of 2026-12-22 began: 2,383
drawn earlier, the three gate meetings, and nearly 900 more from nine clients where the first replay
found changes.

- 612 rows in 132 meetings and 8 clients change section; 21 are minutes copies. No row is added or
  dropped, and no other field changes.
- 310 of the 612 now have no section, and 302 have another one.
- All three gate errors are fixed: 298362 item 1 and the copy in 294586 have no section, and 290419
  item \*49 has the list line.

## Blind readers

Two readers on another model saw the agenda only, not which answer was new.

**Changed rows.** 100 rows, seed 20261230, at most 6 per client and kind of change, so rare changes
weigh more than in the 612:

| Section              | Rows | Right | Wrong | Unsure |
| -------------------- | ---: | ----: | ----: | -----: |
| Old                  |  100 |     2 |    98 |      0 |
| New, a section named |   40 |    39 |     0 |      1 |
| New, no section      |   60 |    35 |    19 |      6 |
| New, all             |  100 |    74 |    19 |      7 |

No named section was wrong. The 19 are missing sections: the agenda prints a real heading that the
parser does not read, such as Castle Rock's timed rows ("5:05 P.M.", "MINUTES OF THE REGULAR MEETING").
Two of them (Seminole Co, 149004 item 23 and 29080 item 36) were fixed afterwards and now take the
heading the readers named. One row got worse: a Castle Rock youth presentation under "PUBLIC COMMENTS"
(151405 item 3) lost a section the reader called right.

**Minutes copies with a section, judged on the section itself.** 75 of 750, one per meeting, at most 4
per client: 74 right, 1 wrong (98.7%, Wilson 92.8–99.8). The wrong one (273305) prints its consent
number in the minutes but was taken up under another heading. No copy in this sample changed afterwards.

## Not fixed

- The missing headings above. Reading them is a new rule, and this was the last round of rules.
- A slot printed exactly twice, after two items: the second item has no section (149096 item 13).
