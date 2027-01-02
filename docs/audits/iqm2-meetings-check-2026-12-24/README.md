# iQM2 meetings: second check, passed

Counts and places only (ruling `odw-no-private-names`). Pages, documents and reader sheets stayed
outside git. Checked on 2026-12-24, before anything from this platform was loaded.

## Result

**72 of 75 meetings had nothing wrong: 96.0% (Wilson 95%: 88.9-98.6%).** That passes the 95% bar as a
point value, not as a lower bound.

The first check did not pass (`docs/audits/iqm2-meetings-check-2026-12-23`: 63 of 69 by this measure).
One fault it found was ours and was fixed: a meeting without a time was stored as midnight. This
sample is a new draw with another seed, shares no meeting with the first, and was read with the fixed
reader. Drawn: 80 meetings, five from each of 16 places. West Bend WI gave no answer (no wall), so its
five were not judged.

## What was wrong

| Place, date                  | Counted as           | What                                                                           |
| ---------------------------- | -------------------- | ------------------------------------------------------------------------------ |
| Fort Walton Beach FL, 10 Nov | wrong (body)         | Listed as a City Council workshop; the documents say a department's workshop   |
| Teaneck NJ, 9 Mar            | wrong (title)        | Listed as a Regular Meeting; the documents say Special Meeting                 |
| Hoboken NJ, 2 Mar            | unsettled, not right | The agenda linked for the caucus is headed with the regular meeting of 4 March |

All three repeat what the platform's own listing says.

## What this does not show

- **Two meetings have no time in our record, though their documents give one** (Hoboken 15 April,
  Revere 26 August): the listing shows none. The rubric, written before the reading, does not count a
  missing value as wrong. Counted as wrong, the result is 70 of 75 (93.3%), below the bar.
- One agenda link of 56 was not checked (Revere 10 June: the file did not come); its meeting was judged
  on its minutes.
- 18 meetings link no agenda or minutes and were judged on the platform's own page for the meeting,
  which cannot show a mistake made on the platform.

## How it was judged

Two readers on different models, blind to each other and to the first check, compared each stored
record with the start of the agenda and minutes it links. They gave the same verdict on all 75.
The place of a meeting was not judged, as in the Municode Meetings check.
