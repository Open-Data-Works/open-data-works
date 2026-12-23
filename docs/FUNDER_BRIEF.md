# Open Data Works: what we hold (December 2026)

_For funders and newsroom partners. The v1 numbers come from the release manifest
([`release/v1/manifest-v1.json`](../release/v1/manifest-v1.json), export 2026-12-07T05:29Z) and
the accuracy report ([`release/v1/TRUST.md`](../release/v1/TRUST.md)). Other loaded sources cite
the file or read-only query they come from ([`funder-brief-queries.sql`](funder-brief-queries.sql),
run 2026-12-03)._

## In one paragraph

Open Data Works (ODW) is an open, source-linked record of U.S. local government. It starts from
the Census list of all **38,736** counties, cities, towns and townships and records, for each one,
its official website, where its meetings and records live, and what its public meetings decided.
Every fact traces to a file we downloaded and stored unchanged (**126,173 stored source files, 15.6
GB** on 2026-12-03)[^q13]. We publish accuracy as measured on random samples, with the sample
size and a 95% interval, and we say where we have no data.

## The v1 release

| File                | What it is                                                                                                                            |    Rows | Governments |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------: | ----------: |
| `odw-governments`   | Every government: its official website, the source that proposed it, the check that accepted it, and where each civic essential lives |  38,736 |      38,736 |
| `odw-meetings`      | Meetings listed by Legistar, CivicClerk, eScribe and AgendaCenter: date, body, agenda, minutes and video links                        | 301,296 |       2,343 |
| `odw-meeting-pages` | Meetings read from a government's own meetings page, kept only when a read agenda or minutes names the exact date                     |   3,955 |       1,436 |
| `odw-agenda-items`  | Agenda items: title, number, section, action, outcome, topic                                                                          | 459,736 |         550 |
| `odw-votes`         | Each member's recorded roll-call vote on those items                                                                                  | 795,468 |         352 |

**Website directory coverage** (38,627 active governments): resolved, meaning the website is found
or confirmed not to exist, for **29,415 (76.2%) by count** and **99.2% by population** (each
government's population summed; a city's residents also count in their county)[^manifest].

Every file comes as CSV and Parquet, with the rows, bytes and sha256 in the manifest. Columns and
publishing gates: [`DATA-DICTIONARY.md`](../release/v1/DATA-DICTIONARY.md).

## Measured accuracy

Each check is a seeded random sample judged by hand against the official source. Correct / judged,
with the 95% Wilson interval. Full table and methods: [`TRUST.md`](../release/v1/TRUST.md).

| What was checked                                     | Correct / judged |   Accuracy | 95% CI    | Against the bar |
| ---------------------------------------------------- | ---------------: | ---------: | --------- | --------------- |
| Official website (re-check, 2026-12-22)              |        252 / 261 |      96.6% | 93.6–98.2 | below 97%       |
| No website (confirmed none, re-check 2026-12-14)     |        100 / 100 |     100.0% | 96.3–100  | point passes    |
| Not yet found (none found, re-check 2026-12-14)      |          96 / 98 |      98.0% | 92.9–99.4 | point passes    |
| Meetings from own pages (page-v16, 23 states)        |        287 / 292 |      98.3% | 96.1–99.3 | passes          |
| Platform meetings, four platforms pooled             |        104 / 112 |      92.9% | 86.5–96.3 | below 95%       |
| Agenda items: CivicClerk                             |          59 / 60 |      98.3% | 91.1–99.7 | point passes    |
| Agenda items: eScribe                                |          39 / 40 |      97.5% | 87.1–99.6 | too few judged  |
| Agenda items: Legistar                               |          52 / 60 |      86.7% | 75.8–93.1 | below 95%       |
| Roll-call votes: Legistar                            |          69 / 69 |     100.0% | 94.7–100  | point passes    |
| Roll-call votes: CivicClerk                          |          51 / 52 |      98.1% | 89.9–99.7 | too few judged  |
| Civic essential locations (seven categories, strict) |   46–76 of 55–89 | 69.9–85.4% | see TRUST | below 95%       |

These are the latest checks (re-checks on 2026-12-14 and 2026-12-22 data, fresh seeds). Earlier
checks of the same fields read higher (official website 87 / 88 on 2026-12-05) and are listed as
superseded in [`TRUST.md`](../release/v1/TRUST.md) and on [/accuracy](https://opendataworks.org/accuracy).

Our bar is 95% (97% for websites). "Point passes" means the point estimate meets the bar but the
interval's lower bound does not; "too few judged" means fewer than 60 rows could be judged, so the
result is not gated yet. Below the bar: official websites (nine of 261 wrong or not confirmed, five of them pages
about the place on a county's or a township association's site), Legistar
agenda items (mostly section headings), pooled platform meetings, and every civic-essential
category under the stricter guard rules the re-check applied (counting borderline pages, such as
a single notice or one permit type, against). Not yet measured on fresh data: the body-name field
of CivicClerk (87.8%) and eScribe (91.9%) meetings, both below the bar on 2026-12-03.

## Also loaded, not in v1

These sources are stored and joined to the directory but are not part of the v1 files. Counts as of
2026-12-03 unless noted.

| Dataset                           | What it is                                                                                         | Size and coverage                                                                                       | Check                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Census finances 2022 and 2024** | Revenue, taxes, spending and debt per government from the Census Bureau's unit files               | 2022: 38,408 governments joined; 2024 sample: 6,584. Together 99.2% by count, 99.9% by population[^q10] | 20/20 rows match an independent parse; Census imputations flagged[^fin] |
| **Census employment by function** | Full- and part-time jobs and March payroll by function, 2022. Totals only, no names                | 38,074 governments (98.3% by count)[^q11]                                                               | 20/20 rows match an independent parse; imputations flagged[^emp]        |
| **EPA drinking water systems**    | Each public water system, five years of violations and its latest lead result, joined to its owner | 49,342 systems; 13,144 joined to 13,110 governments[^q12]                                               | 50/50 seeded joins correct (CI 92.9–100)[^water]                        |
| **Census building permits**       | New housing units permitted per place and county, 2025 annual and monthly                          | 20,016 of 20,070 place rows joined; 19,966 governments[^bps]                                            | 6/6 rows read back match the raw Census file[^bps]                      |
| **Opioid money received**         | Settlement payments to each government in Minnesota, New York and Ohio                             | 709 of 711 recipients linked; received-vs-spent for 872 governments[^orx]                               | Matching never guesses: MN 120/120, NY 63/63, OH 526/528, 2 held[^orx]  |
| **Officials roster**              | People who hold seats, with the terms the source states                                            | 5,937 officials in 358 governments; 738 verified in 95[^q9]                                             | Terms 30/30 against the live source[^off]                               |

## Topic trackers (pilots)

Ten pilot trackers search the agenda data for one subject, then keep an item only when its own
official record says so. Each row has a quote, a link to the official record and the sha256 of
the stored copy it was checked against. **10,061 rows in all.** They searched the Legistar,
CivicClerk and eScribe portals only, so they lean to larger places. Index:
[`research/README.md`](research/README.md).

| Tracker                      | Rows · governments · states · people served | Checks                                                                         |
| ---------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------ |
| Data centers[^dc]            | 298 · 217 · 39 · 39.5M                      | Every quote matched the record (287 exact, 11 by OCR, fields or text copy)     |
| Tax incentives[^ti]          | 1,108 · 196 · 38 · 30.2M                    | All 289 quotes in stored copies; hand check 27/30 right as extracted (3 fixed) |
| Surveillance tech[^st]       | 753 · 229 · 42 · 40.6M                      | 753/753 quotes in stored copies; 136/138 re-fetched live                       |
| Opioid settlements[^os]      | 512 · 171 · 32 · 39.2M                      | 246/246 quotes in stored copies; 76/76 source files still carry them           |
| Energy siting[^es]           | 243 · 97 · 29 · 22.7M                       | 92 of 100 hand-triaged candidates verified                                     |
| Immigration enforcement[^ie] | 331 · 91 · 26 · 26.9M                       | 151/151 in stored copies; 36/36 live                                           |
| Police settlements[^ps]      | 40 · 9 · 7 · 2.9M                           | 34/34 quotes; 24/24 source files byte-identical on re-fetch                    |
| Local AI[^ai]                | 332 · 150 · 34 · 35.1M                      | 176/176 in stored copies; 78/78 live                                           |
| No-bid contracts[^nb]        | 3,750 · 256 · 38 · 46.9M                    | 2,041/2,041 quotes exact; hand check 59/60 (CI 91.1–99.7)                      |
| Housing and zoning[^hz]      | 2,694 · 299 · 45 · 45.9M                    | 1,129/1,129 in stored copies; 312/312 live                                     |

## How we verify

Every upstream file (a Census zip, a platform's answer, a meeting page) is downloaded once, stored
byte for byte, and registered with its sha256 before anything is read from it. A value is recorded
only with the source it came from: a website, for example, is a candidate until a check of the
live site accepts it. Accuracy is measured on seeded random samples checked by hand. Every fetch
follows our [crawl policy](CRAWL-POLICY.md): an honest User-Agent, robots.txt honored, no
work-arounds of walls, stop on any block.

## Privacy

Committed evidence and data cards carry no names of private individuals (plaintiffs,
payees, applicants, residents), even when an official agenda prints them. Public officials acting
in office, agencies and companies may be named. The officials roster names people in
office and stores no contact details;
payroll is carried only as Census totals by function, never per person. Agenda items and
meeting names, on the site and in the files, are exactly as the government published them, names
included; a person's name is removed on request ([content policy](CONTENT-POLICY.md)).

## What is not yet here

- Directory: 9,212 active governments are still open (8,627 searched without a result, 585 not yet
  looked at), mostly small townships.
- Meetings from governments' own pages: 3,955 rows in v1, only those whose agenda or minutes names
  the exact date; the set grows as more documents are read.
- Agenda items cover 550 governments, all on vendor portals. Items read from AgendaCenter agenda
  PDFs are being added since 2026-12-23, with their own label: they are the items we could read, and
  the agenda may list more. Only about one agenda in six is read; the rest are left out, not guessed.
- Samples are about 100 rows per stratum, so intervals are wide.
- One maintainer, who works with AI tools.

---

[^manifest]: `release/v1/manifest-v1.json`, `governments.coverage`; `release/v1/README.md` explains the statuses.

[^q13]: Q13 in `funder-brief-queries.sql`.

[^q9]: Q9. Method: `docs/research/officials-roster/README.md`.

[^off]: `docs/research/officials-roster/README.md` ("30/30 hand check against Legistar's live records").

[^q10]: Q10. 2024 is a Census sample survey; each government shows its latest year.

[^q11]: Q11.

[^fin]: `docs/data-card.md`, "Government finances", including what a survey year covers and the Census Bureau's caution that unit figures are not a time series.

[^emp]: `docs/data-card.md`, "Government employment and payroll".

[^q12]: Q12. A system can serve many places; unjoined systems are mostly private, state, federal or special-district owners, each with a recorded reason.

[^water]: `docs/research/epa-water/README.md`, "Hand check", and `hand-check.csv`.

[^bps]: `docs/audits/2026-12-05-results-log.md`, "New structured sources"; `projects/gap-map/core/src/census-bps.ts`.

[^orx]: `docs/research/opioid-settlements-pilot/RECEIVED.md` and `received_vs_spent.csv`.

[^dc]: `docs/research/datacenter-pilot/DATA_CARD.md` and `SUMMARY.md`.

[^ti]: `docs/research/tax-incentives-pilot/DATA_CARD.md`; hand check in `README.md`.

[^st]: `docs/research/surveillance-tech-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^os]: `docs/research/opioid-settlements-pilot/DATA_CARD.md`; `README.md`.

[^es]: `docs/research/energy-siting-pilot/DATA_CARD.md`; `README.md`.

[^ie]: `docs/research/immigration-enforcement-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^ps]: `docs/research/police-settlements-pilot/DATA_CARD.md`; `README.md`.

[^ai]: `docs/research/local-ai-pilot/DATA_CARD.md`; `README.md`, "Precision".

[^nb]: `docs/research/no-bid-contracts-pilot/DATA_CARD.md`; `hand_check.csv`.

[^hz]: `docs/research/housing-zoning-pilot/DATA_CARD.md`; `README.md`, "Precision".
