# Meeting sources that load but hold nothing (2026-12-21)

Task `odw-v-empty-meeting-sources`. 49 active sources had loaded with no meetings (38 AgendaCenter,
11 Legistar), one government each. `scripts/meetings-rediscover.mjs` read each homepage and its
confirmed own-site meetings pages (robots and walls respected). A link scan only: it says where a
site links, not why a source is empty.

| Outcome                                                      | Governments |
| ------------------------------------------------------------ | ----------- |
| Moved to CivicClerk: proposed, verified, loaded              | 3           |
| Links a meetings platform we do not read                     | 8           |
| Homepage and meetings pages still link only the empty source | 16          |
| No link to a platform we read on the pages read              | 20          |
| robots.txt wall: left alone                                  | 2           |

## Moved to CivicClerk: proposed, verified, loaded

- Town Of Enfield CT (124049): `enfieldct`
- City Of Newton IA (164445): `newtonia`
- Town Of Dover NY (186677): `doverny`

## Links a meetings platform we do not read

- City Of Long Beach CA (161173): primegov
- City Of Holland MI (166783): civicweb
- City Of Boulder NV (130691): primegov
- Village Of Iowa Colony TX (135097): municode_meetings
- City Of Wasilla AK (122718): civicweb
- City Of Bel Aire KS (164883): municode_meetings
- City Of Umatilla OR (209211): civicweb
- Town Of Yountville CA (100703): primegov

## Homepage and meetings pages still link only the empty source

- County Of Canadian OK (209147)
- City Of Gainesville FL (161572)
- City Of Hoover AL (122558)
- City Of Delano CA (203968)
- County Of Plumas CA (183754)
- City Of Cocoa FL (101922)
- City Of Grover Beach CA (123155)
- Town Of Cortlandville NY (170776)
- Township Of West Brandywine PA (174349)
- City Of Bridgeport TX (176429)
- County Of Hamilton KS (126850)
- City Of Coburg OR (209198)
- Village Of Wurtsboro NY (170662)
- Town Of Ider AL (160603)
- Town Of Branford FL (184770)
- Town Of Glen Ridge FL (189814)

## No link to a platform we read on the pages read

- City Of Corona CA (207593)
- City Of Carson CA (183833)
- City Of Lawton OK (111315)
- City Of Mansfield TX (176377)
- County Of Clay MN (106723)
- City Of St Cloud FL (161668)
- City Of Highland CA (100726)
- City Of Smyrna GA (102178)
- City Of Pensacola FL (161619)
- City Of Kaysville UT (205534)
- County Of Chattooga GA (189834)
- City Of Green Cove Springs FL (101932)
- Town Of Milliken CO (207636)
- City Of Cushing OK (173551)
- City Of Pismo Beach CA (161260)
- City Of Falfurrias TX (113553)
- City Of South Bay FL (124274)
- Village Of Oyster Bay Cove NY (170559)
- City Of Trenton GA (161849)
- County Of Wichita KS (164666)

## robots.txt wall: left alone

- City Of Detroit MI (166817)
- City Of Liberty Hill TX (135299)

The 3 moved ones now hold 1,637 meetings (Enfield CT 1,336, Newton IA 249, Dover NY 52),
plus 578 agenda items and 809 votes from the last 60 days (name screen applied).
