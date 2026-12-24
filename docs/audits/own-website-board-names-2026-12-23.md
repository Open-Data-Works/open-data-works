# Board names on own-website meetings, checked 2026-12-23

`page_meeting_extractions.body` (page-v18) is the board a page's heading names for a meeting. Two AI
readers, each blind to our value, to the page and to each other, named the body from the start of the
agenda or minutes. The author compared their answers with ours and made the final calls, knowing
our values.

| Sample        | Drawn from                                                         | Drawn | Right | Judged | 95% interval  |
| ------------- | ------------------------------------------------------------------ | ----- | ----- | ------ | ------------- |
| Document read | the 3,952 rows of `odw-meeting-pages` on 2026-12-23, seed 20261224 | 80    | 75    | 77     | 91.0 to 99.3% |
| All rows      | every page-v18 row with an agenda or minutes link, seed 20261224   | 80    | 55    | 58     | 85.9 to 98.2% |

Only rows with a board name were drawn. "All rows" was drawn before the publish gate, so it also holds
some rows the gate withholds, and it is just under the usual 60 judged values.

- **Wrong:** 3458055, 3235354; 3409651, 3231361, 3336577. Three take the heading's board where the document is another
  board's; one joins two boards; one gives a zoning board of appeals another board's name.
- **Not settled:** 3401372, 3219673, 3431079, 3225030, 3339012 (the document names no body, or the link is a page of many meetings).
- **Not read** (robots.txt, refused, gone or no answer): 3261428, 3389940, 3326402; 3401859, 3299565, 3509997, 3309305, 3518763, 3312227, 3416956, 3313201, 3419391, 3420852, 3317584, 3318558, 3427670, 3326350, 3437410, 3229900, 3231848.
- "Board" or "Council" alone counts as right when that government's board or council met: it is
  vague, not wrong. So do names with page words left in ("Archived", "Approved", "Links to").

How many rows have one, from 1,997 page-v18 rows picked by a fixed step over the ids: 1,983 have an
agenda or minutes link; of those 553 (28%) have a board name, of which 140 are one bare word, and 529
(27%) have a title that says more than a date or "Agenda". The title is the page's own link text.
