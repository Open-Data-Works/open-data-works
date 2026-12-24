# Pilot: local data-center approvals, deals and secrecy signals (2026-12-02, re-run 2026-12-03)

Read-only research. No D1 writes, no LLM calls, nobody contacted. First pass 2026-12-02, re-run
over the 2026 agenda backfill on 2026-12-03 (below). Search window: 2024-12-01 to 2026-12-02;
the evidence's meeting dates run from 2024-12-17 to 2026-12-09 (agendas posted ahead of a meeting).
**Canonical evidence: [`datacenter_evidence.csv`](datacenter_evidence.csv)**: 298 items in 217
governments, 39 states (39.5 million people), each with its official link, source document and a
stored snapshot (see "Privacy pass", "Combined dataset" and "Re-run after the 2026 backfill" below). One-page
summary for funders and journalists: [`SUMMARY.md`](SUMMARY.md). The pilot's own file,
`evidence.csv`, and the follow-up's `evidence_company_names.csv` are kept as inputs.

## Privacy pass (2026-12-23)

This public folder holds no names of private people. On 2026-12-23 every file was read again:

- **28 rows removed** from `datacenter_evidence.csv` because they only recorded a resident's
  comment, letter or request (with their excerpt files, and the 25 matching rows of `evidence.csv`
  and `evidence_company_names.csv` and one of `additions.csv`; `rerun_triage.csv` marks their items `removed`). Row ids are
  not reused, so there are gaps.
- **4 rows added** (dc-0323 to dc-0326), each an official agenda item the re-run had folded into a
  removed row: moratorium items at Romulus MI and Brownsville TX (proposed; the agenda shows no
  adoption), a Cass Co MI resolution and a West Bloomfield MI presentation. Boone NC (dc-0131) is
  no longer counted as adopting: its row rested on a resident's words. `rerun_triage.csv` points
  the other folded items at a remaining row.
- **1 quote redacted:** dc-0091 (a private applicant's name).
- **Excerpts trimmed:** `snapshots/*.txt` hold the quoted passage only. The text around a quote,
  kept until now, could name speakers. Each file still carries the source link and sha256.
  `snapshots.csv` and `archive.csv` still list the removed rows' documents, as provenance.

The current file: 298 rows, 217 governments, 39 states, 39.5 million people; 45 governments adopted
a moratorium and 91 worked on zoning rules. **The sections below describe the two runs as they
were on their dates, so their counts are higher.** `scripts/research-privacy.mjs` now checks this
folder on every pull request.

## Summary

- **Searched** the agenda items and documents of 577 meeting portals (397 CivicClerk, 180 Legistar) serving 586 governments in the ODW meetings index. 6 Legistar portals did not answer (Douglasville GA, Placer Co CA, Rochester, Harrison Co, Lackawanna Co: HTTP 500; Broken Arrow: 403).
- **471 portals** had a keyword hit; about **260** had a real data-center item after dropping IT/vendor boilerplate.
- **Verified 181 items in 170 governments (21.5M people)** (recounted from `evidence.csv` on 2026-12-02), each re-fetched from the official record (Legistar matter or the agenda/packet/minutes text) with the quote confirmed.
- **The story is moratoria.** 37 governments adopted or extended a data-center moratorium; 57 more had one on the agenda; 16 heard residents ask for one. 38 more wrote zoning rules (definitions, conditional use, size tiers, bans).
- **Specific projects** in 26 governments: approvals (Coweta GA "Project Sail", 829 acres; Vicksburg MS sewer for AWS; Pearl MS power plant for a data center), rejections (Brazoria TX abatement zone defeated; Naperville IL tabled), and many in progress.
- **Secrecy signals are real but rare in agendas:** code names (Coweta: Sail, Oak, Peach, Pegasus; Jackson Co GA: Orchid; Palm Beach: Tango; Gainesville GA: Turbo), an executive session under the business-prospect exemption (Amarillo, Fermi America), and residents citing NDAs. Three governments moved against NDAs (Charleston WV bars applicants bound by NDAs).
- **Biggest blind spot:** deals named for the company, not "data center". Amarillo's Fermi water deal never says "data center". Keyword search misses these.

## Re-run after the 2026 backfill (2026-12-03)

The first pass searched the platforms directly (Legistar matter titles and CivicClerk full-text
search, 2024-12-01 to 2026-12-02). Since then the ODW meeting index (`agenda_items` in D1) loaded
January to September 2026 (Legistar items first seen from 2026-12-03T03; CivicClerk and eScribe
meetings before 2026-10-03). The re-run reads that index with the first pass's terms; it extends
the first pass, it does not redo it.

1. **Search** (`rerun_search.sql`). The first pass kept no SQL, so its terms were written as one
   title query over the live index: the dc, NDA and large-load terms on every platform, and
   Legistar's substation, "Project X" with an incentive term, and closed/executive session with an
   economic-development term (as `sweep.mjs`), plus the company-name list (`company_names.csv`,
   less `triage2.py`'s dropped short names). 1,853 hits (1,725 on the first pass's terms, 128 on
   company names only) in 263 governments.
2. **Old hit set.** It cannot be rebuilt by date: the first pass never read the index (its first
   item was loaded 2026-12-02T06:06Z, after the sweep), and its ~5,100 platform hits were not
   committed. So every hit was read, and hits are matched to the first pass by its evidence
   instead: a hit on a Legistar matter or CivicClerk meeting an existing row cites is a repeat, and
   a hit whose government already has a row of the same class is a repeat of that row (one row per
   government and class, the unit of the first pass).
3. **Superseded.** Of the 54 Legistar matters the first-pass rows cite, 44 are in the index; 2 of
   their 103 items are superseded and every matter still has live items. The first-pass rows cite
   platform documents, not index rows, so none changes.
4. **Triage** (`rerun_reading.csv`, the hand reading of every hit; `rerun_triage.csv`, the
   decision for every hit). All 1,853 titles read by hand with the first pass's rules (own IT data
   rooms, vendors named "Data Center", procurement and cloud contracts, utility work and
   unrelated incentives out; company names kept only next to a deal term, as `triage2.py`; NDA
   rules and large-load items kept only when the record ties them to data centers). 816 dropped
   (788 out of scope, 25 not confirmable from the record, 2 by the company-name rule, 1 excluded by
   the consolidation: Riot Platforms), 652 repeats (187 of a cited matter or meeting, 207 of a
   government and class already in the file, 258 covered by a stronger row), 385 kept.
5. **Rows** (`rerun_build.py`): the 385 kept items make 113 new rows (`origin` `rerun_2026`,
   dc-0210 to dc-0322), in 100 governments, 51 of them new to the file. Each row quotes its
   representative item from the stored platform answer (`quote_check` `exact_snapshot`); no agenda
   PDFs were fetched. Moratoria count as adopted only when the item extends, continues or rescinds
   one or records a passing vote on the adopting action; 11 items read as votes to draft or
   advertise were kept as proposed. The 209 first-pass rows pass through byte for byte. Private
   persons are not named: quotes are trimmed to the official text, and `rerun_build.py` replaces
   any name on an out-of-repo list with `[name removed]` (none remained).

| Step                                     | First pass                       | After re-run                           |
| ---------------------------------------- | -------------------------------- | -------------------------------------- |
| Searched                                 | 577 portals via platform search  | + 577,552 live index items (561 govs)  |
| Raw keyword hits                         | ~5,100 + 2,654 company-name hits | 1,853 index hits, all read             |
| Kept items                               | 209                              | + 385 agenda items                     |
| Evidence rows                            | 209                              | 322                                    |
| Governments with a row                   | 177                              | 228                                    |
| States                                   | 36                               | 40                                     |
| Population of those governments          | 23.7 million                     | 40.4 million                           |
| Governments: moratorium adopted          | 37                               | 48                                     |
| Governments: zoning rules                | 39                               | 91                                     |
| Stored answers: sha256 = D1, quote found | 205/209 archived (first pass)    | + 113/113 answers, 113/113 quotes      |
| Live re-check of a seeded sample         | 209/209 re-fetched               | 24/24 rows (9 Legistar, 15 CivicClerk) |
| GETs, webapi.legistar.com                | ~6,000 (all hosts)               | 10 (1 robots.txt + 9 answers)          |
| GETs, CivicClerk / eScribe               | (in the ~6,000)                  | 30 (15 robots.txt + 15 answers)        |

**Verification.** Every new row's stored platform answer (113 snapshots) was read back through
`GET /admin/agenda-items/snapshot/:id`; all 113 sha256 equal `source_snapshots.sha256`, and
`rerun_build.py` found all 113 quotes word for word in them. Each is added to `snapshots.csv`,
`snapshots/<id>.txt` (the quoted passage only: the text around it can name speakers) and `archive.csv` (`snapshot_row` = the `source_snapshots` id; it was stored
by the meeting loader, so `r2_key` is that copy's). Live sample (`random.seed(20261203)`): 9
Legistar and 15 CivicClerk rows (eScribe drew none), re-fetched from the same platform URL with
`check-fetch.mjs` (robots.txt read first, at least 5 s per host); all 24 quotes were found in
today's answers.

**Not done (proposed).** Outcomes for the 19 new moratorium rows from minutes and Legistar matter
histories (about 8 webapi.legistar.com histories and 12 CivicClerk minutes files, ~25 GETs with
robots.txt); agenda packets for the 8 new project rows, to name applicants and sizes the titles
omit (about 8 CivicClerk/Legistar files plus robots.txt, ~16 GETs).

### Data window and coverage

| Platform   | Governments searched       | Meetings covered (first pass) | Meetings covered (re-run) | Rows in evidence |
| ---------- | -------------------------- | ----------------------------- | ------------------------- | ---------------- |
| Legistar   | 180                        | 2024-12 to 2026-12            | + 2026-01 to 2026-12      | 97               |
| CivicClerk | 397 (409 in the index now) | 2024-12 to 2026-12            | + 2026-01 to 2026-12      | 223              |
| eScribe    | 0 first pass, 18 in re-run | not searched                  | 2026-01 to 2026-12        | 2                |

The first pass already covered 2026 on Legistar and CivicClerk through the platforms' own search;
what the index adds is a read of every agenda title (CivicClerk search stopped at 200 hits per
term), eScribe, and December 2026 agendas. The index holds 2026 only, so the re-run adds nothing
before 2026. Evidence dates run from 2024-12-17 to 2026-12-09 (an agenda posted for a meeting
after the re-run).

## Governments with a project or a secrecy signal

Class: A = approved openly; R = rejected/tabled openly; P = in progress; S = secrecy signal; N = rule against NDAs; O = outside records show activity, no agenda item found in window.

| Gov                 | Class   | What the record shows                                                                                                                                                                      | Date              | Evidence                                                                                                                                   |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Coweta Co, GA       | A, S    | "Project Sail": rezoned 829 acres for a data center campus, max 9 buildings (Atlas/Prologis). Also Projects Oak, Peach, Pegasus; residents cite NDAs; moratorium extension on Dec 1 agenda | 2026-04-07        | [minutes](https://cowetacoga.portal.civicclerk.com/event/1069/files), [Pegasus](https://cowetacoga.portal.civicclerk.com/event/1098/files) |
| Amarillo, TX        | A, S, O | Exec session (551.087 business prospect) on Water Supply Agreement with Fermi America; then Res. 10-14-25-2, up to 2.5 MGD. No item says "data center"                                     | 2025-09-23, 10-28 | [exec](https://amarillotx.portal.civicclerk.com/event/2440/files), [vote](https://amarillotx.portal.civicclerk.com/event/2465/files)       |
| Vicksburg, MS       | A       | Passed: design of water main + sewer "to service the new AWS data center"                                                                                                                  | 2026-02-10        | [matter](https://vicksburg-ms.legistar.com/gateway.aspx?M=L&ID=20372)                                                                      |
| Pearl, MS           | A       | Passed: conditional use for data-center energy production (Rankin County Investments)                                                                                                      | 2026-11-23        | [matter](https://pearlms.legistar.com/gateway.aspx?M=L&ID=4544)                                                                            |
| Mat-Su Borough, AK  | A       | Passed: market borough land to large power users incl. data centers (Terra Energy Center). Later asked for a 6-month moratorium over 20 MW                                                 | 2026-03-17        | [matter](https://matanuska.legistar.com/gateway.aspx?M=L&ID=5876)                                                                          |
| Hayward, CA         | A       | Planning Commission approved STACK 3-story data center + substation. City adopted, then extended, a moratorium                                                                             | 2025-05-22        | [matter](https://hayward.legistar.com/gateway.aspx?M=L&ID=10240)                                                                           |
| Tehama Co, CA       | A       | Planning Commission approved Rezone 26-03, M-1, data centers                                                                                                                               | 2026-10-15        | [matter](https://tehamacounty.legistar.com/gateway.aspx?M=L&ID=31671)                                                                      |
| Greeley, CO         | A       | Council approved a pre-annexation agreement giving Global AI temporary water; 18 months to negotiate annexation                                                                            | 2026-09           | [packet](https://greeleyco.portal.civicclerk.com/event/3715/files)                                                                         |
| Brazoria Co, TX     | R       | Reinvestment Zone 26-01 for Old Ocean Datacenter abatements: Defeated                                                                                                                      | 2026-03-10        | [matter](https://brazoriacountytx.legistar.com/gateway.aspx?M=L&ID=4445)                                                                   |
| Naperville, IL      | R       | Conditional use, Karis Critical data center, 1960 Lucent Lane: tabled                                                                                                                      | 2026-01-20        | [matter](https://naperville.legistar.com/gateway.aspx?M=L&ID=14634)                                                                        |
| El Paso, TX         | P       | Chapter 380 agreement, CLOP El Paso, 60,000 sq ft data center (outcome not in API)                                                                                                         | 2024-12-17        | [matter](https://elpasotexas.legistar.com/gateway.aspx?M=L&ID=11632)                                                                       |
| Red Oak, TX         | P       | Rezoning PD-66R8 "for construction of a Data Center Complex"                                                                                                                               | 2026-10-13        | see CSV                                                                                                                                    |
| Angleton, TX        | P       | DC White Oak 47 MW data center: ETJ removal petition, preliminary plat                                                                                                                     | 2026-11-09        | [packet](https://angletontx.portal.civicclerk.com/event/509/files)                                                                         |
| Canton, OH          | P       | CRA tax-exemption agreements with DAMAC Digital and Georgetown Road PG (up to 4 data center buildings)                                                                                     | 2026-11-02        | [agenda](https://cantonoh.portal.civicclerk.com/event/2118/files)                                                                          |
| Starkville, MS      | P       | SE 26-08: data center / crypto generation facility                                                                                                                                         | 2026-08-11        | [agenda](https://starkvillems.portal.civicclerk.com/event/2288/files)                                                                      |
| Hoffman Estates, IL | P       | Microsoft CHI07 data center, 3125 N Barrington Rd: under review                                                                                                                            | 2026-10-12        | [packet](https://hoffmanestatesil.portal.civicclerk.com/event/1559/files)                                                                  |
| Pekin, IL           | P       | City attorney on the WHP data center contract; rezoning still needed                                                                                                                       | 2026-04-13        | [packet](https://pekinil.portal.civicclerk.com/event/2776/files)                                                                           |
| Imperial, CA        | P       | 250 MW data center proposed in city, 330 MW in sphere; moratorium followed                                                                                                                 | 2026-06-03        | [packet](https://imperialca.portal.civicclerk.com/event/29/files)                                                                          |
| Munster, IN         | P       | "Saxon Partners Development": data center / tech park development agreement                                                                                                                | 2026-06-15        | [agenda](https://munsterin.portal.civicclerk.com/event/24/files)                                                                           |
| Banks Co, GA        | P       | Special use "Data Center"                                                                                                                                                                  | 2026-11-10        | [agenda](https://bankscoga.portal.civicclerk.com/event/14/files)                                                                           |
| Chesterfield Co, VA | P       | TradePort 95 appeal of the planning director's data-center use ruling                                                                                                                      | 2026-10-07        | [agenda](https://chesterfieldcova.portal.civicclerk.com/event/3135/files)                                                                  |
| Warren Co, VA       | P       | CUP2026-05-01 Rushmark data center: tabled                                                                                                                                                 | 2026-06-23        | [packet](https://warrencountyva.portal.civicclerk.com/event/2960/files)                                                                    |
| San Jose, CA        | P       | Northtown Data Center water supply assessment; appeal of in-fill exemption, 300 Holger Way                                                                                                 | 2025-08, 2026-10  | [WSA](https://sanjose.legistar.com/gateway.aspx?M=L&ID=14876)                                                                              |
| Allentown, PA       | P       | Appeal of ruling that a data center is by-right in I-3                                                                                                                                     | 2026-08-31        | see CSV                                                                                                                                    |
| Jackson Co, GA      | S       | "Project Orchid" named in public comment; no outside record of the name found                                                                                                              | 2026-08-17        | [packet](https://jacksoncoga.portal.civicclerk.com/event/940/files)                                                                        |
| Wellington, FL      | S       | Resolution on "Project Tango" hyperscale AI data center in Palm Beach County                                                                                                               | 2026-03-24        | [matter](https://wellington.legistar.com/gateway.aspx?M=L&ID=15190)                                                                        |
| Gainesville, GA     | S       | "Project Turbo Data Center" raised in public comment                                                                                                                                       | 2026-02-03        | see CSV                                                                                                                                    |
| Charleston, WV      | N       | Draft rule: no data-center application while party to an NDA binding city staff                                                                                                            | 2026-10-05        | [packet](https://charlestonwv.portal.civicclerk.com/event/3724/files)                                                                      |
| Butte Co, CA        | N       | Residents ask for a ban on NDAs with developers                                                                                                                                            | 2026-10-07        | [packet](https://buttecoca.portal.civicclerk.com/event/1139/files)                                                                         |
| Lumpkin Co, GA      | N       | Minutes: data-center NDAs found unlawful under open-records law                                                                                                                            | 2026-11-17        | [packet](https://lumpkincoga.portal.civicclerk.com/event/1110/files)                                                                       |
| Douglasville, GA    | O       | News: council approved $98M incentives for DC Blox; Vantage campus planned. Our Legistar read fails (HTTP 500)                                                                             | -                 | [DCD](https://www.datacenterdynamics.com/en/news/dc-blox-plans-additional-80mw-building-at-data-center-campus-in-atlanta-georgia)          |
| Mansfield, TX       | O       | Aligned DFW-03: rezoning (Dec 2023) and development agreement (Feb 2024), open but before the window; nothing in window                                                                    | 2024-02           | [matter](https://mansfield.legistar.com/gateway.aspx?M=L&ID=10033)                                                                         |

## Moratoria and rules (verified; links in evidence.csv)

**Adopted or extended (37):** AL Leeds; CA Baldwin Park, Commerce, Hayward, Morgan Hill, Visalia, Mendocino Co; CO Denver, Larimer Co, Pagosa Springs; FL Alachua, Tarpon Springs, Lake Co; GA Coweta Co, DeKalb Co, Greene Co; IA Marshalltown, Linn Co; IL Bloomington; KS Riley Co; MI Washington Twp, Romulus; MN New Brighton, North Branch, Freeborn Co; MO Jackson Co; NC Boone; NJ Asbury Park (resolution); NY De Witt; OR Forest Grove; SC York Co; TN Fayette Co; TX Brownsville, Limestone Co; VA Front Royal; WI Madison (now replaced by rules), Green Co.

**On the agenda / proposed (57):** includes Fairbanks North Star, Mat-Su, Baldwin Co AL, Riverside, San Mateo Co, Tuolumne Co, South El Monte, Arvada, Woodland Park, Berthoud, Brooklyn CT, Deltona, North Port, Venice, Citrus, Collier, DeSoto, Flagler, Hernando, Marion, Kingsland, Villa Rica, Grady Co, Collinsville, Kane Co, Lake Co IL, Louisville, Boston, Canton Twp, Birmingham MI, Fraser, Jackson MI, Muskegon, Bemidji, Faribault, Wright Co, White Bear Twp, Southport, Clifton, Newark, Buffalo, Brookhaven, Kent, Ada, Bainbridge Island, Cle Elum, Sedro-Woolley, Spokane Co, Appleton, De Pere, La Crosse, Chippewa Co, Dane Co, Lincoln Co, St Croix Co, Winnebago Co; St Peters MO removed its draft.

**Zoning rules (38):** definitions, conditional/special use, size or MW tiers, water and noise standards, outright bans (Fresno initiating a prohibition; Wellington "zoning in progress").

Clusters: Florida (state law SB 484 on large-load customers; 12 governments), Wisconsin and Michigan (county and township moratoria), California (Gov Code 65858 urgency ordinances), Georgia (counties around Atlanta).

## Cross-check: Texas and Georgia

Picked because they had the project, abatement, code-name and executive-session hits. Checked news, utility and state records against the agenda record.

- **Coweta Co GA:** news says Project Sail approved 3-2 in April 2026. The minutes match (2026-04-07). Agenda and outside agree.
- **Brazoria Co TX:** news says the county rejected the Old Ocean abatement. Legistar shows the zone "Defeated" on 2026-03-10. Agree.
- **Amarillo TX:** city page and news describe the Fermi America data-center campus and water deal. The agenda record has it, but only under "Fermi" and in an executive session. Keyword search found nothing.
- **Mansfield TX:** outside records (TDLR, news) show Aligned's campus. Agenda record has it, all before Dec 2024.
- **Douglasville GA:** outside records show incentives and new campuses. We could not read its Legistar (HTTP 500). Coverage gap, not secrecy.
- **Jackson Co GA:** "Project Orchid" appears only in public comment; no news or tracker uses the name. Outside records show Northern Data's 120 MW Maysville site nearby (Maysville is not in our index).
- **Georgia PSC:** Georgia Power's large-load pipeline is 73,100 MW (Q1 2026), but filings do not name counties publicly. Utility records cannot yet be matched to governments.
- **Texas:** ERCOT/PUC large-load queues are not public by site; the Comptroller's data-center list and JETI/Ch.312 filings are, and would be the next join.

Sources: [AJC Sail](https://www.ajc.com/business/2026/04/coweta-votes-to-turn-this-800-acre-forest-into-17b-data-center-campus), [Bisnow Brazoria](https://www.bisnow.com/houston/news/data-center-development/houston-area-county-rejects-tax-abatement-for-35b-data-center-development-133616), [Amarillo Fermi page](https://www.amarillo.gov/fermi-project/), [Texas Tribune](https://www.texastribune.org/2025/10/02/rural-texas-data-centers-water/), [DCD Maysville](https://www.datacenterdynamics.com/en/news/northern-data-to-develop-120mw-hpc-data-center-in-georgia), [GA PSC filing](https://services.psc.ga.gov/api/v1/External/Public/Get/Document/DownloadFile/226607/107927).

## Method

1. Took the 586 Legistar/CivicClerk sources in `meeting_sources` (D1, read-only; 577 distinct portals). eScribe (18) skipped.
2. Legistar: one OData query per portal on matter titles (data center, hyperscale; NDA; large load/substation; "Project X" with abatement/PILOT/incentive; executive/closed session with economic development). Dates from 2024-12-01.
3. CivicClerk: its public full-text search (`/v1/Search?search=`) over items, agendas, packets and attachments, same terms; kept hits with the phrase in the snippet.
4. Real UA (`CivicLedger/1.0`), robots checked (Legistar API has none; CivicClerk allows us, signals `ai-train=no`, `search=yes`), 2 s per host. ~6,000 requests, ~40 min.
5. Dropped noise by hand rules (IT data rooms, SaaS boilerplate, "Flight Data Center", conference brochures), then read every remaining snippet.
6. Verified each reported item by re-fetching the official record and confirming the quote (`verify.py`); the misses are not reported. `evidence.csv` holds the 181 confirmed items. An
   earlier draft of this line said "186 tried, 161 confirmed"; 161 was wrong, and the count of items
   tried cannot be rebuilt because the verify log was not kept. Outcomes checked in Legistar histories where shown.
7. Classified by reading the confirmed text. One reader, no second check.

## Limits

- Covers 3.4% of the 17,128 governments with a meetings page (API platforms only), skewed to larger places. AgendaCenter (1,879 govs) and self-hosted pages were not searched.
- Keyword search misses deals named for a company or code name (Amarillo). Code names we found are those that appear next to "data center".
- CivicClerk search returns at most 200 hits per term here; very busy places (Coweta) were cut off. Some PDFs are scans with no text (Red Oak's 2025 plats).
- "On the agenda" is not "adopted": for CivicClerk we read agendas and packets, not always minutes.
- Votes not recorded per member in this pilot (Legistar has them for about two-thirds of portals).
- News and trackers used for the cross-check were not each confirmed against primary documents.

## Running it nationally

- **Cheap now:** weekly run over the 586 API governments: ~6,000 requests, under an hour of CI, no cost beyond CI minutes. Output: an alert feed of new data-center items and moratoria, with links.
- **Add coverage:** AgendaCenter PDF text (1,879 govs, ~11 MB of PDFs per gov per month) and the self-hosted extractor (page-v4) once promoted.
- **Catch company and code names:** keep a list from outside records (state data-center tax lists, Ch.312/JETI, PUC dockets, trackers) and search for those names too.
- **Better classification:** an LLM pass (a few dollars a month) to tell projects, rules and public comment apart, checked against a hand-labelled set; this pilot used none.
- **Store as data:** a `meeting_items` table (see the meeting-topics probe) would let this run as a query instead of a crawl.

## Files

- `datacenter_evidence.csv`: **the combined, canonical file** (298 items: 183 from "Combined
  dataset", 115 from the re-run).
- `rerun_search.sql`, `rerun_hits.txt`, `rerun_reading.csv`, `rerun_triage.csv`, `rerun_build.py`:
  the 2026-12-03 re-run (ids and decisions only; agenda titles stay out of git).
- `evidence.csv`: 157 verified items (state, government, gov_id, class, item, date, official link, source file, quote). Input to the combined file.
- Raw hits (`hits.jsonl`, ~5,100 rows) are not committed: they quote residents' public comments. Quotes in `evidence.csv` are trimmed to the official text, and residents' names and addresses are removed.
- Kept as a record, not to be run again: `sweep.mjs`: the search. `verify.py`: re-fetch and confirm. `digest.py`, `cat.py`: grouping and filters.

## Follow-up: deals named only by the company (2026-12-02)

Closes the pilot's biggest blind spot. Evidence: `evidence_company_names.csv` (same columns as
`evidence.csv`). Name list with sources: `company_names.csv`.

**Method.** Built a list of 191 names from public sources (subsidy trackers, news, state filings):
74 hyperscaler entities, developers and AI/crypto operators (pass 1), plus 78 shell LLCs that
front for hyperscalers (Vadata, Sharka, Wurldwide, Goat Systems, Deep Meadow Ventures, ...) and 39
project code names (pass 2). `sweep2.mjs` searched the same 577 portals (Legistar matter titles
since 2024-12-01; CivicClerk full-text search), robots.txt honoured, ≥ 2 s per host, no walls
worked around. `triage2.py` kept hits where a name sits within 200 characters of a deal term
(rezoning, abatement, Ch. 380/381/312, plat, water, MOU, ...) and dropped vendor/IT noise.
Every remaining hit was read by hand; `verify2.py` re-fetched the official record (Legistar API
matter, or the agenda/packet/minutes text) and confirmed the quote. `build.py` writes the CSV.

**Counts.** 2,654 raw hits → 218 after triage → 31 hand-picked candidates → **26 verified items**
in 16 governments; all 26 are new rows (none were in `evidence.csv`).

**Precision.** 12% of triaged hits (26/218) are real deal items; the rest are name collisions
(Laidley St, "edged"), vendor and investment lists, conference speakers and reports.
Of the hand-picked candidates, 84% (26/31) verified. Of the 5 misses, 3 could not be checked
(packet over the 30 MB fetch cap: Coweta Co/Atlas, Warren Co/Rushmark; scanned image: Howard Co
TX/QTS; an earlier draft said Howard Co MD), 1 was not found (Jackson Co IL/CyrusOne) and 1 was not a data center on its face
(Columbia SC "Project Cardinal").

**New governments (7, not in the pilot):** Dallas TX (Digital Realty abatement + Ch. 380
amendment), Howard Co TX (Crusoe Ch. 381 agreement), Winkler Co TX (Cipher Black Pearl Ch. 312
abatement), Douglas Co CO (EdgeConneX, Flexential, Riot Platforms incentives), Parker CO
(Flexential permit), Wyandotte Co/Kansas City KS (Hut 8 plat), Washtenaw Co MI (Related Digital
consent-agreement recall).

**New items in pilot governments:** Amarillo (Fermi water agreement vote), Greeley (Global AI),
Linn Co IA (Google water-study MOU; QTS laydown permit), El Paso (Wurldwide/Meta rezoning, two
closed-session Ch. 380 consultations, termination motion), Front Royal (Rushmark waterline
easement), York Co SC (QTS height text amendment ×3; public comment), Red Oak TX (Compass on the
Project Cardinal replat), St Lucie Co FL (Project Jarvis = hyperscale data-center park), Washington
Twp MI (Prologis withdraws rezoning).

**Limits.** Packets over 30 MB and scans were not read in this pass; the consolidation below read
them. CivicClerk search stops at 200 hits per
query. Short names collide (Edged, IREN, Stargate were dropped). Riot Platforms (Douglas Co) and
Prologis (Washington Twp) were left uncertain here; the consolidation below decides both.
Emails, phone numbers and residents' names are removed from quotes.

## Combined dataset (2026-12-02)

One file, [`datacenter_evidence.csv`](datacenter_evidence.csv), replaces the two evidence files
for all use. `consolidate.py` builds it; `summary.py` computes every number in `SUMMARY.md` from it.

**What went in.** `evidence.csv` (181) + `evidence_company_names.csv` (26) + `additions.csv` (3
newly verified) − 1 excluded = **209 items in 177 governments, 36 states, 23.7M people**. Every
row's source document was re-fetched with `projects/gap-map/scripts/check-fetch.mjs` (robots.txt
obeyed, ≥ 2 s per host, walls recorded and not worked around) and its quote checked again. All
209 pass.

### `datacenter_evidence.csv`

| Column             | Meaning                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| `row_id`           | `dc-0001` … stable within this release, sorted by state, government, date                            |
| `state`            | Two-letter state                                                                                     |
| `government`       | Census of Governments name                                                                           |
| `population`       | Census population of the government                                                                  |
| `gov_id`           | `governments.id` in the civic directory                                                              |
| `platform`         | `civicclerk` or `legistar`                                                                           |
| `cls`              | Class, see below                                                                                     |
| `item`             | One-line description, written by the reader                                                          |
| `date`             | Meeting or record date (YYYY-MM-DD)                                                                  |
| `record_status`    | `minutes` when the quote is from adopted minutes; blank for agendas and packets                      |
| `evidence`         | Official public page for the meeting or matter (cite this)                                           |
| `source_file`      | The document the quote is in (CivicClerk file stream or Legistar API matter)                         |
| `quote`            | Text from `source_file`; `...` joins passages; withheld comments read `[public comment; see source]` |
| `origin`           | `pilot`, `company_names` or `consolidate`: which pass found it                                       |
| `snapshot_url`     | URL actually fetched for the snapshot (the text rendering for packets over 200 MB)                   |
| `snapshot_id`      | First 16 hex characters of `snapshot_sha256`; key into `snapshots.csv`                               |
| `snapshot_sha256`  | sha256 of the raw bytes fetched                                                                      |
| `snapshot_excerpt` | `snapshots/<snapshot_id>.txt`: the quoted passage, nothing around it                                 |
| `quote_check`      | How the quote was confirmed, see below                                                               |

**Classes (`cls`).** `moratorium_adopted` (adopted or extended), `moratorium_proposed` (on an
agenda, not shown adopted), `asked_only` (discussed or mentioned, no action on a rule),
`rules` (zoning definitions, permits, size tiers, bans), `rule_nda` (a rule or demand about
NDAs), `approved`, `rejected`, `withdrawn` (new in this release), `in_progress` (a named project
before a decision), `secrecy` (code name or closed session about a project), `public_comment`
(opposition to a named project, no action).

**`quote_check`.** `exact`: found word for word in the document's text (181). `exact_fields`: a
Legistar quote that joins the record's title and other fields; each part of 3+ words found (4).
`civicclerk_text`: found in CivicClerk's own text rendering of the same file, which reads scans
(4). `ocr`: found by OCR of scanned pages (tesseract; 85% of word triples for fuzzy OCR text) (5).
`keyword`: residents' comments, whose text the pilot withheld; confirmed only that the record has
"moratorium" within 12 words of "data center" (15; none left after 2026-12-23).

### `snapshots.csv` and `snapshots/`

One row per fetched document: `snapshot_id`, `source_file` (URL fetched), `sha256` and `bytes` of
the raw download, `fetched_at` (UTC), `text_method` (`json`, `pdftotext`, `civicclerk_text`,
`ocr`). `snapshots/<snapshot_id>.txt` holds that header and the quoted passage (lower case, no
punctuation), never the text around it, which can name speakers; withheld quotes stay withheld. The raw files (up to 200 MB each) are not in git;
the sha256 lets anyone confirm a re-download is the same document.

**Raw files in R2.** Each document was re-fetched with `scripts/check-fetch.mjs` (robots.txt
obeyed, at least 2 s per host) and kept only if its sha256 equals the one above. A kept file is
stored byte for byte in R2 bucket `civic-sources` at
`sources/datacenter_research/<fetch date>/<snapshot_id>.<ext>` (`pdf`, `json` or `txt`) and
registered in `source_snapshots` (source `datacenter_research`), through the api's
`/admin/research-archive` routes, which re-hash the stored object and refuse a mismatch.
`archive.csv` has one row per `snapshots.csv` row: `outcome` (`match`; `mismatch`: changed
upstream, not stored, recorded sha left as is; a wall or robots outcome; `not_fetched`), the
re-fetched `fetched_sha256`, `fetched_bytes`, `fetched_at`, the `r2_key`, and `snapshot_row`
(the `source_snapshots` id, filled once stored). For the seven CivicClerk packets read through
CivicClerk's text rendering (`plainText=true`, the five over 200 MB among them) the stored file
is that rendering, the file whose sha256 is recorded here; the raw PDFs are not stored.
Re-run: `node projects/gap-map/scripts/datacenter-snapshots.mjs verify|upload <fetch dir>`
(= `research-snapshots.mjs --topic datacenter`; it reads the topic registry from core, so build
core first: `pnpm turbo build --filter=@gap-map/core`).

Re-fetch of 2026-12-03: all 209 answered (no wall, no robots refusal); **205 match**, 4 differ.
The four are Legistar matters edited upstream since the pilot's fetch (`MatterLastModifiedUtc`
later than 2026-12-02 18:00 UTC for three; Deltona 13965 changed at the same length): Pearl MS
4544 (`086829780a1f51ea`), Newark 1612681 (`5bf451eae5dbc439`), Deltona 13965
(`7e689663cb30dbd6`), Madison 103409 (`cea0272fc6e1d2ac`). Their recorded sha256 stays as is;
the excerpts above came from the version the pilot read.

**Storage cap.** `civic-sources` already held over 7 GB, so storing all 3.65 GB would pass R2's
free tier. Stored: the 149 matching files up to 10 MB plus St Lucie's 11.4 MB text rendering, so
all seven renderings: 150 files, 150 MB. The other 55 matching files (3.5 GB, 10–198 MB) are verified but
not stored: `archive.csv` marks them `not stored: size` and keeps their re-fetched sha256 and
bytes, so a later download can still be checked.

**Stored 2026-12-03:** 150 files, 150,240,117 bytes, at
`sources/datacenter_research/2026-12-03/<snapshot_id>.<pdf|json|txt>` (93 PDF, 50 JSON, 7 text
renderings), `source_snapshots` ids 90039–90250 (source `datacenter_research`; `archive.csv`'s
`snapshot_row` gives each one's id). The worker re-hashed every stored object: all 150 equal the
sha256 recorded here. Run:
`datacenter-snapshots.mjs upload <dirs> --max-file-bytes 10000000 --include 04e493498e0bd213`.

**The 55 large files, stored 2026-12-03** once paid R2 storage up to $5/month was approved:
re-fetched with `check-fetch.mjs --max-bytes 250000000` (all 55 on CivicClerk hosts, one file
each but York Co SC 3, Warren Co VA 2, Hoffman Estates 2; no wall, no robots refusal), all 55
sha256 equal to the recorded ones, so none mismatched. Stored 55 PDFs, 3,500,741,634 bytes, at
the same key pattern, `source_snapshots` ids 100955–102774 (not contiguous; `snapshot_row` gives
each). `archive.csv` now has 205 of 209 stored and no `not stored: size` row; the 4 Legistar
mismatches above stay unstored. Projected cost: the bucket goes from about 7.2 GB to 10.7 GB,
about $0.05/month for these files at $0.015/GB-month. Run:
`datacenter-snapshots.mjs upload <large-fetch dir>`. A run over only some URLs keeps the other
rows' earlier outcome (the script used to rewrite them as `not_fetched`).

### Decisions taken while consolidating

- **Count.** `evidence.csv` has 181 rows in 170 governments, as the summary said; the method's
  "161 confirmed" was wrong and is corrected above.
- **Howard Co QTS** is Howard Co **TX**, not MD: a scanned county quorum notice for a QTS
  data-center informational meeting on 2026-12-02 in Big Spring. Read by OCR; new row.
- **Coweta Co / Atlas.** The packet was too large for the first pass. The 2026-04-07 minutes
  confirm Atlas Development, 829.41 acres, nine data-center buildings, and a failed 2-3 motion to
  deny. That is the existing "Project Sail" row, so no new row; its source is now those minutes.
- **Warren Co / Rushmark.** The 2026-08-18 minutes record that Rushmark withdrew its application
  (stated in public comment) and a resolution directing a draft ordinance on privately initiated
  zoning text amendments. New `withdrawn` row; the earlier CUP row (tabled) stays.
- **Prologis, Washington Twp MI: a data center.** The 2025-12-11 planning commission minutes
  (scanned, OCR) quote Prologis's representative on seeking a special land use for a data center
  (new row). The withdrawal row now cites the 2026-06-11 minutes accepting the withdrawal, class
  `withdrawn`.
- **Riot Platforms, Douglas Co CO: excluded.** The matter (ED2026-003, an economic development
  incentive agreement adopted 2026-07-14) never says data center, and the staff report is on
  legistar1.com, whose robots.txt disallows crawlers. Riot's headquarters is in the county.
- **Brazoria Co** reinvestment zone row reclassed `approved` → `rejected` (the item records
  the motion was defeated).
- **Marquette MI** reworded: it is a planning-commission training article on moratoria, not a
  resident's request; quote added.
- **Missing sources filled:** two Amarillo rows and the Coweta "Project Sail" row had no source
  document; each now cites the agenda or minutes that holds the quote. Red Oak's paraphrased quote
  was replaced with the agenda caption and the plat's owner block.

**Reproduce.** Run `check-fetch.mjs` over the rows' `source_file` URLs (and the `plainText=true`
renderings for packets over 200 MB), then `TEXT_CACHE=dir python3 consolidate.py FETCH_DIR...`
and `python3 summary.py`. Needs `pdftotext`, `pdftoppm` and `tesseract`.
