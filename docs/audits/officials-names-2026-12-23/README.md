# Officials by name: blind check against the stored sources (2026-12-23)

**Result: 60 of 60 published rows match the stored source** (Wilson 95%: 94.0% to 100%) on name,
office, board and current or past.

This checks that we copied the source correctly. It does not check that the source is up to date:
every source was read on 2026-12-03, and someone may have left office since. The page says so.

## What was checked

- **Population:** 15,196 stated terms (14,914 Legistar office records, 282 roster-page listings).
- **Sample:** 60 terms: 50 office records and 10 roster listings. Roster pages are drawn at more
  than their share, because reading a web page is the riskier step. Order by
  `(id * 1103515245 + 20261223) % 2147483647` within each source, first 50 and first 10. That
  multiplier steps evenly through the ids, so this is a seeded systematic sample, not a simple
  random one.
- **Reader:** an independent reader got only the stored records and the page text. It did not see
  our values. It read name, office, board, dates and status on 2026-12-23, and for each page listed
  every current member of the body.
- **Comparison:** by script, with `officialTermState` from the published code.

| Source         | Rows | Match | Current | Past |
| -------------- | ---: | ----: | ------: | ---: |
| Office records |   50 |    50 |      25 |   25 |
| Roster pages   |   10 |    10 |      10 |    0 |

The script flagged 17 differences. The author of the change read each one against the source, and
none is an error:

- 13: the record's title field is empty and our office comes from its member-type field ("Member",
  "Chair"), which the reader left out.
- 2: the reader tidied a name that we keep as published (a party and district suffix, a
  surname-first order).
- 2: the page prints a middle initial that our name lacks. Same person, same seat.

After this check, people who sit only on a youth or student council (80 of 5,940) were changed to be
counted, not named. One of the 60 is such a person, so 59 of the checked rows are shown today.

## Seen in the sources, published as they are

- Some platforms keep old, duplicate or test boards ("OLD -", "DeleteSocial Service ..."), and list
  a council once per kind of meeting. The page opens the plainest-named council first.
- One title field held a place name, and one title does not fit the other seats on that board.
- 2,608 of the 5,940 people are known only from recorded votes. No source we read states an office
  for them, so they are not in this sample. The page says "office not stated".

## Term ids

Office records: 288, 360, 829, 901, 1442, 1514, 1983, 2055, 2524, 2596, 3137, 3209, 3678, 3750, 4219, 4291, 4832, 4904, 5373, 5445, 5914, 5986, 6527, 6599, 7068, 7140, 7609, 7681, 8222, 8294, 8763, 8835, 9304, 9376, 9917, 9989, 10458, 10530, 10999, 11071, 11612, 11684, 12153, 12225, 12766, 13307, 13379, 13848, 13920, 14461

Roster pages: 14930, 14932, 14967, 15002, 15004, 15039, 15074, 15076, 15111, 15148
