# Municode Meetings: are the meetings right

Counts and places only (ruling `odw-no-private-names`). Pages, documents and reader sheets stayed
outside git. Checked on 2026-12-23, before anything from this platform was loaded: 68 meetings, four
from each of 17 places, drawn at random with a seed from a dry read of the listings.

## Result

65 of 68 meetings had nothing wrong: 95.6% (Wilson 95%: 87.8-98.5%). That passes the 95% bar as a
point value, but only narrowly.

| Field              | Right | Judged | Share |
| ------------------ | ----: | -----: | ----: |
| Right government   |    68 |     68 |  100% |
| Date               |    67 |     68 | 98.5% |
| Time               |    68 |     68 |  100% |
| Title              |    68 |     68 |  100% |
| Body (8 name none) |    60 |     60 |  100% |
| Agenda link        |    56 |     57 | 98.2% |
| Minutes link       |    41 |     42 | 97.6% |
| Cancelled flag     |    65 |     67 | 97.0% |

## What was wrong

- **Clearlake CA, 2026-11-19:** the file posted as minutes is a notice of cancellation. The listing
  does not say the meeting was cancelled, so our record does not either.
- **La Vernia TX, 2026-03-10:** the minutes say the meeting was cancelled for lack of a quorum. The
  listing does not.
- **Colusa CA, 2026-04-01:** the city's page dates the meeting 1 April, but the notice linked there
  cancels a meeting of 3 June. The mismatch is on the city's page.

So a cancellation can be stated only inside a document. The data dictionary says so.

## How it was judged

Two readers on different models, blind to each other, read the meeting's own page and the first page
of each linked agenda and minutes. They disagreed on 2 of 544 fields: Colusa's date (one "wrong", one
"unclear"; counted wrong) and one agenda that prints no date.

They left 14 document links open (3 agendas, 11 minutes), because the text was missing, scanned or cut
off. The session that ran the check then opened those files and found each to be the right meeting's.
That third reading is not independent. One of them, listed as minutes, holds the signed orders of
that hearing.

One cancelled flag stays unsettled: a planning meeting titled "No cases", where nothing says whether
it was held. It is counted as correct; counted as wrong, the result is 64 of 68 (94.1%).
