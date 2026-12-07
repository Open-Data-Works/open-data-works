# Local actions on immigration enforcement: what 91 governments put on the record in 2026

**Open Data Works pilot, 2026-12-03 (re-run the same day over the 2026 backfill).** One page for
funders, journalists and researchers. Details, method and limits: [README.md](README.md). Every row:
[evidence.csv](evidence.csv).

## What we did

We searched 577,552 agenda items that Open Data Works already holds from 561 U.S. cities and counties
(66.8 million people), January to December 2026, for local actions on immigration enforcement:
287(g) agreements with ICE, detention contracts, detainer policies, cooperation and non-cooperation
policies, and resolutions. We read all 793 matching titles by hand and kept 331 items: **252 matters
in 91 governments in 26 states (26.9 million people)**. Every quote was found word for word in the
raw agenda file we stored when we first read it (331 / 331); live re-checks of the official record
found all 64 items they covered. We also compared the results with ICE's own list of 2,840 signed
287(g) agreements.

The file records what governments did and what the meeting platform recorded. It does not judge it.

## What we found

| Kind of action                                          | Matters | Governments |
| ------------------------------------------------------- | ------: | ----------: |
| Policies on cooperation with immigration authorities    |      65 |          33 |
| Discussion items                                        |      50 |          20 |
| Resolutions and statements                              |      46 |          32 |
| Federal or state enforcement funding                    |      29 |          14 |
| Oversight: detainer reports, TRUTH Act forums, hearings |      26 |          15 |
| 287(g) agreements with ICE                              |      14 |           9 |
| Services funded in response to enforcement              |      10 |          10 |
| Detention-facility siting rules                         |       7 |           4 |
| Detention contracts                                     |       5 |           4 |

- **287(g) agreements.** Baldwin Co. AL (memorandum and service agreement, both passed), Brazoria
  Co. TX (passed 2026-11-10), Erath Co. TX (service agreements, passed 2026-08-24 and 2026-10-26),
  Lubbock Co. TX (three constable precincts, Task Force Model, passed 2026-11-09), Pearl River Co. MS
  (Task Force Model, passed 2026-06-01), Polk Co. TX (Warrant Service Officer, passed 2026-02-10),
  McLennan Co. TX (ratification on the 2026-01-06 agenda), Oklahoma Co. OK and Holly Springs GA (on
  the agenda, no outcome recorded). Galveston Co. TX certified $4,307,500 in 287(g) Task Force
  revenue for its sheriff and Constable Precincts 1, 2 and 4 across eight items.
- **Steps back.** Erath Co. TX let its sheriff withdraw from the 287(g) Jail Enforcement Model
  (2026-05-26) before approving a service agreement; Cumberland Co. ME modified its U.S. Marshals
  agreement to exclude ICE detention at the county jail (2026-04-21). No other repeal appears.
- **Detention.** Big Spring TX approved a ten-year IGSA with ICE (11/01/2026 to 10/31/2036) for two
  facilities, with The GEO Group as subcontractor (stored vote 7 yes). Citrus Co. FL authorised
  CoreCivic to act as its agent with ICE (stored vote 4 yes, 1 no). McLennan Co. TX took up
  modifications of its two ICE IGSAs twelve times across the year.
- **Siting.** San Mateo Co. and Monterey Co. CA adopted temporary moratoria on new or expanded
  detention facilities (Monterey's on 2026-09-29, extended in November); Santa Barbara Co. CA
  received a land-use report; El Paso TX directed staff to plan to prevent ICE detention facilities
  in the city.
- **Cooperation policies.** 33 governments, 13 of them in California, where several items cite
  Senate Bill 580. New in the re-run: city-property ordinances and policies proposed or adopted in
  Santa Rosa, San Jose, Mountain View, Olympia, Milwaukee, Duluth, Richfield and Cincinnati;
  Brookline MA's warrant articles; West Chester PA's ordinance requiring council approval before
  any police 287(g) participation; Forest Grove OR's sanctuary-city chapter.
- **Funding.** Nine governments applied for or discussed the DOJ "BIDEN" program for
  immigration-related costs (Hernando, Collier and Seminole Co. FL, Union Co. NC, Lee's Summit MO,
  Riley Co. KS, Pearl River Co. MS, Brazoria and Galveston Co. TX); Brazoria, Galveston and Winkler
  Co. TX took up Texas's Sheriff Immigration Law Enforcement grant; Ocean Ridge FL took up a
  $115,000 287(g) stipend.

## What agendas miss, and what the ICE list misses

ICE lists 94 agreements held by agencies of the 561 indexed governments. 19 were signed while we
hold those governments' agendas; only Pearl River Co. MS and Erath Co. TX have an agenda item for
them: a sheriff can sign without a board vote. In the other direction, ICE's list did not yet show
Lubbock Co.'s three constable agreements, approved by the commissioners court on 2026-11-09.
Together the two sources show more than either: the list shows who has an agreement; agendas show
who voted, the money and the term.

## Limits

561 governments with API meeting platforms, mostly large places; agendas from January 2026 only;
titles only, not attachments; one reader classified; 191 rows have no outcome recorded yet. ICE's
spreadsheet is stored raw in R2 (source_snapshots row 109041) and dates from 2026-12-03.
