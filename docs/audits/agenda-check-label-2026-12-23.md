# Agenda items without a full match: are they real? 2026-12-23

The public files held back a CivicClerk item unless every item of its meeting matched the published
agenda PDF. This check asks whether the items held back are real, before they are published with an
`agenda_check` label. Counts and ids only; titles stay outside git.

## How many

All 341,887 current CivicClerk items on 2026-12-23, counted in the live table by meeting and latest
comparison. The first three are published with their label, the last stays out.

| Label             |   Items | From                                                                                |
| ----------------- | ------: | ----------------------------------------------------------------------------------- |
| `matched`         | 240,227 | 189,624 in meetings that match as a whole; 50,603 found in meetings that do not     |
| `not_matched`     |  30,391 | 13,484 not found; 16,907 in meetings whose comparison names only some of its misses |
| `not_checked`     |  62,069 | 38,579 never compared; 16,784 changed since; 6,706 with a scan                      |
| unedited template |   9,200 |                                                                                     |

`not_checked` also covers PDFs too large to read. The 13,484 is the comparison's own count of items
not found.

## Are they on the agenda

160 items held back, drawn by sha256 of `20261223:<meeting>:<position>` from a seeded sample of 2,759
meetings: 100 from meetings that did not match, 60 not checked. A reader saw each title and the
agenda, not our label or number. 20 titles with one digit changed were mixed in; all 20 were caught.
All 160 are in the platform's stored answer with the same number and title.

| Label the item gets             | On the printed agenda | 95% range     |
| ------------------------------- | --------------------: | ------------- |
| `matched` (held back until now) |              68 of 68 | 94.7 to 100%  |
| `not_matched`                   |              29 of 32 | 75.8 to 96.8% |
| `not_checked`                   |              59 of 60 | 91.1 to 99.7% |

The items share 60 and 46 meetings, so the true ranges are a little wider. "On the agenda" counts the
same business in other words (2, 6 and 1 items).

Not on the agenda: meetings 81711, 103809 (its agenda is a cancellation notice), 44584 and 4015.

## Why a meeting does not match

One item off fails the meeting. Of 129 sampled meetings that did not match, 48 had one or two items
off and 27 had none found. No comparison ran after 2026-12-06. About 3% of compared items sit in
unedited templates, which only the comparison can find.
