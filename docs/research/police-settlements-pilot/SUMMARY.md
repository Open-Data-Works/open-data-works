# Police, sheriff and jail settlements in 2026 agendas: pilot summary

Open Data Works read the 577,552 live 2026 agenda items it holds for 561 U.S. local governments
(49 states, 66.8M people) and looked for
decisions to settle or pay claims against police departments, sheriff's offices and jails. Every
decision in `evidence.csv` quotes the government's own published record, and that record is stored byte for byte.

## What we found

- **40 decisions in 9 governments** (2,930,965 people) settled or paid
  claims tied, in the record itself, to a police department, sheriff's office, jail, or a named
  officer. They cover 27 lawsuits or claims.
- **$13,568,500 stated in all** across the 34 decisions that state an amount:
  police $4,173,500 (30 decisions), sheriff $1,020,000
  (4), jail $8,375,000 (6). All 6 jail decisions are Oklahoma
  County's; its jail is run by the Oklahoma County Criminal Justice Authority, the defendant in five.
- **Largest:** COUNTY OF OKLAHOMA approved $6,000,000 in case
  CIV-2023-005-D (2026-08-26, ps-0034).
- **Denver** accounts for 25 decisions and
  $4,426,500. Each of its council resolutions
  pays one claimant from the "liability claims" account and says which department the claim
  involves (6 more Denver payments in the same months involved other departments
  and are not counted). One federal case (22-cv-01343) was paid as 13 separate resolutions at one meeting,
  $2,865,000 in all.
- **What the claims alleged is rarely on the agenda.** 39 of 40
  decisions do not say; 1 states it (excessive force: 1).
- **39 of 40 passed** on the platform record (1 with no recorded outcome). 6 have a per-member roll call in the platform record.

## What we could not see

- **1747 other settlements and judgments** name only the parties or the case ("Proposed
  settlement in the case of X v. County"). Some of them may be police claims; the agenda item does
  not say, so they are not counted.
- **81 closed-session items** mention police, a sheriff or a jail (lawsuits, claims, and some
  labour talks) without stating any settlement, and **44** items hire or extend counsel,
  defence or experts where the item mentions police, a sheriff or a jail. They show cases are
  active, not what they cost.
- Coverage is uneven: only governments on Legistar, CivicClerk and eScribe, skewed to larger places.

## How it was checked

- Every quote was found word for word in the platform answer ODW stored (R2 + `source_snapshots`,
  sha256 matched).
- The first pass's 24 source answers were fetched again live with robots.txt obeyed (5 s apart):
  24 of 24 were byte-identical to the stored copy. The re-run's 10: 5 byte-identical,
  5 changed bytes (CivicClerk stamps the time) with every quote still in the live answer.
- Every kept item was read by a person. Names of private people are removed from quotes
  (`[name removed]`); the official record each row links to has them. No other personal details are recorded.

Files: [`evidence.csv`](evidence.csv) (one row per decision), [`excluded.csv`](excluded.csv)
(942 first-pass candidates set aside, by reason), [`rerun_triage.csv`](rerun_triage.csv) (the
re-run's 1200 new candidates, 1190 set aside), [`README.md`](README.md) (method and limits).
