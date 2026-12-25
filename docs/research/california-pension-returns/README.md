# What California's city and county pension plans earned and cost

**What this is:** the State Controller's figures on the "Pension investments" card: returns over 1, 3 and 5 years since 2003, investment costs and
administration costs. They stand under their own headings beside the federal survey ([`../census-pensions`](../census-pensions/README.md)).
Code: `core/src/california-returns.ts`, `scripts/load-california-returns.mjs`; data: `workers/api/src/data/california-returns.json`.

## Source

By the Numbers, the open data site of the California State Controller. Fetched 2026-12-25, no key, robots.txt allows it. Each dataset's own record
says Public Domain. Nine tables with one row per plan and year (or per plan, year and line) are stored whole, with a second file that adds the
government's id to each row. The card reads four of them:

| Table                                                      | What the card takes                                       |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| [`kkkd-2prb`](https://bythenumbers.sco.ca.gov/d/kkkd-2prb) | returns, 2017 to 2024                                     |
| [`22d8-yd9n`](https://bythenumbers.sco.ca.gov/d/22d8-yd9n) | returns, 2003 to 2016                                     |
| [`w4mn-kbdb`](https://bythenumbers.sco.ca.gov/d/w4mn-kbdb) | investment costs (the line "Investment Expense")          |
| [`tghp-v9pz`](https://bythenumbers.sco.ca.gov/d/tghp-v9pz) | administration costs (the line "Administrative Expenses") |

The other five (contributions, funding, liability) are stored for later cards. The funding table names each plan's actuary; it is kept as published
and not used on the card.

**Not in the files we could read: the plans' holdings by type,** such as stocks or bonds. The Controller's yearly workbooks have them, but the host
that serves those files refused us, so we stopped there.

## Result

**40 governments have these figures on the card:** 39 beside the federal survey's, and Emeryville on its own, because the survey has no reported
total for it. They have 49 of the 53 plans with a figure since 2020; 58 have any figure since 2003.

| Since 2020, plans that give            | Plans |
| -------------------------------------- | ----: |
| a 1-year return after investment costs |    50 |
| a time-weighted 1-year return          |    34 |
| a dollar-weighted 1-year return        |    30 |
| a return over 3 or 5 years             |    44 |
| investment costs                       |    42 |
| administration costs                   |    41 |

Four governments have a plan with a figure since 2020 but no card, because the federal survey has no reported total for them either: Berkeley (every
return is 0), Ripon (costs only), and Alameda and El Cerrito (a return of 1% with no investment income, see below).

## Rules

- **Two sources, never merged.** For the same plan and year the state and the federal survey mostly agree, and where they differ the card shows both, each under
  its source and year. Of 167 returns that both give, 145 equal the state's return after investment costs, 7 its time-weighted one, 9 are within one
  point and 6 differ. Of 171 investment costs, 142 are the same, 16 within 10% and 13 differ.
- **Every kind of return keeps its name.** Time-weighted and dollar-weighted returns are never put in one row of years without saying which is which.
- **Whose a plan is** is a list made by hand in the code (62 plans, three of them under two names). A new plan of a city or county stops the build.
  Plans of districts and of the state are in the stored files, not on a card. The plan of Los Angeles's water and power utility is marked as a
  separate body.
- **Zeros:** in the older returns file 276 of the 1,312 one-year returns of all plans are 0, too many to be real, so a 0 there counts as a blank. From 2017
  on a 0 is shown, with a note that it can mean none was reported. A cost of 0 counts as a blank in every year.
- **A return without investment income is noted** and never heads a card. El Cerrito files 1% for every year since 2018 for a plan that holds nothing, and
  Alameda, Richmond and Santa Barbara have such years. Eureka has them too, with returns that look real, so the note only says what the files list.
- **Returns that do not fit together are noted:** when two 1-year returns of the same plan and year are more than 5 points apart. Irvine's safety plan
  shows -14.4% and 10.44% for 2024; the first is what it gave for 2023 after costs.
- **Signs:** the state files investment costs as negative additions. The one amount with the other sign (San Diego's savings plan, 2017) is not a cost
  and is left out.
- **Odd returns stay as filed.** Since 2020 one is above 40% (San Clemente, 43% in 2021); the card says it looks unusual.
- **Only plans with a figure in the last five years** are on a card: the newest year in full, and the 1-year returns of all earlier years. Older costs and
  3- and 5-year returns are in the table below the card.
- **No plan is compared with another.**

## Next year

Run the three steps in the script's header. The addresses stay the same. If a table's columns change, or a new plan appears, the build stops and says so.
