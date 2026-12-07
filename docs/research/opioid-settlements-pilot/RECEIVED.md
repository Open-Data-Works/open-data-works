# Opioid settlement money received vs spent, per government (2026-12-04)

The pilot ([`README.md`](README.md)) found what local governments _decided_ about opioid
settlement money in their 2026 agendas. This adds what they _received_, from the publishers that
list payments per government, and joins the two:
[`received_vs_spent.csv`](received_vs_spent.csv).

**Short answer: per-government receipts are public in a bulk file for only three states (MN, NY,
OH), and only MN covers more than one early round.** The national administrator publishes state
totals only. The two states with the most pilot evidence after California (TX, NC) and California
itself publish per-government figures only behind a dashboard or a bot wall.

## Which states publish per-government payments (survey, 2026-12-04)

Ranked by local governments covered with a bulk file reachable without a wall. Every host's
robots.txt was read first; nothing was worked around. The loader reads robots.txt again on every
run and keeps the host's Crawl-delay (at least 11 s) before each of its two GETs.

| Publisher                                                                                                                                                                   | Governments                                               | What the amounts are                                                                                                            | Format, access                                       | Loaded                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------- |
| National administrator (BrownGreer), Ohio Distributor payment 1 breakdown, on [nationalopioidsettlement.com/states/ohio](https://nationalopioidsettlement.com/states/ohio/) | 528 (85 counties, 317 cities and villages, 126 townships) | Each subdivision's share of the Distributor year 1 local payment, "final for payment" 2022-06-23. One round of one settlement   | PDF, open                                            | yes: `opioid_oh_distributor_payment1`    |
| Minnesota AG, [Opioid Settlement Payment Amounts](https://www.ag.state.mn.us/Opioids/SettlementAllocation.asp)                                                              | 120 (87 counties, 33 cities)                              | Allocation share × payment notice, per round of 9 settlements 2022-2038; the AG highlights rounds received (through March 2026) | XLSX, open                                           | yes: `opioid_mn_ag_payments`             |
| New York AG, [initial payments](https://ag.ny.gov/initial-payments)                                                                                                         | 63 (57 counties, NYC, 5 cities)                           | Distributors year 1 "made in April 2022"; four more tables are 2022 estimates                                                   | HTML, open                                           | yes: `opioid_ny_ag_initial_payments`     |
| National administrator dashboards (Distributor/Janssen, Allergan/Teva, as of 2026-09-01)                                                                                    | none (state totals)                                       | Per state: beneficiaries eligible and paid, total allocated and paid                                                            | PDF, open                                            | yes: state level only                    |
| Texas Comptroller, political subdivision disbursements                                                                                                                      | 1,400+                                                    | Actual disbursements                                                                                                            | Tableau Public dashboard only; export behind AWS WAF | no (walled)                              |
| North Carolina CORE-NC, payment schedule and past spending                                                                                                                  | 100 counties + cities                                     | Payment schedule is _estimated_; spending from annual reports                                                                   | Tableau Public only; export 404 behind AWS WAF       | no (walled)                              |
| California DHCS, OSF payment information                                                                                                                                    | ~290                                                      | List of payments                                                                                                                | Incapsula bot wall on the whole site                 | no (walled)                              |
| Pennsylvania Opioid Trust                                                                                                                                                   | 67 counties + litigants                                   | Annual court reports give category totals; per-county data in an ArcGIS app                                                     | PDF aggregates, ArcGIS                               | no (no bulk per-government file)         |
| New Jersey                                                                                                                                                                  | 21 counties                                               | One FY report PDF per county                                                                                                    | 21 PDFs                                              | no (follow-up)                           |
| Michigan AG                                                                                                                                                                 | counties, municipalities                                  | "Payment estimator": estimates only                                                                                             | XLSX                                                 | no (estimates)                           |
| Wisconsin                                                                                                                                                                   | 71 counties, 16 cities                                    | Spending reports to the Joint Finance Committee                                                                                 | PDFs                                                 | no (follow-up)                           |
| Florida, Ohio, others                                                                                                                                                       | many                                                      | Allocation exhibits in the state MOUs: an expected _share_, never money received                                                | PDF exhibits                                         | no (could be an "expected share" column) |

Not ingested, cited only: OpioidSettlementTracker.com (CC BY-NC-SA) and KFF Health News.

## Method

1. Each file is stored raw in R2 and registered in `source_snapshots`; the loader re-downloads it
   and refuses to load unless its sha256 equals the stored copy (`scripts/load-opioid-payments.mjs`).
2. Parsers in `projects/gap-map/core/src/opioid-payments.ts` shape it into `src_opioid_payments`
   (one row per recipient, settlement and round) or `src_opioid_state_payments`. Each parser
   checks the file against itself: the NY page's table headings and its "were made in April 2022"
   note; each dashboard table's state rows against its Totals row; each Ohio payment against the
   recipient's share of the stated $8,642,447.54 (to the cent for places; at least the share for
   counties, which also get redirected shares).
3. Every amount says what it is (`amount_kind`): `paid`, `computed_from_notice` (allocation share ×
   payment notice), or `projected`. Only the first two count as received.
4. A recipient is linked to a government only when its name, read as the county, municipality or
   township it says it is (and inside the county Ohio lists), names exactly one active government.
   Nothing is guessed: MN 120/120, NY 63/63, OH 526/528 recipients link. Not linked: **Grove City
   City** (Franklin County; the Census lists it as "CITY OF GROVE", id 202328, so the name does not
   match) and **Gallipolis Village** (the Census has the City of Gallipolis). Both are left
   unlinked rather than guessed.
5. [`received_vs_spent.mjs`](received_vs_spent.mjs) joins the received totals to `evidence.csv`
   by government id. Before the live load it reads the raw files (`--from-files`); after it, the
   D1 export from [`received.sql`](received.sql) (`--received-json`) must give the same rows.

## Result

[`received_vs_spent.csv`](received_vs_spent.csv): 872 governments, the union of the pilot's 171
and the 709 linked payment recipients. `limited_by` says which layer limits each row:

| `limited_by`                | Governments | Meaning                                                                                                                                                                    |
| --------------------------- | ----------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none`                      |           2 | Both sides, and the payment file covers every round received so far (MN)                                                                                                   |
| `partial_payment_record`    |           6 | Both sides, but the payment file is one 2022 round (NY, OH): received is a floor                                                                                           |
| `no_decision_in_agendas`    |          23 | Payment record; ODW has its agendas but found no settlement decision in 2026                                                                                               |
| `no_agenda_data`            |         678 | Payment record; ODW has no agendas loaded for it                                                                                                                           |
| `no_linked_payment_record`  |           3 | Pilot decisions in MN/NY/OH but no linked payment row: Mount Vernon NY and Smithtown NY are not direct-pay recipients; Grove City OH is listed but not linked (see Method) |
| `no_payment_file_for_state` |         160 | Pilot decisions in a state with no bulk per-government payment file                                                                                                        |

With both sides: Freeborn and Wright counties (MN, complete); Ontario and Sullivan counties (NY)
and Canton, Chardon, Fairfield and Moraine (OH), partial.

## Read it with care

- **Not a ratio.** Received is cumulative since 2022 (MN) or a single 2022 round (NY, OH);
  decisions are 2026 agendas only. `received_in_loaded_files` for NY and OH is a floor, not a
  total (`received_covers` says what each covers). Canton OH shows $42,401 received against
  $389,260 of 2026 spending decisions because only Ohio's first Distributor payment is public per
  government.
- MN amounts are the AG's computation (allocation share × payment notice), rounded here to the
  cent; the AG asks readers to verify receipts with each jurisdiction. A round counts as received
  only when its column in the sheet's summary header is blue, as the workbook's note says; the
  workbook uses green ("accelerated") and orange ("earlier payment cycle") for other notes.
- The MN Endo sheet labels its subdivision column "Payment 1 (June 2022)" while its own summary
  says September 2024; `round_date` keeps the subdivision label (2022-06).
- Spending amounts are as each agenda item states them (see the pilot's caveats).
- The state dashboards (`src_opioid_state_payments`) are context only; they name no local
  government.
