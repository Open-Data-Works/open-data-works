# Meetings page-v16: an exact date at the document gate — 2026-12-05

Follow-up to the document-gate 300-row check (`meetings-selfhosted-page-v14-docgate-300-2026-12-05.md`,
288/292 = 98.6%, 4 wrong). Machine-readable: `meetings-page-v16-exact-date-gate-2026-12-05.json`.

## What changed

- **Gate (core `classifyDocText`):** a document fits only when it names the row's own date. The
  one-day slack is gone; a document whose head names only the day before or after contradicts
  (`other_date`). This applies on deploy, with no re-extract: verdicts are computed when the api
  is read.
- **Extractor page-v16 (core `extractPageMeetings`):** a date after "amended" or "revised" in link
  text dates the link only when nothing else does; a link text ending in a kind in parentheses
  ("(Agenda)") is that kind. This applies only after a page-v16 re-extract.

## What it costs

Measured on all 6,380 page-v15 rows whose agenda or minutes document has a stored answer (read-only
from D1; the same computation reproduces the deployed api's page-v15 count exactly).

|               |      Rows | Governments | Population |
| ------------- | --------: | ----------: | ---------: |
| page-v15 gate |     4,011 |       1,443 | 20,115,190 |
| Exact date    | **3,990** |   **1,439** | 20,104,401 |

21 rows lose publication; none gain. Judged from each document's stored first page:

| Judgement                                                               | Rows |
| ----------------------------------------------------------------------- | ---: |
| Row date wrong: the document names the adjacent day                     |   18 |
| Unclear: the document's own date is wrong or the two documents disagree |    2 |
| Correct row lost (the text layer splits the year: "JUNE 08 , 202 2")    |    1 |

The 18 include six Port Clinton OH minutes (files and documents name a Tuesday, rows the
Wednesday), Cambridge Springs PA and Wysox PA rows on a Sunday, and a Boaz WI row a day early.

## The four wrong rows of the 300-row check, re-judged

| Row                           | Cause     | After this change                                                                                   |
| ----------------------------- | --------- | --------------------------------------------------------------------------------------------------- |
| Union City PA, 2026-10-26     | extractor | Fixed in page-v16 (the link fills the agenda slot); needs a re-extract. The gate still passes it.   |
| Hiram GA, 2023-04-24          | extractor | Fixed in page-v16 (no row: the file names two dates); needs a re-extract. The gate still passes it. |
| Cressona PA, 2025-10-07       | site      | Not caught: the "Agenda" link serves the same meeting's minutes. Needs a document-kind check.       |
| Wysox Township PA, 2025-09-28 | site      | Caught on deploy: the minutes read September 29; the row is withheld.                               |

Hiram's agenda names April 24 itself ("Amended April 24, 2023", and the clerk's signing date), so no
date rule at the gate catches it without also withholding correct rows: "Agenda – Revised Monday,
September 8, 2025" (Jackson Center OH) and "Minutes Amended August 15, 2022" (Lake Bronson MN) name
their own meetings. Treating those as revision dates cost three correct rows in a trial run and was
dropped.

No document was read, nothing was re-extracted and nothing was published.

## Follow-up: minutes linked as the agenda (`other_kind`)

Cressona PA's error: a document under an agenda link that reads as minutes now contradicts
(core `classifyDocText` with the link's kind; reason `other_kind`). It needs two kinds of minutes
language in the head ("Called to order by", "A motion was made", "seconded by", "Present were",
"adjourned at"), none followed by a form's blank (`____`), and no "agenda" anywhere in the head.
Agenda wording ("Meeting Called to Order", "Roll Call - Present:") counts for nothing. Minutes
under a minutes link are not judged by kind: many minutes keep the agenda's headings.

Same 6,380 rows, on top of the exact-date gate: publishable 3,990 → **3,989** rows (Cressona's
October 7, 2025 row only); 1,439 governments and 20,104,401 people unchanged. A first, looser
version also withheld Central Lake MI and Briar Creek PA (both minutes) and Marcus Hook PA (a
script with blanks); the independent review showed it would flag real agendas ("Meeting Called
to Order ... Roll Call - Present:", forms under a letterhead), so it was tightened to this.
