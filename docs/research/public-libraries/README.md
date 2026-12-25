# Public libraries: the federal library survey per government

Visits, items lent, card holders, hours and spending of the library a city, town or county runs. On the
government page as the **Public libraries** card of "The numbers". Code: `core/src/libraries.ts`,
`scripts/load-libraries.mjs`; data: `workers/api/src/data/libraries.json` (no D1 table, no migration).

- **Source:** Institute of Museum and Library Services, Public Libraries Survey, fiscal year 2024.
  Public domain, no key, and robots.txt allows the file. Fetched 2026-12-24.
- **File:** one zip, 20,133,862 bytes, sha256 `73910b723f23d5ab6a45d472195621d5733a26c79e089494ae1e45f908bbbb8c`.
- **Years:** each library reports its own year. It ends in 2024 for 5,064 of the matched libraries and in
  2023 for 117. Two have no dates.

## Whose library it is

The file's area code says whom a library **serves**, not who runs it. So a library is shown for a
government only when its legal basis, the level of government and the name agree. Anything unclear is
left out and counted.

**5,183 of 9,249 libraries are matched, to 5,179 governments.** Four governments have two libraries, added
up: Hanover (NH), and Coffee (TN), Wilson (TN) and Yoakum (TX) counties.

| Left out because                                                            | Libraries |
| --------------------------------------------------------------------------- | --------: |
| its legal basis is a district, nonprofit, school, tribe or several together |     3,435 |
| no government's name and level agree                                        |       206 |
| it does not meet the survey's definition of a public library                |       124 |
| two governments share the name (a city and its township)                    |       103 |
| its name says another level (a county or district library)                  |        94 |
| it is named for another government                                          |        47 |
| the people it serves are far from the government's own                      |        28 |
| its name joins two governments                                              |        15 |
| its name says it is private                                                 |        14 |

The population test is used only where the name is the weak point: a code for another town, a village
library in a much larger town, or a county library that is not named for the county. A city library that
also serves the country around it stays.

## What the card shows

1. **Only what the library reported.** The survey fills gaps with its own estimates and flags them. Those
   are "Not reported" here, never 0.
2. **Visits a library estimated itself** (1,307 of them, from typical weeks) say "About".
3. **A reported 0 is shown, but not as the headline when there is another number.** Nine libraries report
   0 items lent though they hold thousands of books. The survey's guide counts a 0 as an answer, so the card
   says that, and that we have not checked it.
4. **Fort Worth (TX) and Bartley (NE)** are marked "temporarily closed" with no numbers. The card quotes
   the mark and says we have not checked it.
5. **No number per resident and no ranking.** The people served can differ from the government's own.
   Where two libraries are added up, no figure for the people served is shown: Hanover's two serve the
   same town, so a sum would count it twice.

| Reported among the 5,183 matched | Libraries |
| -------------------------------- | --------: |
| visits                           |     4,978 |
| physical items lent              |     5,054 |
| digital items lent               |     3,511 |
| card holders                     |     5,033 |
| hours open                       |     5,004 |
| spending                         |     4,984 |
| income from local government     |     5,057 |

## What the page cannot say

- **Who decides.** A library board of its own may run the library, as in many Ohio counties. The card
  says so.
- **That a place without a card has no library.** The page says a district, a county, a school district or
  a nonprofit may run one.
- **When the population served was counted.** The survey's guide says 28 Texas libraries that did not
  answer carry 2020 Census counts, without a flag.

## Run it again

```bash
node projects/gap-map/scripts/load-libraries.mjs download --dir DIR
node projects/gap-map/scripts/load-libraries.mjs build --dir DIR \
  --governments General_Purpose.csv --states national_place_by_county2020.txt --joins joins.jsonl
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-libraries.mjs store --dir DIR
```

A library name that stops the PR gate goes into `scripts/names-reviewed.json` with its survey id.

**Next:** about 100 city libraries whose area code is a county or an old code look clear when the city's
name is unique in its state (Danvers, MA; Pierre, SD). They need their own check.
