# Minutes inside the next packets

**Question.** For a past meeting with an agenda and no minutes link, are the minutes in one of the next
three packets of the same board, and on which page? A reader would get a link instead of a gap.
A dry sample of 2026-12-23: nothing was written to the directory and nothing is public.

**Answer.** Yes, for about one meeting in five.

| Measure                               | Result                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Meetings this could help              | 6,161 in 986 governments (AgendaCenter 4,121, CivicClerk 2,040)                                          |
| Drawn (seed 20261230)                 | 460                                                                                                      |
| Minutes found, after the errors below | 93, 20% (95% range 17% to 24%): about 1,250 of the 6,161 (1,030 to 1,490)                                |
| Where                                 | the next packet 64 of the first 97, the second 21, the third 12                                          |
| Cost of the sample                    | 1,571 fetches plus 272 robots.txt reads, about 11.7 GB: 3.4 fetches and 25 MB a meeting; no host refused |
| Cost of all, each packet read once    | about 10,000 packets and 110 GB; next packet only, about 6,100 and 67 GB                                 |

The meetings are regular main-board meetings 90 to 365 days old on the public files of 2026-12-23, with
no minutes link that day for the government.

## Is a find right?

- **Blind check of 60 finds:** 59 (98%, range 91% to 99.7%) are the minutes of that board and date; 58
  start on the page we recorded and one started a page earlier. Two readers saw only the saved pages and
  the claim. All 12 controls (a real minutes page, claimed for another date) were caught.
- **The other 37 finds,** read by the author, so not blind: 3 were wrong. All 97 together: 93 right, 96%
  (range 90% to 98%). **The 60 were a little lucky; 96% is the fairer figure.**
- **The four errors:** two pages of a later meeting that approves the minutes we wanted, a library
  board's minutes, and a ruling on a land case. The finder now refuses all four and still keeps the other 93; a page of the same kind worded another way could still pass. Those rules were written after seeing these pages, so **they need a new check of 60 on fresh
  meetings before anything is published.**
- A few finds are another sitting of the same board on the same day (a work session, a special meeting).
  A public line should say "minutes of this board for this date", not "of this meeting".

## What it misses

- On 19 meetings whose minutes readers had already found in a later packet, it found 16. That set leans
  to packets we could read, so the true share is lower.
- 212 of the 460 had a packet, or pages of one, that we could not read: mostly scans, files over 100 MB
  (32 meetings), and web pages served in place of a packet. "Not found" never means there are no minutes.
- Files over 100 MB are cut off there and still cost 100 MB each: 45 of them are 4.5 GB of the 11.7.

## Method

`draw.py` draws the meetings from the public files. `find.mjs` reads the packets and `minutes-text.mjs`
decides whether a page opens the minutes: the meeting's date near the top, and the words of a meeting
that has happened ("called to order", who was present, who moved). No model is used. `results.json` has
one row per meeting: ids, status, page, and for finds the verdict, who checked it and whether the
finder's present rules keep it. No page text is stored.

`find.mjs` uses `polite-fetch.mjs` with the new `stopOnRefusal`: the first 401, 403, 429 or wall page,
robots.txt included, ends that host, and for CivicClerk every tenant. Legistar and Granicus are never
asked. `known_19` in the same file is the test on 19 known cases. For about a minute two copies ran at once, so some hosts may have been asked at twice the usual
pace; a lock now prevents it. An independent review then found that a packet answered with a web page was counted as read; the 19 meetings concerned were run again with the fixed finder, which added one find.

## Next, if approved

1. **A place to store it (a migration, so it needs an OK first):** meeting, packet URL, page, the rule's
   version, the check's date. Not in `minutes_url`, which holds what the platform itself labels.
2. **Run the next packet only** (about 67 GB, less with a lower size limit), each packet once, over several nights; it holds two finds
   in three. A fresh blind check of 60 comes first.
3. The wording for a place's page: "Minutes for March 12 are in the March 26 packet, page 4."
