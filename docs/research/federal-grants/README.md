# Federal grants: USAspending per government

Direct federal grants awarded to each county, city, village, town and township in one federal fiscal
year. On the government page as the **Federal grants** card of "The numbers". Code:
`core/src/federal-grants.ts`, `scripts/load-grants.mjs`; data:
`workers/api/src/data/federal-grants.json` (no D1 table, no migration).

- **Source:** USAspending.gov, `POST /api/v2/download/transactions/`, award types 02 to 05, all
  recipients, October 2024 to September 2025. Public domain, no key. Fetched 2026-12-23.
- **Two files**, because one download stops at 500,000 rows:

| Actions dated            |    Rows |       Bytes | sha256                                                             |
| ------------------------ | ------: | ----------: | ------------------------------------------------------------------ |
| 2024-10-01 to 2025-03-31 | 295,969 |  77,547,363 | `ab84ecff4be9950eeffc2ac5df76e78b40702074811d89a08e2200a2d47f4dba` |
| 2025-04-01 to 2025-09-30 | 457,169 | 119,691,929 | `947655dcb6094e9668e982bbae6c3e8554f56c1903e722da0ddf1c1c985474d7` |

- **Raw files:** not in R2 yet. The api accepts source `usaspending_grants` only once this code is
  deployed. USAspending hides individuals' names, but up to 4 rows filed under "individual" still carry
  one, so storing waits for the chief's decision. The page data has only government ids, dollars and
  program titles.

## Result

|                                                    | Governments |
| -------------------------------------------------- | ----------: |
| Show a total                                       |       4,358 |
| Net of zero or less: "Not shown", with reason      |         837 |
| All other governments: "Not matched", never "none" |    the rest |

29,779 of the 753,138 grant actions match a government, for $28.45 billion net. Washington DC is
$4.51 billion of that, because it also gets the grants a state gets; its card says so. Most other
actions go to states, universities, nonprofits and separate local bodies.

## Rules that keep a wrong number off the page

1. **Never filter the download by recipient type.** The first study asked for local-government
   recipients only and missed over a third of the money: HUD and others record cities under another
   type. Indianapolis came to $35 million instead of $55 million.
2. **Match on name, state and county.** The directory's own names are the reference
   (`core/src/same-name-guard.ts`). A town and a village of one name are never swapped. A match outside
   the recipient's county is refused when that county has a government of the same name: Superior
   Charter Township's $1.4 million had landed on Superior Township, 300 miles north.
3. **The recipient id (UEI) carries the unclear rows.** Once an id is matched by name, its other rows
   follow, however they are spelled.
4. **Separate bodies are left out**, even when the city is their recorded parent: housing authorities and
   commissions, school districts, utilities, hospitals, companies, planning commissions, volunteer
   fire companies, joint city-county bodies, Louisiana sheriffs, tribes. A word such as "College" or "District" counts
   against a name only outside the place name, so College Station and Indian River County match.
5. **A net of zero or less is not shown as a number.** It means cuts to earlier grants were as large as the
   new awards.
6. **Programs that add up to more than the total** get a line saying grants in other programs were cut.

## Checks

| Check                                                                                            | Result                                              |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| **The card's numbers:** a blind reader on a different model, from the official files             | 67 of 68 (`docs/audits/numbers-grants-2026-12-23/`) |
| **Totals:** ours against USAspending's own totals for the same recipient ids (`check_totals.py`) | 60 of 60 (seed 20270105)                            |
| **Arithmetic:** an independent review recomputed every matched government from the raw files     | 5,126 of 5,126                                      |

The review read an earlier build and found wrong matches, which are now fixed and tested: Washington DC,
College Station and Utah's "City Corporation" names were missed, and some housing commissions
were counted as their city. The blind check uses the final build.

## What the page cannot say

- Federal money passed through the state is not included, and it can be the larger part.
- These are awards, net of cuts, not payments or spending.
- A department listed under a name without its government's name, and with no parent recorded, is
  missed. So a total can be too low, and the card says so.
- Loans, contracts and direct payments to people are not grants and are not counted.

## Run it again

```bash
node projects/gap-map/scripts/load-grants.mjs download --year 2025 --dir DIR
node projects/gap-map/scripts/load-grants.mjs build --year 2025 --dir DIR \
  --governments General_Purpose.csv --states national_place_by_county2020.txt --joins joins.jsonl
python3 -I docs/research/federal-grants/check_totals.py joins.jsonl \
  projects/gap-map/workers/api/src/data/federal-grants.json 20261231 60
# after the code is deployed, and only once storing is approved:
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/load-grants.mjs store --year 2025 --dir DIR
```
