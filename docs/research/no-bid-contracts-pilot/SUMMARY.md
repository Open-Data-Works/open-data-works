# No-bid and emergency contracts in local agendas: summary (2026-12-03, re-run after the 2026 backfill)

ODW read the 2026 agenda items of the governments it has loaded from Legistar, CivicClerk and eScribe and found **3,750 contract decisions in 256 governments (38 states, 46.9M people)** whose own official record says the contract skipped normal competitive bidding. Every row quotes the record word for word and points to the stored copy of the platform answer it came from. Full file: [`evidence.csv`](evidence.csv); method and limits: [`README.md`](README.md).

| Route stated in the record               | Decisions | Governments | Amount stated | Basis quoted |
| ---------------------------------------- | --------: | ----------: | ------------: | -----------: |
| Sole or single source                    |       728 |         111 |           519 |          686 |
| Emergency procurement                    |       327 |         112 |           157 |          304 |
| Bidding waived or exempted               |       475 |          53 |           275 |          464 |
| Cooperative / piggyback / state contract |     1,984 |         153 |         1,528 |        1,981 |
| Change order or amendment adding >= 25%  |       236 |          35 |           230 |            - |

"Basis quoted" counts rows with a verbatim excerpt of the stated basis; for most rows it is only the label itself ("sole source", "Section 3(a)(xxi)", "via: State Contract"), not a reason. Amounts are as stated: caps, annual figures, estimates or increases. They are **not summed and not comparable** across rows.

## Largest stated amounts per route

| Row     | Government      | Route        | Vendor                                                                                         |  Amount stated | What                                            |
| ------- | --------------- | ------------ | ---------------------------------------------------------------------------------------------- | -------------: | ----------------------------------------------- |
| nb-1511 | Dallas TX       | sole_source  | AT&T Enterprises, LLC                                                                          | $28,242,272.05 | 9-1-1 software maintenance and network support  |
| nb-1856 | Harris TX       | sole_source  | Electronic Transaction Consultants, LLC                                                        |    $14,500,000 | toll collection back office system              |
| nb-0677 | Dekalb GA       | emergency    | Ruby-Collins, Inc.                                                                             | $32,371,087.00 | Wastewater facility membrane buildout           |
| nb-0676 | Dekalb GA       | emergency    | Ruby-Collins, Inc.                                                                             | $10,989,000.00 | Wet weather pumping storage                     |
| nb-2277 | Fresno CA       | bid_waiver   |                                                                                                |   $160,169,695 | Behavioral health master agreement              |
| nb-2298 | Fresno CA       | bid_waiver   |                                                                                                |   $140,000,000 | Inpatient psychiatric hospital master agreement |
| nb-1539 | Dallas TX       | cooperative  | Playcore Wisconsin, Inc. dba GameTime c/o Cunningham Associates, Inc. dba Cunnigham Recreation | $33,037,197.00 | Park and recreation equipment and installation  |
| nb-1515 | Dallas TX       | cooperative  | Terralogic Solutions, Inc.                                                                     | $26,774,610.57 | Data center relocation and managed services     |
| nb-2358 | Napa CA         | change_order | HDR Engineering                                                                                |    $17,846,772 | Engineering services amendment                  |
| nb-0279 | Contra Costa CA | change_order | Summit Food Service, LLC.                                                                      |    $12,000,000 | Detention facility food service                 |

## What to keep in mind

- **A few governments dominate.** Harris TX 316, Dupage IL 164, Bergen NJ 124, Contra Costa CA 98, Westchester NY 94: 796 of 3,750 rows (21%). They write the route into the title (Harris County's "sole source exemption", Westchester's "exempt from procurement", Bergen County's "via: State Contract"). Counts compare agenda-writing habits as much as purchasing.
- **Cooperative purchases are legal and usually competed once,** by the agency that let the master contract. They are listed because the buying government ran no competition of its own.
- **Votes:** 664 rows carry a recorded vote count; 12 of those had a no vote. The other 3,086 rows have no per-member vote in the record.
- **Checks:** 59/60 rows right in a hand check against the full record; 348 rows' source files fetched again live (178 files, 0 walls): 21 byte-identical, 157 with every quote still present, 0 missing.
- **Re-run after the 2026 backfill:** 1,709 rows (from nb-2042) were added from agenda items ODW loaded after the first pass (mostly the Jan-Sep 2026 backfill); a seeded sample of 88 of them (25 source files) was fetched again live: 8 byte-identical, 17 with every quote still present, 0 missing or refused. The re-run's hand read was done by one reader.
- Only the 561 governments (of 38,736) whose agendas ODW loads from Legistar, CivicClerk and eScribe, skewed to larger places. Titles and action text only; staff reports and attachments were not read.
