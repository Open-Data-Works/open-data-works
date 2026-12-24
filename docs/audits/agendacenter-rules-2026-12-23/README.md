# AgendaCenter agendas read by rules: does it reach 95%?

Counts and ids only (ruling `odw-no-private-names`); agendas, pages and reader sheets stayed outside git.
Parser `agenda-pdf/2026-12-23.2` (`core/src/agenda-pdf.ts`). No AI reader, no spend, nothing loaded.

## Result

| Check (rules frozen before the set was parsed) | Round 1: `.1`   | Round 2: `.2`, a new set |
| ---------------------------------------------- | --------------- | ------------------------ |
| Agendas accepted, of PDFs read                 | 57 of 208 (27%) | 37 of 201 (18%)          |
| Items right (number, whole title, section)     | 97 of 100       | **99 of 100**            |
| Wilson 95%                                     | 91.5-99.0%      | 94.6-99.8%               |
| Accepted agendas with no business entry missed | 41 of 57 (72%)  | **36 of 37 (97%)**       |
| Wilson 95%                                     | 59.2-81.9%      | 86.2-99.5%               |

Round 2 clears the 95% bar as a point value, for items and for whole agendas. Neither interval lies
wholly above 95%, and 37 agendas is a small set for the second figure.

Round 1 measured only the items that were returned. Reading the same agendas for what was missing
found 16 with entries left out (109 entries), one of them a list of webinar rules. Its rules were not
fit to load. That set then became tuning data, and round 2 used agendas nobody had opened.

- Sets are split by meeting source, seed 20261223. Two tuning sets (dev 248 PDFs, dev2 187), then the
  held-out set (208, round 1) and the confirming set (201, round 2).
- Two readers, blind to each other and on different models, one of them not the author's. In round 2
  both judged every item and all 37 agendas from the page images. In round 1 completeness was read by one
  reader, partly from text only, and the 16 agendas were looked at again by the author.
- A row either reader called wrong counts as wrong. The one in round 2 (138775001) is a numbered line that
  only gives the online meeting link; one reader accepted it.
- The one missed business entry in round 2 (meeting 213800) is a numbered item printed after
  "Adjournment". The rules stop at adjournment. Left as it is: the rules are frozen.
- Not counted as missed, by the rubric written before the reading: an unnumbered next meeting date (2
  agendas) and bullets under a listed entry (3 agendas, 13 bullets). Unnumbered call to order, roll call,
  pledge and adjournment lines are not read either.

`verdicts.json` has every verdict by id.

## What is refused, and why

All four sets, 889 agenda links: 148 accepted (17%).

| Outcome                                                | Links | Share |
| ------------------------------------------------------ | ----: | ----: |
| Accepted                                               |   148 |   17% |
| Numbered, but the layout leaves a doubt: refused whole |   360 |   40% |
| No numbered items                                      |   166 |   19% |
| Scan, no text                                          |   139 |   16% |
| A document list or minutes, not an agenda              |    31 |    3% |
| No PDF (too large, not a PDF, no answer)               |    45 |    5% |

| Size of place  | Accepted | of links | Share |
| -------------- | -------: | -------: | ----: |
| under 5,000    |       15 |       85 |   18% |
| 5,000-10,000   |       27 |      164 |   16% |
| 10,000-25,000  |       60 |      308 |   19% |
| 25,000-100,000 |       33 |      215 |   15% |
| over 100,000   |        2 |       23 |    9% |
| not looked up  |       11 |       94 |   12% |

Small towns do as well as larger places. The main governing body does worse than boards and committees:
28 of 249 (11%) against 120 of 640 (19%).

## What a label can say

"Items we could read from the agenda PDF by our own rules; the agenda may list more." In the check, 1 of
37 agendas missed a business entry (between 0.5% and 14% at 95% confidence) and 1 of 100 items was
wrong. Five more left out bullets under an entry or a next meeting date. Never call the items "the
agenda", and never say that an agenda we refused has no items.

Names: titles are shown as published (ruling `odw-show-and-label-2026-12-23`, #155). For whoever turns
the names screen back on: names-v3 left 4 of the 816 accepted items of both rounds showing a clearly
private person's name, and 9 borderline ones.

The public files carry these items with the `agenda_check` label `read_from_pdf` and these rates. Only a
parser version listed in `AGENDA_PDF_CHECKED_PARSERS` is published.

## Before a load

- `--pending` lists refused meetings again on the next run, so their PDFs are fetched again. Use
  `--backoff`, or first skip what this parser version already refused.
- A refusal does not withdraw items an earlier parser version loaded for the same meeting.
- After any rule change: bump the version and check fresh agendas again. All four sets are now used.

## Later the same day, on 861 more links

Two new draws, one agenda per meeting source, no source in any set above: 296 links and 565 links.
`2026-12-23.2` accepted 49 and 110 of them (17% and 19%), as in the first four sets.

**A wrong section, fixed in `2026-12-24.1`.** In 3 of those 159 agendas a line printed over the list
("CALL TO ORDER", or the agenda's own name) was shown as the section of the items below it: 34 of 1,948
items, with the right number and title. `2026-12-24.1` gives them no section. Run on all 1,645 PDFs of the
six sets, it accepts the same agendas with the same numbers and titles, and these 34 sections are the only
difference. That comparison, not a new blind check, is why it may be published; `2026-12-23.2` itself never loaded anything.

**Tried, not merged: reading entries printed without a number** (#179). On the five sets used to write
it, it accepted 210 agendas against 197 (7% more). On the 565 unseen links it gained nothing: 110 against
110, seven gained and seven lost. Two review rounds also found layouts where it dropped, cut or misplaced
an entry with no doubt raised, though its first version had read 99 of 100 randomly drawn items right in a
blind check of 56 agendas: a passing sample did not show that risk. To accept more agendas, start from what
is refused most (scans, agendas with no numbers at all), not from this.

**A packet's file list read as an agenda, refused since `2026-12-24.4`.** CivicPlus can print an outline of
a meeting's files ("1. City Council Agenda", "Documents: ...PDF"). The older rule refused it only when half
of its entries were agendas or packets. One was found in the first 204 agendas loaded (Coalville UT), and 2
in the 307 accepted from the six sets above. An outline that lists the meeting's own agenda is now refused.
On the same 1,645 PDFs those 2 are the only accepted agendas that change. Earlier refusals stand
(`AGENDA_PDF_REFUSALS_STAND`), so no PDF is downloaded again for this version.
Among the first 456 agendas loaded, a search of the titles found 4 such lists, and one real agenda (Marianna
FL) that lists its own file as an item and is refused too. `2026-12-24.4` missed one of the lists, whose
file name joins its words with underscores (Sparta NJ); `2026-12-24.5` reads an underscore as a space. On the
1,645 PDFs that changes no accepted agenda.

## The check of what was loaded (2026-12-23, 23:10 UTC)

Drawn from the 456 agendas `2026-12-24.1` had stored by then: 50 agendas at random, leaving out any used
in a set above (seed 20261223), and 100 of their 486 items at random, from 42 of the 50. All 50 PDFs,
fetched again, still gave exactly the stored items.

| Question                            | Result    | Wilson 95% |
| ----------------------------------- | --------- | ---------- |
| Item right (number, title, section) | 99 of 100 | 94.6-99.8% |
| Agenda missed no item of business   | 48 of 50  | 86.5-98.9% |

- Two readers on different models, blind to each other, called all 100 items right. Both also passed the
  one item from a packet's file list (meeting 150449), which is not an agenda item; the author counted that
  item wrong and that agenda incomplete.
- The other incomplete agenda (243809) has an executive session printed after an adjournment, where the
  rules stop.
- Because the readers found nothing, they were tested: two new readers got 40 of the rows with 11 errors
  planted (3 sections removed, 3 wrong sections, 3 cut titles, 2 joined titles) and were not told. Each
  found all 11 and flagged no other row.
- Not counted as missed: 11 unnumbered procedural lines and 5 to 7 bullets under a listed entry.
- The first draw of 100 items came from only 35 agendas, so it was replaced before anyone read it.

`live-check.json` has the verdicts by id.

## Two more layouts, tried and not published (2026-12-24)

Two additions to `2026-12-24.5`, each checked blind on agendas it had newly accepted and nobody had opened:
1,118 fresh PDFs (one per site, no site used for tuning) plus the never-opened ones already held. Two readers
on different models, blind to each other; seed 20261224. `layouts-check.json` has the verdicts by id.
Where the readers disagreed (one item, step 1), the stricter verdict counts. The agendas in the file are
numbered for this check only.

| Step                                                  | Newly read, of the fresh refusals | Items right            | Agendas missing no business |
| ----------------------------------------------------- | --------------------------------- | ---------------------- | --------------------------- |
| 1. `.6`: numbered agendas one small detail refused    | 20 of 705                         | 96 of 100 (90.2-98.4%) | 25 of 28 (72.8-96.3%)       |
| 2. `.7`: entries printed without numbers, on top of 1 | 23 of 685                         | 95 of 100 (88.8-97.8%) | 35 of 36 (85.8-99.5%)       |

Neither changed or lost an agenda `.5` reads among the 1,118. Neither version is in `AGENDA_PDF_CHECKED_PARSERS`.

- **Step 1 failed** the 95% on agendas. Two of the three misses are a numbered heading with nothing under it
  ("BUSINESS ITEMS"), which the reader drops in the published version too; the third is an entry numbered "i."
  printed before item 1.
- **Step 2 passed on the line only**, and it contains step 1. Its five wrong items come from two agendas: a
  file link taken as the section, and "6A." left in the title. A third agenda, outside the item sample, has
  blank "Motion", "2nd" and "Vote" lines read as items. In all, 12 of its 399 items are known to be wrong.
- Together they read 43 of 705 (6%) of the agendas refused for layout or missing numbers.
