# Local energy siting actions: what 97 governments did (pilot, 2026)

**What this is.** A test of whether public meeting records can show, with proof, how local
governments handle the siting of utility-scale solar, wind, battery storage, transmission,
substations, gas generation and pipelines. We searched the titles of 577,552 agenda items from 561
governments (meetings January to December 2026) and kept only actions we could confirm word for
word in the official record. Every number below is computed from [`evidence.csv`](evidence.csv)
by [`summary.py`](summary.py).
Method and limits: [`README.md`](README.md).

**Headline.** 243 confirmed actions in 97 governments in 29 states (22.7 million residents), dated
2026-01-05 to 2026-12-07. The first pass (81 actions in 42 governments) was extended after a
backfill added January to September 2026 history: 801 new keyword hits were read by hand, and 274
items in 162 new actions checked out against the stored platform answers. In the first pass 92 of
the 100 hand-picked candidates checked out; the other 8 were out of scope or a false keyword
match, not errors of fact.

## By technology

| Technology                                        | Actions | Governments |
| ------------------------------------------------- | ------- | ----------- |
| Solar                                             | 91      | 37          |
| Battery storage (BESS)                            | 59      | 39          |
| Substations                                       | 24      | 16          |
| Transmission lines                                | 23      | 14          |
| Mixed (e.g. solar + storage)                      | 23      | 19          |
| Pipelines (gas and oil)                           | 11      | 3           |
| Wind                                              | 5       | 5           |
| Other generation (thermal, nuclear, unnamed fuel) | 5       | 5           |
| Gas power plants                                  | 2       | 1           |

## By kind of action

| Action                                                              | Actions | Governments |
| ------------------------------------------------------------------- | ------- | ----------- |
| Project under review, no outcome published yet                      | 63      | 26          |
| Approved                                                            | 44      | 25          |
| Zoning or siting rules (ordinances, bans, fees)                     | 33      | 21          |
| Moratorium or permit extended, or proposed for extension            | 20      | 14          |
| New moratorium proposed                                             | 10      | 8           |
| Resolution against, or seeking more review of, a project            | 5       | 5           |
| New moratorium adopted                                              | 2       | 2           |
| Denied                                                              | 1       | 1           |
| Withdrawn                                                           | 1       | 1           |
| Other (agreements, bonds, updates, executive sessions, state cases) | 64      | 38          |

## By state

| State          | Governments | Actions | Approved / denied / withdrawn | Moratorium actions | Rules  |
| -------------- | ----------- | ------- | ----------------------------- | ------------------ | ------ |
| CA             | 11          | 17      | 2                             | 5                  | 2      |
| NY             | 10          | 30      | 2                             | 8                  | 5      |
| TX             | 8           | 19      | 5                             | 0                  | 0      |
| MN             | 8           | 11      | 2                             | 0                  | 2      |
| VA             | 5           | 15      | 2                             | 0                  | 4      |
| WI             | 5           | 7       | 1                             | 0                  | 0      |
| CO             | 4           | 18      | 11                            | 1                  | 2      |
| IL             | 4           | 13      | 4                             | 0                  | 7      |
| FL             | 4           | 10      | 5                             | 0                  | 2      |
| MO             | 4           | 7       | 2                             | 1                  | 0      |
| GA             | 3           | 7       | 0                             | 6                  | 1      |
| WA             | 3           | 5       | 0                             | 1                  | 1      |
| MA, MI, NC     | 3 each      | 3 each  | 0                             | 1 (MI)             | 1 (MA) |
| NV             | 2           | 15      | 4                             | 0                  | 0      |
| NM             | 2           | 9       | 1                             | 0                  | 0      |
| TN             | 2           | 7       | 0                             | 0                  | 2      |
| KS             | 2           | 4       | 1                             | 1                  | 1      |
| AK             | 2           | 2       | 1                             | 0                  | 0      |
| MD             | 1           | 20      | 0                             | 0                  | 0      |
| IA             | 1           | 7       | 0                             | 0                  | 3      |
| ID             | 1           | 3       | 0                             | 0                  | 0      |
| OH, SC         | 1 each      | 2 each  | 1 (OH), 2 (SC)                | 0                  | 0      |
| ME, MS, UT, VT | 1 each      | 1 each  | 0                             | 0                  | 0      |

## Patterns in the record

- **Battery storage draws the most local attention.** 39 governments acted on BESS, more than on
  any other technology. The only two adopted moratoria in the data cover storage: Jackson Co (MO)
  adopted a 180-day moratorium on data center and BESS applications, and Manlius (NY) a 6-month
  BESS moratorium. Smithtown (NY) adopted another extension of its BESS moratorium; Baldwin Park
  and Morgan Hill (CA), Riley Co (KS), Sedro-Woolley (WA) and West Bloomfield Township (MI) put
  new moratoria on their agendas.
- **Counties are writing storage and siting rules.** 33 rules actions in 21 governments: BESS
  codes in DuPage Co (IL), Isle of Wight Co (VA) and Delta Co (CO, replacing its moratorium);
  floating solar rules in Collier Co (FL); road use fees for solar fields in Pueblo Co (CO);
  transmission line setbacks in Chesterfield Co (VA); gas-fired generation in Linn Co (IA).
- **The largest projects in the data are western solar permits decided by counties.** Pueblo Co
  (CO) approved Buffalo Bur Solar: 540 MW of solar and up to 1,200 MW of storage on about 2,750
  acres. Clark Co (NV) approved use permits on a 5,131.7-acre portion of a site; Washoe Co (NV)
  records a Planning Commission approval of up to 450 MW of solar and 200 MW of storage.
- **Permits age and get re-decided.** 20 actions extend or propose to extend an approval or a
  moratorium. Isle of Wight Co (VA)'s Planning Commission voted 7-2 to deny a one-year extension
  for a 71 MW, 637-acre solar project; Pueblo Co (CO) granted a second 24-month extension for a
  198 MW solar and storage permit and confirmed a 2014 permit with new conditions.
- **Local governments push back through resolutions.** 5 actions oppose a project or ask for more
  review, among them Fredericksburg (TX) on the Marshall Springs solar and storage project,
  Sedro-Woolley (WA) on the Goldeneye BESS and Faribault (MN) on a 345 kV route permit.
- **Where the state decides, the local record is thin.** In 12 actions (4 governments) a state
  body holds the siting decision: El Paso (TX) took up five utility certificate cases in executive
  session; Kent Co (MD) heard reports and notices on state CPCN solar cases; Butte Co (CA) was
  asked for feedback on a community benefits agreement for a project the state will permit.
- **Agendas run ahead of outcomes.** 116 of the 243 actions have no published outcome yet.

## Caveats

Title search only. All three platforms now cover January to December 2026, but coverage differs by
state, so states are not comparable as rates. Decisions made by state siting boards are not
counted. The re-run's actions were checked against the stored platform answers (and a seeded
sample against the live platform), not against agenda PDFs. One reader classified every action.

## What it would take nationally

The same steps run weekly over all indexed governments cost CI minutes, not money. Coverage grows
with full-text search of meeting packets, the AgendaCenter and self-hosted portals, and a list of
developer and project company names (started in [`companies.csv`](companies.csv)).
