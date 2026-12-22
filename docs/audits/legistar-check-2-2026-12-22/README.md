# Legistar agenda items: fresh check after headings part 4 and the reshape

Counts and ids only (ruling `odw-no-private-names`). Item text, agendas and reader sheets stayed
outside git. Benchmark: `docs/benchmarks/agenda-items-legistar-recheck-2026-12-22-2.json`.

## Result

| Drawn | Judged | Correct | Rate  | Wilson 95% |
| ----: | -----: | ------: | ----- | ---------- |
|   120 |    120 |     105 | 87.5% | 80.4–92.3  |

**It does not clear the 95% bar**, and the whole interval is below it. By the chief's ruling of
2026-12-22 this number is published and no more heading rules are added.

The check before it scored 97 of 118 (82.2%, 74.3–88.1). The intervals overlap, so the two samples do
not prove a gain. On this sample the parser from before #81 reads 4 rows differently (584348, 580561,
458541, 743017): it left all four sections empty. Today's section is right in all four, and
none of the 15 failures comes from the rules added since.

## The sample

`check-harness.mjs` draw over live Legistar rows after the reshape finished at 19:15 UTC, seed 20261229,
n 120, 118 meetings, 71 clients. Left out: 619 ids from earlier checks. The rows judged in the reshape
gates (208) and for #91 were compared with the draw afterwards: none was in it. Every agenda was
fetched, none refused.

## What is wrong, by cause

| Cause                                                           | Rows | agenda_item_id         |
| --------------------------------------------------------------- | ---: | ---------------------- |
| A heading with nothing of its own to decide, kept as an item    |    3 | 89819, 182446, 753449  |
| The same, already dropped by the parser but kept in the table   |    1 | 667410                 |
| A line that is not business ("None", a web address, a document) |    3 | 77792, 136290, 1123416 |
| A lead-in line or a note read as the heading                    |    2 | 492570, 1113391        |
| A heading not read, so the section is empty                     |    2 | 528702, 628735         |
| The board recessed as another district; the consent list ended  |    1 | 89371                  |
| Only the parent of a subheading stored                          |    1 | 73636                  |
| A minutes copy without its agenda item's number                 |    1 | 584348                 |
| Old copy: read 6 days before the meeting, reordered since       |    1 | 1060832                |

By field: not an item 7, section 7, number 1. No title, outcome or attachment was wrong.

Two need no new rule. Today's parser reads 1060832 rightly from the live answer, so the next re-read
fixes it. 667410 is live only because the reshape ran with `--keep-dropped`. With both settled the
sample would score 107 of 120 (89.2%), still below the bar.

## How the readings went

- Two readers on different models, blind to each other, judged all 120 and agreed on 115.
- The session that wrote the rules and ran this check read the 18 rows either reader failed or
  questioned, against the city's whole agenda. It passed three: 67487 (an executive session, one
  reader unsure), 839765 (taken from committee with a Pass, one reader unsure) and 743017 (both readers
  could not judge it, because their packet left out the agenda row it copies). **Counting all three wrong
  gives 102 of 120 (85.0%).**
- Three failures are judgement calls: 1123416 and 628735 (both readers unsure) and 584348 (the minutes
  row prints no number itself). Counting all three right gives 108 of 120 (90.0%).
- It also looked over the headings above the 102 rows both readers passed. None changed.
- One line was added to the written rubric before the reading: a numbered opening act heads the rows
  numbered under it. Earlier checks counted that right without saying so.

## What an AI reader would need

Nothing was run. A reader under `.claude/rules/ai-readers.md` would read the agenda's rows as numbered
lines and, for each item, cite the line of its heading.

- **Sections alone are not enough.** If every section failure here were fixed, the sample would score
  112 of 120 (93.3%). It must also say which rows are headings or notices, not items.
- **That needs a ruling.** Rule 2 allows copied values only, and "this row is not an item" is a
  judgement. It could be made checkable: a row is a heading only when another item cites it, or when
  the row is cited as empty. The chief would have to extend the rule first.
- **It must not break right rows.** Where the reader and the parser agree, the value is `agreed`. Where
  they differ, it is `grounded` and stays unpublished until its own hand check passes (95% on at least
  60 judged values).
- **It needs building:** a reader module with tests, an admin route, a live probe of at most 5 agendas,
  then a blind check on fresh meetings.

Cost, an estimate from list prices and this sample's agendas (about 1,900 tokens in and 400 to 800 out
per meeting, both assumed from text length):

| Step                                                       | Estimate       |
| ---------------------------------------------------------- | -------------- |
| One meeting                                                | $0.0015–0.0025 |
| Probe and hand check (about 150 meetings)                  | under $1       |
| All 20,564 Legistar meetings with stored items, once       | $30–50         |
| New meetings (about 1,900 in the last 30 days), read twice | $6–10 a month  |

Run card: 120 rows, 0 settled by rule, 120 read, 18 third readings, about 1,346,000 reader tokens.
