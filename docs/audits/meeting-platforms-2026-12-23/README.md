# Check: which meeting platform a place is on (2026-12-23)

What was checked: the place page's line "The meetings page we found for this place is on X. ..." and its
link (`core/src/meeting-platforms.ts`), before release. Per place: right platform (its governing body still
posts agendas, minutes or videos there), right link (its own portal), right reason (against robots.txt read
the same day). Bar: 95%. Rows are `essential_locations` ids; no names are kept here.

Each sample is 40 places drawn by sha256 of a seed and the id. Two readers judged each row without seeing
the other's answers, on two different models. A third reader decided the rows they split on for the platform. Evidence:
the government's own page that links the portal, web search, and the platform's robots.txt. Pages behind a
wall were not opened.

| Sample                                                | Seed      | Platform | Link  | Reason | All three       |
| ----------------------------------------------------- | --------- | -------- | ----- | ------ | --------------- |
| 1: every place with a line under the first rule (217) | 20261223  | 35/40    | 40/40 | 39/40  | 35/40 (88%)     |
| 2: after fix 1 (170), none from sample 1              | 20261223b | 37/40    | 40/40 | 39/40  | 36/40 (90%)     |
| 3: after fix 2 (149), none from samples 1 or 2        | 20261223c | 39/40    | 40/40 | 39/40  | **38/40 (95%)** |

Sample 3 is the result: 38 of 40, 95% interval 83% to 99%. It meets the bar with nothing to spare. The one
wrong reason was then corrected, which leaves one known error (a platform).

## What went wrong, and the fix

1. Places that had moved to another platform (5 of 40): 118194, 118179 and 118233 were found by web search only;
   3744 and 119144 by a leftover link on a department's page or in a document list. Fix: the line
   needs a link on the homepage or on a page of the governing body or its clerk.
2. BoardDocs (3 of its 8 rows, against 0 of the other 32): 33979, 43005 and 4230 had moved. Its pages give our
   requests no access, so a kept link cannot be told from a live one. Fix: BoardDocs stays in the Data page's table; no
   place gets a line or a directory value for it (`perPlace: false`) until its addresses are checked again.
3. Reasons too broad for one host: 118570 (AgendaQuick: only one of two hosts lists an exception) and 112837
   (PrimeGov: one customer site serves no robots.txt). Fix: the sentences now say what holds on both.
   The third was 118233 (NovusAGENDA): the readers had no record to judge it by, so it counts against.

Because each fix followed a failed sample, only sample 3 speaks for the released rule.

The iQM2 sentence changed after sample 3 was read: a reader for it was merged the same day, so it now
says that we have built one and are checking it. The readers judged the sentence before that.

## Still open

- Wrong in sample 3: 11927 (the county moved in September 2026; its iQM2 link is an archive).
- Changes on January 1, 2027: 26297 (its page says iQM2 holds agendas through 2026).
- Stored locations that look like another body's or an old portal, for the essentials lane to check again:
  5370, 45023, 15611, 39149, 91002, 110676, and the moved ones above.
- Swagit lines are often about video only; the agendas can be somewhere else.

## Rows

- Sample 1: 7487, 4028, 2706, 116606, 63701, 4768, 25726, 105517, 4062, 41949, 118194, 15926, 51589, 9539, 3744, 11880, 38952, 33309, 104523, 111296, 98670, 118211, 13110, 9245, 3724, 118233, 6639, 118182, 14338, 100132, 30550, 126230, 118205, 119144, 9194, 87, 118179, 8728, 14468, 122033
- Sample 2: 49384, 6052, 4718, 105122, 3194, 24878, 55750, 22882, 3802, 38988, 25783, 28393, 16614, 4486, 36901, 104652, 26297, 33979, 24388, 51983, 112183, 5789, 38894, 118570, 35081, 43005, 24706, 4260, 104830, 15459, 4230, 6672, 10937, 58656, 11206, 15656, 22055, 100721, 20528, 26673
- Sample 3: 99990, 13340, 112837, 50779, 28900, 10845, 9985, 10419, 10969, 3809, 35610, 11479, 36544, 116190, 11927, 114224, 61159, 16372, 9050, 9909, 14107, 59476, 47067, 20372, 18580, 7938, 17332, 21531, 99066, 9553, 125559, 35041, 15873, 32943, 26470, 30975, 12532, 2878, 10640, 35795
