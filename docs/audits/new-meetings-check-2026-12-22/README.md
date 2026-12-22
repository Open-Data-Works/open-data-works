# New meeting sources: whose portal, and are the meetings right

Counts and ids only (ruling `odw-no-private-names`). Pages, agendas and reader sheets stayed outside
git. New sources: 630 whose first meeting was first seen on or after 2026-12-21T08:00Z. The frame drawn
from is the 628 active ones (AgendaCenter 433, CivicClerk 147, Legistar 42, eScribe 6) and their 88,303
live meetings; 19596 and 19607 were already `shared`.

## Result

| Check                                             | Correct | Share | Wilson 95% |
| ------------------------------------------------- | ------: | ----: | ---------: |
| Sources: the portal belongs to this government    | 90 / 90 |  100% |  95.9-100% |
| Meetings: date, body, links, a real meeting       | 86 / 89 | 96.6% | 90.6-98.8% |
| Meetings whose documents could all be opened (51) | 48 / 51 | 94.1% | 84.1-98.0% |

The sources score rests on one third reading. Both readers were uncertain about source 19494, and the
session that ran the check settled it as correct with a page they did not have: the township's own
agendas page links that portal. Without it the score is 89 / 90 (98.9%, 94.0-99.8%), and its lower bound
falls below the bar.

The meetings score passes the 95% bar as a point value, but not safely: its interval reaches down to
90.6%, and on the rows where every document could be read it is just below the bar.

| Platform     | Sources |    Wilson | Meetings |     Wilson |
| ------------ | ------: | --------: | -------: | ---------: |
| AgendaCenter | 36 / 36 | 90.4-100% |  28 / 30 | 78.7-98.2% |
| CivicClerk   | 28 / 28 | 87.9-100% |  29 / 30 | 83.3-99.4% |
| Legistar     | 20 / 20 | 83.9-100% |  20 / 20 |  83.9-100% |
| eScribe      |   6 / 6 | 61.0-100% |    9 / 9 |  70.1-100% |

Weighted by each platform's live meetings, the meetings score is 95.4%. eScribe was a full count of
its 6 sources; its tenth meeting could not be read and is not judged.

## Meetings that failed

| Meeting | Source | Platform     | Kind                         | What is wrong                                                          |
| ------: | -----: | ------------ | ---------------------------- | ---------------------------------------------------------------------- |
|  764978 |  20232 | AgendaCenter | `minutes_link_other_meeting` | The minutes link opens another meeting's minutes, three months earlier |
|  775996 |  22160 | AgendaCenter | `other_government`           | The body is a regional school district's, posted on the town's site    |
|  741635 |  19508 | CivicClerk   | `cancelled_not_flagged`      | The agenda says the meeting is cancelled; the row does not             |

Two judgement calls: 775996 is wrong only if a regional school district counts as another
government (its date and agenda are right). 751354 (Legistar, "Public Meeting") split the readers: one was uncertain because
no body is named, one said correct, and the third reading said correct. Decided the other way, the score would be 87 / 89 (97.8%) or 85 / 89 (95.5%).

## Whole-frame scan: other governments' portals

The sample found none, so all 630 were scanned for shared hosts, tenant names and body names that
belong to another government. This is a pattern scan, not a reading of all 630.

| Source | Government | Finding                                                                                        | Meetings |
| -----: | ---------: | ---------------------------------------------------------------------------------------------- | -------: |
|  19564 |     161548 | CivicClerk `leecofl` is Lee County FL's portal, held by Charlotte County FL: wholly wrong      |       72 |
|  35531 |     168136 | Meeker County MN's AgendaCenter, held by a township whose page is on it; 11 are the township's |      120 |
|  22289 |     136741 | A joint town and village site, held by the Town of Fredonia WI; mostly the Village's boards    |        - |
|   2119 |     166642 | A joint village and township site, held by the Village of Quincy MI                            |        - |

So 1 source of 630 is wholly another government's and 3 mix several governments. 19564 and 35531
read `active` at 03:04Z and `shared` at 03:14Z on 2026-12-22; this check wrote nothing. **Not systematic,
but the cause is a real gap:** a portal becomes `shared` only when a second government claims it, so a
wrong sole claimant passes.

**School bodies, the pattern of failure 775996.** 43 of the 630 sources list a body with a school-related
name. Most look like the town's own committees. At least these 10 name what looks like a separate or
regional district or school, judged by name only: 19554, 19594, 22160, 22218, 22232, 22276, 22279, 22538,
22630, 25873. This is a lower bound: the body list was cut at 400 characters for 133 sources. How many
meetings they hold was not counted.

The same scan found three portals loaded twice, under `www` and the bare host, so 213 meetings are
counted twice: 737/22297 (64), 22123/22511 (101), 22171/22597 (48). Older AgendaCenter sources worth
a look for the same pattern: 1156 and 1919.

## Proposed fix (nothing applied, nothing withdrawn)

1. At upsert, hold an AgendaCenter whose host is also another government's website, or on which the
   claimant's own website is only a sub-page. The government at the root address is the likely owner,
   but its portal can hold the towns' own boards too (35531), so apply 3 before moving any meeting.
2. After a source's first load, compare the vendor tenant and the body names with other governments'
   names in the state; hold a hit for a person.
3. On portals that several governments share, and for school districts, assign meetings by body
   instead of by source.
4. Key AgendaCenter tenants by bare host, and merge the three duplicates.
5. Add sources for Lee County FL, Meeker County MN and the Village of Fredonia WI.

## Method and limits

- Seed 20261222, stratified by platform, key and order in each benchmark's `method`. The route that
  serves the draw is part of this change, so the draw ran as one query equal to its SQL. For sources, each
  platform's rows were checked to be the seed's first over the whole frame; for meetings only the key
  order of the returned rows was checked.
- Two readers on different models, blind to each other, read every row. The session that built and ran the
  check gave the third reading on disagreements, and on failures and uncertain rows both agreed on.
- For 26 of the 90 sources (20 Legistar, 6 eScribe) the newest agenda could not be opened; they were
  judged on the portal's data and the government's own site.
- Blocked by robots.txt: agendas on Legistar. Walled (403): eScribe documents. For those platforms the
  check covers the platform's record, not the documents, on 26 meetings; 13 more have no document (one of
  them could not be judged).
- Benchmarks: `docs/benchmarks/meeting-sources-new-2026-12-22.json` and
  `docs/benchmarks/meetings-new-sources-2026-12-22.json`.

## Run card and what to mechanize next

180 rows, 0 settled by a rule, 180 read by both readers, 5 third readings, 1,082,690 reader tokens.

- The shadow rule `meeting_record_and_agenda` agreed on 10 of 12 rows. It must not graduate: it missed
  the cancelled meeting and the school district's body.
- Flag "meeting is cancelled" on page 1 of an agenda, and a minutes page 1 dated differently from its
  meeting. Those two cover 2 of the 3 failures.
- Put the page that links the portal in the source packet; it settles rows like 19494.
- Turn the whole-frame scan into a script that runs after each expansion.
