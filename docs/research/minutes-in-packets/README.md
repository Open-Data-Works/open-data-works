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
  board's minutes, and a ruling on a land case. The finder now refuses all four and still keeps the other 93; a page of the same kind worded another way could still pass. Those rules were written after seeing
  these pages, so they were checked again on fresh meetings (below).
- A few finds are another sitting of the same board on the same day (a work session, a special meeting).
  A public line should say "minutes of this board for this date", not "of this meeting".

## The fresh check

The rules were frozen and the finder read the next packet only, for 480 meetings it had never seen.

- **Blind check of 60: 59 right (98%, range 91% to 99.7%).** Two readers judged all 72 pages apart and
  agreed on every one; all 12 controls were caught. 57 finds start on the recorded page, two on the page before.
- The other 16 finds, read by the author: 1 wrong. All 76: 74 right, 97% (range 91% to 99%).
- Both errors are one city's: a committee's minutes that list the council's date as a coming event. A
  new rule, which can only drop finds, refuses both and keeps the other 74.
- Yield: 74 of 480, 15% (range 12% to 19%), so about 950 of the 6,161 from the next packet alone. 639
  fetches and 5.7 GB: 12 MB a meeting. No host refused.

## What it misses

- On 19 meetings whose minutes readers had already found in a later packet, it found 16. That set leans
  to packets we could read, so the true share is lower.
- 212 of the 460 had a packet, or pages of one, that we could not read: mostly scans, files over 100 MB
  (32 meetings), and web pages served in place of a packet. "Not found" never means there are no minutes.
- Files over 100 MB are cut off there and still cost 100 MB each: 45 of them are 4.5 GB of the 11.7.

## Method

`results-fresh.json` holds the fresh check. `draw.py` draws the meetings from the public files. `find.mjs` reads the packets and `projects/gap-map/scripts/lib/minutes-text.mjs`
decides whether a page opens the minutes: the meeting's date near the top, and the words of a meeting
that has happened ("called to order", who was present, who moved). No model is used. `results.json` has
one row per meeting: ids, status, page, and for finds the verdict, who checked it and whether the
finder's present rules keep it. No page text is stored. Its `known_19` is the test on
19 known cases.

`find.mjs` uses `polite-fetch.mjs` with the new `stopOnRefusal`: the first 401, 403, 429 or wall page,
robots.txt included, ends that host, and for CivicClerk every tenant. Legistar and Granicus are never
asked. For about a minute two copies ran at once, so some hosts may have been asked at twice the usual
pace; a lock now prevents it. An independent review then found that a packet answered with a web page was counted as read; the 19 meetings concerned were run again with the fixed finder, which added one find.

## Next

1. **Stored without a migration** (`core/src/packet-minutes.ts`): a `meeting_documents` row of kind
   `minutes_in_packet`, the packet's address with `#page=N`, and the stored results file as its
   snapshot, which holds the rules' version. The proof page is stored, the packet is not.
2. **Read daily** by `projects/gap-map/scripts/packet-minutes.mjs`: the next packet only, each once, at
   most 10 GB a day; about 73 GB for all at this sample's 12 MB a meeting.
3. **Label:** "Minutes found inside the packet of a later meeting (page N). Found by our software; the
   platform does not label them." The receipt adds
   the result of this check: 74 of 76 right, 97%.
