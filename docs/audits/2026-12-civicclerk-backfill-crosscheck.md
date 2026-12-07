# CivicClerk backfill cross-check (Jan–Sep 2026), 2026-12-03/04

The CivicClerk Jan–Sep 2026 backfill added 25,424 meetings and 251,501 items. This run put every
one of those meetings with live items and a published agenda through the existing PDF
cross-check (`scripts/agenda-crosscheck.mjs`, `core/src/agenda-crosscheck.ts`), so only items
whose tree matches the published agenda pass the publishing gate (`agendaItemPublishableSql`).
No code change. Nothing published.

## How it ran

- 25,423 pending meetings in 379 tenants (one host each, `<tenant>.api.civicclerk.com`).
- Driven per tenant (`--tenant T --hosts 1`), 6 tenants at a time, so each host had one client at
  a time. `check-fetch.mjs` read robots.txt first and waited at least 2 s per host.
- Three chunks, each under 2 h of launches (79, 88 and 27 + 41 min; the third was cut by a container
  restart and resumed). Resumable: the pending list skips meetings that already have a verdict for their tree.
- 0 walls, 0 robots refusals, 0 unanswered requests.
- PDFs stored raw in R2 (`sources/agenda_pdf_civicclerk/`) with `source_snapshots` rows.

## Verdicts (latest verdict per meeting, Jan–Sep 2026, read from D1 after the run)

| Verdict            |                                      Meetings |
| ------------------ | --------------------------------------------: |
| match              |                                        16,475 |
| mismatch           |                                         8,071 |
| unreadable         |                                           528 |
| fetch failed       | 254 (253 `too_large` over 10 MB, 1 not a PDF) |
| stale              |                                             0 |
| **total in scope** |                                    **25,328** |

In-scope meetings fell from 25,424 to 25,328 because the #316 re-shape superseded every live item
of some meetings (template headings, agenda pointers). 8 December meetings are pending. They are
outside this task.

## Publishable CivicClerk items

|                       |                Before |                  After |
| --------------------- | --------------------: | ---------------------: |
| Jan–Sep 2026 meetings |     0 of 251,118 live |    **140,108** (55.8%) |
| Older meetings        |                35,560 |                 35,559 |
| **All CivicClerk**    | **35,560** of 316,319 | **175,667** of 315,796 |

## Hand check: 10 flips

A seeded sample of 10 meetings that newly matched (`(flow_runs.id * 2654435761) % 1000003`). We
re-fetched each agenda PDF through `check-fetch.mjs` and read it against the live tree.

| Meeting | Tenant         | Items | Stored items vs PDF                                                                                 |
| ------- | -------------- | ----: | --------------------------------------------------------------------------------------------------- |
| 1001    | carpinteriaca  |    16 | all 16 right                                                                                        |
| 36080   | clarksvilletn  |    18 | all 18 right (3.A–5.E, i/ii sub-items)                                                              |
| 75606   | burlingtonvt   |     3 | 3 right; **topics 3–9 printed with no sub-item are not items**                                      |
| 87827   | warrencountyva |     5 | all 5 right (A–E)                                                                                   |
| 132729  | adaok          |    15 | 15 right; **"5. Discussion of and action on appointment to fill vacancy in Ward 1" is not an item** |
| 139934  | longwoodfl     |     8 | all 8 right                                                                                         |
| 299020  | larimercoco    |     6 | all 6 right (numbering restarts per section; matched)                                               |
| 387963  | jamescitycova  |     2 | both right                                                                                          |
| 389369  | brooklinema    |     9 | all 9 right                                                                                         |
| 394464  | crowleytx      |     1 | right                                                                                               |

**Result: 10/10 meetings have every stored item correct (number and title). 2/10 trees are
incomplete.** A numbered top-level agenda topic with no sub-items is a CivicClerk section, not an
item. The coverage rule lets it through, so a "match" proves the stored items are right. It does
not prove every printed topic is an item.

## Mismatch breakdown (8,164 latest-mismatch rows from this run)

- **0 of the tree found in the PDF: 2,624.**
  - 1,361: **template trees**. The same missing titles appear in at least 3 of the tenant's
    meetings: clallamcowa 150, clarksvilletn 80, wycokck 68, sanjuancowa 65, watertownma 65.
  - 87: **template blanks** ("\_\_\_\_", "will be held on"): watertownma 18, jacksonmi 14,
    baycitytx 10.
  - 523: every miss is a number and the PDF prints no number the tree lacks. These are likely
    PDFs that print unnumbered or differently numbered lists (burlingtonvt 44, monroenc 28,
    oxnardca 26).
  - 653: other. These are likely the wrong document (a packet, notice or other body's agenda) or
    a layout pdftotext breaks (fayettevillear 46, wauseonoh 33, burlingtonvt 32).
- **Numbering that restarts per section** (the same number missing more than once): 152
  (fayettevillear 45, whitehalloh 18, brecksvilleoh 16, moraineoh 16).
- At most 2 misses and no extra PDF numbers: 3,468. These are near-misses worth a sample.
- Only extra PDF numbers (every tree item found): 394.
- Rows of the kind #316 removes (pointer rows, blanks, short unnumbered headings) explain all the
  misses of only about 8% of mismatches (measured on chunk 1).

The template, wrong-document and blank-row counts are heuristics read from `flow_runs.detail`,
not from the PDFs.

## Proposed follow-ups

1. Template trees: mark a tree whose titles repeat across the tenant's meetings and match nothing
   in the PDF as `template`. Do not publish it and do not count it as a parser defect.
2. Restarting numbers: match an item by section plus number, so "New Business 1" and "Upcoming 1"
   are told apart (Larimer already passes; Fayetteville does not).
3. 0-of-tree "other" (653): read a seeded 30 to split wrong document from layout.
4. Near-misses (3,468 with ≤ 2 misses): read a seeded 30. If most are a title wording drift, one
   matcher loosening, with a negative test, could flip many.
5. Section-only topics: decide whether a numbered CivicClerk section with no item (Ada's
   appointment) should be stored as an item, or flagged so "match" means complete.
6. 253 `too_large` PDFs (agenda packets over 10 MB): read only the first pages, or raise the cap
   for agenda-only files.
