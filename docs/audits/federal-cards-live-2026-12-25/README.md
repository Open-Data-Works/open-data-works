# Five federal cards: blind check of the live pages, 2026-12-25

| Card               | Governments right | 95% interval   | Result |
| ------------------ | ----------------: | -------------- | ------ |
| HUD grants         |        200 of 200 | 98.1% to 100%  | passes |
| Electric utility   |        200 of 200 | 98.1% to 100%  | passes |
| Public libraries   |        200 of 200 | 98.1% to 100%  | passes |
| Voters and turnout |        199 of 200 | 97.2% to 99.9% | passes |
| Public transit     |        198 of 200 | 96.4% to 99.7% | passes |

The bar was 95%. No government in the sample had another place's numbers. The check of the notes and of the numbers around these
found **five sentences or numbers to fix**, listed below.

## How

- **Sample:** per card, 150 governments with a card and 50 without one that share a name with a government of the same
  state that has it (a city and its county, a town and a village). Seed `federal-live-20261225-<card>`.
- **Our side:** the live answer of `GET /v1/governments/{id}`, one request per page, on 2026-12-25.
- **Their side:** two readers per card, AI models of two different sizes, blind to the page and to each other. They had the
  questions, our written matching rules, the official file and the Census list of governments.
- **HUD:** the page has no line for a program without money. That counted as 0: 76 of the 150 cards, nearly all HOME.
- **Right** means that both readers found the same place, or none, and that every value they copied equals the page's.
- **The comparison works:** each of 2,256 values was moved by a small step, and every one then failed.
- `draw.py` and `compare.py` repeat the draw and the comparison. The benchmark files hold ids and verdicts only.

## The three misses

- **Town of Johnson, Vermont (turnout).** The file says 1,063 people voted. The page holds that back and says so: the
  same town reported 1,179 in the 2022 midterm and 1,610 in 2020. It counts as a miss because the page does not show
  what the file says.
- **City of Troy, Alabama (transit).** The agency is "Pike Area Transit System". Neither reader could tell from the
  federal files whose it is. The city's website presents it as the city's service (`troyal.gov/PublicTransportation`).
- **County of York, Nebraska (transit).** The agency is "Senior Information Center York, dba: York County Public
  Transportation". One reader took it as the county's, one did not. The county's website publishes the service's policy.

With that evidence both transit rows are right, but the session that built the card looked it up, so the score above
stays the headline.

## The notes

Two other readers, also AI models, judged all 132 different sentences of the notes against the files. Both called the same three wrong:

1. **Libraries:** a 0 "can also mean the library gave no answer". The survey's guide says a 0 is reported data.
2. **Transit:** "marks these numbers as waived: trips". In Miami-Dade the mark is on 2 of 7 services, about 3% of trips.
3. **Electricity:** "does not name the government", beside a utility called "City of Mesa".

One of them could not settle a fourth, on the grants card: programs were "cut" where the numbers only show that they
came out below zero. They left five more open, because the evidence was not in their files:

- Three statements by the survey's authors, Illinois and Vermont. All three are in the Election Assistance Commission's
  2024 report.
- "Does not fit this place's registered voters or earlier surveys", for Johnson, Vermont (both readers). The earlier
  surveys' numbers are above. 1,063 voters is possible on its face; the page holds it back by rule.
- "Only this government's own agency is counted", for Troy, Alabama, and "The survey's own files are at the link". The
  first is settled by the city's website; the link is on the page.

## Found beside the sample

The turnout card shows the 2020 count of voters where one count is more than 1.25 times the other: 68 governments. It
did not say why. New Shoreham, Rhode Island, a town of 1,416 people, read 10,771 voters in 2020. The number is the file's; the
note now says that the two differ, and that the change may be real, the counts may cover different places, or one may not
be right.

All five are fixed in a separate change.

## What it does not show

- **Whether the federal file is right.**
- **Whether our matching rules are right.** The readers got them in writing, so a wrong rule would mislead both.
- **How many we missed under other names.** The 50 without a card share a name with one that has it. An agency whose name
  does not name its government would not turn up here.
- **Other numbers on the cards.** They were compared with the page's own data, not read again.
