# Local decisions on police surveillance technology, 2026

**What this is.** Every 2026 agenda item, in 561 U.S. cities and counties (66.8M people) whose
meetings Open Data Works indexes, that names license-plate readers, police drones, real-time
crime centers and police analytics software, gunshot detection, facial recognition, or a
surveillance ordinance. **753 items, 545 matters, 229 governments, 42 states, 40.6M people**
(342 items from the first pass, 411 added by the re-run over the 2026 backfill).
Each row in [`evidence.csv`](evidence.csv) links to the official record and to the raw copy we
stored. All 753 quotes were found word for word in that copy; 138 were re-fetched from the
government's platform on 2026-12-03 and 136 matched (Ledyard CT has since retitled two items). Method and limits:
[`README.md`](README.md). The file records what governments did; it does not rate it.

## By technology

| Technology                                      | Matters | Governments |
| ----------------------------------------------- | ------: | ----------: |
| License-plate readers (ALPR)                    |     329 |         172 |
| Drones, incl. drone as first responder          |      84 |          57 |
| Real-time centers and police analytics software |      45 |          28 |
| Surveillance ordinances and oversight           |      34 |          12 |
| Several at once                                 |      23 |          20 |
| Facial recognition                              |      19 |          12 |
| Gunshot detection                               |      11 |           9 |

Flock Safety is named in 200 matters; Axon 25, Peregrine Technologies 17, Motorola Solutions 13,
BRINC 9, SoundThinking 8, Skydio 7 (re-run rows only), Clearview AI 6.

## By state (governments with an item)

CA 40 · TX 27 · FL 17 · WI 16 · IL 12 · MI 10 · MN 10 · MA 8 · CO 7 · MS 6 · NC 6 · OH 6 · WA 6 ·
GA 5 · VA 5 · AZ 4 · MO 4 · NJ 4 · NY 4 · CT 3 · TN 3 · AL 2 · IA 2 · KS 2 · OK 2 · OR 2 · AK, AR,
DE, HI, ID, IN, KY, LA, ME, NE, NM, NV, PA, SC, SD, UT 1 each.
Per-state matters and rows: `python3 -I summary.py`.

## Patterns in the record

- **Buying and limiting run side by side.** 125 governments had a contract, renewal, grant or
  data-sharing item; 27 had an item to ban, end or defund a system; 35 had a use policy or
  rules item. 9 had both a purchase and a ban-or-end item.
- **Added by the re-run (January to September agendas), ban, end or pause, outcomes as recorded.**
  - Adopted or approved: Matanuska-Susitna Borough AK ordinance prohibiting ALPR (09-15,
    st-0345); Redmond WA council vote to end its Flock contract (07-21, st-0741); Appleton WI
    Flock termination recommendation (07-15, st-0754); Milwaukee Co WI resolution to remove Flock
    Condor and ALPR cameras from county parks, adopted as amended (10-01, st-0776); Ledyard CT
    motion asking the mayor to stop Flock data collection (09-23, st-0453); North Branch MN pause
    of its Flock installation 5–0 (08-12, st-0582); Harrisonburg VA's ALPR ban on first reading
    (09-22, st-0703), before the 10-13 adoption above.
  - By the title only: Roanoke VA approved an encroachment permit for police gunshot sensors 5–2
    (04-20, st-0731) and repealed it 7–0 (07-06, st-0732).
  - Other: Lynchburg VA's resolution on pausing its 15 fixed Flock cameras ended in a substitute
    motion (09-03, st-0723).
  - On the agenda, no outcome recorded: Fayetteville AR (09-29, st-0351), Medford MA's proposed
    face surveillance ban (six agendas, st-0517–0522), Monroe Co MI (st-0567), Ingleside TX
    (st-0673), Sedro-Woolley WA (st-0745), Bridgewater MA (st-0530, 0533).
- **Ban, end or defund: outcomes as recorded.**
  - Adopted: Harrisonburg VA ordinance prohibiting city procurement or use of ALPR (2026-10-13,
    st-0294); St Paul MN resolution calling on the city and Ramsey County to end Flock contracts
    (08-26, st-0174); Poughkeepsie NY R-26-66 ending its Flock relationship (10-20, st-0208);
    El Paso TX directions to stop new Flock contracts and remove fixed Flock cameras within 60
    days, approved as revised (09-15, st-0261–0264) and reaffirmed 8–0 (10-13, st-0265).
  - Reversed: Dane Co WI adopted a budget amendment removing the sheriff's Flock ALPR funding
    (04-16, st-0329), then reinstated $80,000 for an ALPR system (06-04, st-0335); a new ALPR
    contract award is on the County Board's 12-03 agenda (st-0340).
  - Failed: Toledo OH's request to terminate all Flock agreements failed passage four times on
    11-04 (st-0239, 0241, 0242, 0244); a motion on it also failed on 10-20 (st-0235).
  - Partly recorded: Wausau WI, an amendment to the resolution to stop using Flock data passed
    9–1 (10-27, st-0322); the final vote is not in our data.
  - On the agenda, no outcome recorded yet: Fayetteville AR, Springfield MA, Bridgewater MA,
    Washtenaw Co MI, Ledyard CT, Excelsior Springs MO, La Crosse WI, Milwaukee's Fire and Police
    Commission (held), Vallejo CA.
- **Rules instead of bans.** Milwaukee passed a charter ordinance on ALPR contracts 15–0
  (11-04, st-0316); Appleton WI adopted a resolution limiting ALPR use 11–1 (10-21, st-0300);
  Lebanon MO passed an ALPR ordinance and an MOU for monthly audits (st-0181–0183); Sunnyvale CA
  approved ALPR retention rules (04-21, st-0032).
- **Large purchases.** Harris Co TX approved Flock, Vigilant, SoundThinking (CrimeTracer,
  $4,959,500, st-0280), DroneSense and BRINC items; a $288,000 Clearview AI agreement drew no
  action (11-19, st-0291). Monterey Co CA approved $3,034,343 for Axon Air drones (st-0053).
  San Mateo Co CA approved a $3,386,218 Peregrine agreement (st-0055). Dallas TX had a
  $4,631,204.78 Verkada video-analytics agreement on three agendas (st-0252–0254), no outcome
  recorded.
- **Drones as first responders spread through grants.** Toledo (Ohio DOT grant), El Paso
  ($4,580,215.77 federal request), Madison ($200,000 COPS microgrant), Harris Co ($199,850 DOJ
  application), Hernando Co FL, Riverside CA ($1,000,000 COPS award, also for a real-time
  center). Parker CO (6–0) and Pigeon Forge TN (5–0) approved programs; a Joliet IL committee
  recommended a citywide contract 3–0.
- **Oversight under surveillance ordinances.** Boston and Madison received annual surveillance
  reports; Medford MA (a fire-department drone policy) and Salem MA (temporary event cameras)
  put uses before the council under their ordinances; Vallejo's Surveillance
  Advisory Board discussed a draft audit plan; Bridgewater MA has a proposed "Municipal Surveillance
  Technology" ordinance; Denver has a surveillance task force and policy update.
- **Facial recognition and gunshot detection are rare on agendas:** 19 and 11 matters. Fresno CA
  passed a resolution supporting facial recognition at City Hall (st-0008); Orange Beach AL has
  a Clearview AI agreement on its 12-01 agenda (st-0002). Denver approved a second
  amendment to its SoundThinking agreement (st-0065); Milwaukee accepted a state gunshot-location grant 14–0 (st-0319).
  The re-run adds Clearview AI renewals in North Port FL (approved, st-0460) and Amarillo TX
  (st-0653), Maui Co HI's Bill 112 on facial recognition (st-0485), Vallejo's facial-recognition
  policy subcommittee, and ShotSpotter agreements in Macon-Bibb GA ($524,000 a year, st-0483) and
  Newark NJ (up to $1,868,893 a year, st-0622).

## What this does not cover

Titles only (not attachments or minutes); Legistar, CivicClerk and eScribe agendas from January
2026 after the re-run; 561 of about 17,000 governments with a meetings page; outcomes
blank where the platform has not recorded one. Items that only record public comment are left out. Counter-drone systems, body cameras and plain
security cameras are left out.
