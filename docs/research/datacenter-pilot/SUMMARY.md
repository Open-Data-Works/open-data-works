# Data centers in local government records: what 228 governments' meetings show

_For funders and journalists. Meeting dates 2024-12-17 to 2026-12-09 (searched 2026-12-02, re-run 2026-12-03). Every number below is computed
from [`datacenter_evidence.csv`](datacenter_evidence.csv) by [`summary.py`](summary.py); every
row cites an official agenda, packet, minutes or Legistar record and a stored snapshot of it.
The only other figures are the size of the search under "Blind spots", taken from the method in
[`README.md`](README.md)._

## Headline

**322 verified items in 228 local governments across 40 states, serving 40.4 million people.**
The dominant story is not approvals but pushback: 106 governments put a data-center moratorium on
an agenda or adopted one, and 91 wrote or drafted zoning rules for data centers. (The 2026-12-03
re-run over the 2026 meeting index added 113 items; see the README.)

## Moratoria

| Strongest status reached                          | Governments |
| ------------------------------------------------- | ----------: |
| Adopted or extended a moratorium                  |          48 |
| Moratorium on the agenda / proposed (not adopted) |          58 |
| Residents asked for one, or a mention only        |          44 |

The 48 adopting governments serve 7.8 million people. Most adoptions: California 7; Florida 5;
Georgia and Wisconsin 4 each.

## By state (states with 5 or more governments)

| State | Governments | Items | Adopted a moratorium | Had a named project |
| ----- | ----------: | ----: | -------------------: | ------------------: |
| TX    |          27 |    42 |                    2 |                   9 |
| CA    |          20 |    29 |                    7 |                   4 |
| FL    |          17 |    25 |                    5 |                   2 |
| MI    |          17 |    22 |                    2 |                   2 |
| WI    |          15 |    18 |                    4 |                   0 |
| CO    |          14 |    18 |                    3 |                   3 |
| GA    |          12 |    20 |                    4 |                   2 |
| IL    |          10 |    13 |                    1 |                   3 |
| VA    |          10 |    16 |                    1 |                   3 |
| MN    |           9 |    12 |                    3 |                   1 |
| NC    |           9 |    11 |                    2 |                   0 |
| OH    |           8 |    10 |                    1 |                   1 |
| MO    |           5 |     9 |                    2 |                   1 |
| NY    |           5 |     7 |                    2 |                   0 |
| WA    |           5 |     8 |                    1 |                   0 |

The other 25 states have 1 to 4 governments each; run `python3 summary.py` for the full table.

## Named projects

56 items in 42 governments concern a specific project: 11 approvals, 1 rejection, 2 withdrawals
and 42 still in progress. Examples, each a row in the file:

- **Coweta Co, GA (dc-0065):** "Project Sail" rezoning of 829 acres for up to nine data-center
  buildings, Atlas Development / Prologis, approved 2026-04-07.
- **Vicksburg, MS (dc-0126):** water main and sewer to serve a new AWS data center.
- **Amarillo, TX (dc-0155 to 0157):** water supply agreement with Fermi America, up to 2.5 MGD,
  after an executive session. No item says "data center".
- **Brazoria Co, TX (dc-0172):** reinvestment zone for Old Ocean Datacenter abatements defeated.
- **Washington Twp, MI (dc-0097, 0098):** Prologis said it would seek a data-center use, then
  withdrew its rezoning.
- **Warren Co, VA (dc-0186):** Rushmark withdrew its application; the board ordered a draft
  ordinance on privately initiated zoning amendments.
- **El Paso, TX (dc-0163 to 0166):** rezoning for Wurldwide LLC (a Meta affiliate), two
  closed-session consultations, then a motion to start terminating the Ch. 380 agreement.
- **Howard Co, TX (dc-0174, 0175):** Crusoe Ch. 381 agreement; QTS informational meeting on
  2026-12-02.
- **El Paso, TX (dc-0295):** council directed negotiation of a community benefits agreement with
  Meta Platforms over its data center (re-run).
- **Faribault, MN (dc-0258, 0259):** a closed session on litigation over the Archer Datacenters
  environmental review, then a postponed decision on an environmental impact statement (re-run).

## Secrecy signals

15 items in 13 governments:

- **Code names:** Sail and Pegasus (Coweta GA), Orchid (Jackson Co GA), Tango (Wellington FL),
  Jarvis (St Lucie Co FL), Cardinal (Red Oak TX, where a plat names Compass Data Centers).
- **Closed doors:** Amarillo's executive session under the business-prospect exemption; El
  Paso's two closed-session consultations on the Wurldwide/Meta agreement.
- **NDAs:** Charleston WV bars applications from parties to NDAs binding city staff; Lumpkin Co
  GA minutes record data-center NDAs found unlawful under open-records law; Butte Co CA residents
  asked the county to refuse NDAs; Citrus Co FL adopted an administrative regulation on
  data-center NDAs and Santa Clara CA scheduled a policy barring them (re-run).
- **Closed doors (re-run):** Faribault MN met in closed session on the Archer Datacenters
  litigation.

## How sure we are

Every first-pass item was re-fetched from the official record and checked again:

- 181 quotes were found word for word.
- 4 Legistar quotes join a record's fields.
- 4 were found in CivicClerk's own text version of the same file.
- 5 were read from scanned pages by OCR.
- 15 are residents' requests: we withhold the comment and confirm only that the record puts
  "moratorium" within 12 words of "data center".

- The 113 re-run items quote the platform answer stored when the meeting index loaded it: each
  answer was read back, its sha256 equals the one registered in `source_snapshots`, and the quote
  was found in it word for word. A seeded sample was also checked against the live platform
  (see the README).

Classification is one reader's judgment, with no second check.

## Blind spots

- **Coverage:** only meeting portals on platforms with a public API (577 Legistar and
  CivicClerk portals in the first pass; the re-run added eScribe through the 2026 meeting index). That is 3.4% of governments with a meetings page, skewed to larger places.
  Smaller towns, AgendaCenter and self-hosted sites were not searched.
- **Naming:** deals named only for a company or code name are found only when the name is on
  our list of 191. Amarillo's Fermi deal never says "data center".
- **Search caps:** CivicClerk search returns at most 200 hits per term, so busy places such as
  Coweta are cut off. Six Legistar portals did not answer.
- **Agenda is not outcome:** "on the agenda" items may not have been adopted. Minutes were not
  read for every item.
- **Withheld documents:** one item (Riot Platforms incentive, Douglas Co CO) was dropped because
  its staff report sits behind a robots.txt wall we do not cross.
- **Not yet in the public archive:** the raw source files are fingerprinted (sha256) but not yet
  copied to the project's archive.
