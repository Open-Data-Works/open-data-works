# Voters and turnout: the EAC's election survey per government

How many people voted on November 5, 2024, and how many were registered, for each county, or for each
city and town in the seven states that report that way. On the government page as the **Voters and
turnout** card of "The numbers". Code: `core/src/voter-turnout.ts`, `scripts/load-turnout.mjs`; data:
`workers/api/src/data/voter-turnout.json` (no D1 table, no migration).

- **Source:** U.S. Election Assistance Commission, Election Administration and Voting Survey (EAVS).
  Public domain, no key, and robots.txt allows the files. Fetched 2026-12-23.
- **Three files:** the 2024 survey gives the numbers. The 2022 and 2020 surveys are used only to test them.

| Survey      |     Bytes | sha256                                                             |
| ----------- | --------: | ------------------------------------------------------------------ |
| 2024 (V2)   | 2,119,187 | `4073b9f48e1791d44a78ddc543379f6c040c31ce733dfa47676330b4d7f6d6df` |
| 2022 (V1)   | 2,048,232 | `f056ab626d85a663551c520c78d30498244c46b2641e64c5078fade4cc03a73a` |
| 2020 (V1.2) | 2,037,428 | `c7a4041364cb14f0bb0679db68dd0ed7449feaf52ccfccd8f1052afa6ac94bc6` |

## Result

|                                            | Governments |
| ------------------------------------------ | ----------: |
| With a row                                 |       6,347 |
| Show both voters and registered            |       6,228 |
| Show voters only                           |          62 |
| Show registered only                       |          33 |
| Have a row but show no number, and say why |          24 |
| Of all these, with a count held back       |          60 |

6,412 of the 6,461 rows match a government. The other 49 are Alaska (one row for the whole state), five
territories, Maine's and New Hampshire's unorganized places, three tribal voting districts, Kalawao County
(Hawaii), one row for Maine's overseas voters, and three new Wisconsin villages our Census list does not have (Greenleaf, Lisbon, Rib Mountain).

Every city and township outside the seven town states has no row of its own. Its page says the numbers
are on the county's page.

## Rules that keep a wrong number off the page

1. **A code is not enough; the name must agree.** Old Town and Old Orchard Beach, Maine, have each
   other's codes. Chebeague Island has a made-up one, and Yorkville, Wisconsin a wrong one.
2. **A count that does not fit the place is held back, and the card says so.** A registered count is held
   when it is far from both earlier surveys (over 1.5 times, either way) and also far from what the
   place's size suggests. A voter count is held when it fits neither the registered voters nor the last
   presidential election. When almost everyone on the list would have voted, far above the state's usual
   share, the count that changed by a quarter or more is held.
   We never move a number to the place it seems to belong to.
3. **Seventeen Vermont rows are out of line.** From Salisbury to St. Johnsbury, each row carries another
   town's numbers: St. Albans Town's row has South Burlington's 17,485 registered voters. The same happened in 2020,
   but not in 2022. All seventeen are held, also those that look right by chance.
4. **A missing number is "Not reported", with the file's own reason, never 0.**
5. **Two shares, each with what it is a share of**, and only from the same row: of all registered, and of
   active registered. No share when more people voted than were registered. No ranking.
6. **Cities with their own election board** (six in Illinois, and Kansas City, Missouri) are shown apart,
   and the county's card says its row leaves them out.
7. **Rows are added up only for one government's parts:** New York City's boroughs, New Hampshire's
   wards. If one part is missing, the total is missing.
   A merged city and county (Indianapolis, Louisville and nine more) counts the voters of 130 other
   cities and towns inside it. Its card says so, and their pages point to it.
8. **What an election office wrote about its own totals is quoted on the card.** 29 rows have such a note
   (`OFFICE_NOTES`). Jefferson County, Texas has 147,938 registered in the file, and its office wrote
   143,961. We show the file's count and the note beside it. Notes on questions we do not show are left out.

### Held back in the 2024 file

| State | Governments                                                                                                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------- |
| CT    | registered: Stratford, Windsor, Windsor Locks, Somers; voters: Clinton, East Hartford, East Windsor, Woodstock                         |
| IL    | registered: Boone and Morgan counties; both counts: Christian and Logan counties                                                       |
| MS    | registered: Jefferson and Jefferson Davis counties (they look swapped)                                                                 |
| MO    | voters: Laclede and Phelps counties                                                                                                    |
| OH    | registered: Tuscarawas County                                                                                                          |
| AR    | voters: Ouachita County                                                                                                                |
| SD    | voters: Potter County                                                                                                                  |
| VA    | voters: Appomattox County                                                                                                              |
| VT    | the 17 rows above; voters in 16 more towns, such as Lunenburg (2 voters of 1,238 registered)                                           |
| WI    | voters: Fence, Long Lake, Prescott (0 of 3,020) and the Town of Trempealeau; both counts: towns of Bloomfield, Lisbon and Rib Mountain |

That a count does not fit is what we see, not proof that it is wrong. Some small towns may be right. The
card says it does not fit and links to the survey.

## What the page cannot say

- **The share of citizens who voted.** Voter lists hold people who moved or died, so the survey's authors
  warn against shares of registered voters. The card says this beside the number.
- **How one state compares with another.** States differ on who counts as inactive or registered. Thirteen
  states' notes are shown on their cards (`TURNOUT_STATE_NOTES`).
- **Why a count changed.** Where one of the counts of 2020 and 2024 is more than 1.25 times the other, both are
  shown, and the note says that the change may be real or a count may be off. Lawrence County, Missouri: 23,178, against 17,993 in 2020.
- **The official result.** Election offices fill in the survey months later.

## Run it again

```bash
node projects/gap-map/scripts/load-turnout.mjs download --dir DIR
node projects/gap-map/scripts/load-turnout.mjs build --dir DIR \
  --governments General_Purpose.csv --states national_place_by_county2020.txt --joins joins.jsonl
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-turnout.mjs store --dir DIR
```

The next survey (2026) comes in mid-2027. It is a midterm, so compare voters with 2022, and look for
rows out of line first: `MISPLACED_ROWS` is about the 2024 file only.
