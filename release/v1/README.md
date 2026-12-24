# Open Data Works v1 release package

**Export:** 2026-12-07T05:29Z (`generated_at` in [`manifest-v1.json`](manifest-v1.json)).
**Download:** attached to the v1 release (link added at publish).

## What is in v1

Two datasets about U.S. general-purpose local governments (counties, municipalities and
townships in the Census of Governments):

1. **The website directory.** One row per government: its official website, the source that
   proposed it and the check that accepted it, and where each civic essential (meetings, budget,
   ordinances, elections, permits, public records, notices) lives on that website.
   File: `odw-governments` (written by `projects/gap-map/scripts/export-release.mjs`).
2. **The meetings index.** Public meetings and what they decide, read from the meeting platforms
   a government's website links to and from governments' own meetings pages:

   | File                | Rows                                                                        |
   | ------------------- | --------------------------------------------------------------------------- |
   | `odw-meetings`      | meetings listed by Legistar, CivicClerk, AgendaCenter, …                    |
   | `odw-meeting-pages` | meetings read from a government's own meetings page (1)                     |
   | `odw-agenda-items`  | agenda items: title, number, section, action, outcome (the motion's), topic |
   | `odw-votes`         | per-member roll-call votes on those items                                   |

   Files written by `projects/gap-map/scripts/export-v1.mjs`.

   (1) In this export (extractor page-v18): 3,955 rows from 1,436 governments covering
   20,058,887 people. Only rows whose agenda or minutes document was read and names the meeting's
   exact date are included; the set grows as more documents are read.

## Counts in this export (2026-12-07T05:29Z)

From [`manifest-v1.json`](manifest-v1.json), which lists every file's rows, bytes and sha256.

| File                |    Rows | Governments |      CSV | Parquet |
| ------------------- | ------: | ----------: | -------: | ------: |
| `odw-meetings`      | 301,296 |       2,343 |  99.7 MB | 12.3 MB |
| `odw-meeting-pages` |   3,955 |       1,436 |   0.8 MB |  0.3 MB |
| `odw-agenda-items`  | 459,736 |         550 | 151.1 MB | 35.8 MB |
| `odw-votes`         | 795,468 |         352 |  69.6 MB |  6.8 MB |
| `odw-governments`   |  38,736 |      38,736 |  14.2 MB |  4.8 MB |

The directory file `odw-governments` holds one row
for every government in the Census of Governments: 38,736, of which 38,627 are active (109 have
been dissolved or merged into another and stay in the file as inactive; for example, Wheatland
borough, PA became part of the City of Hermitage on 2024-01-01). Its manifest entry carries the coverage:

| Directory coverage (active governments) |    Resolved |          Of | Share |
| --------------------------------------- | ----------: | ----------: | ----: |
| By count                                |      29,415 |      38,627 | 76.2% |
| By population (summed, overlapping)     | 564,976,107 | 569,731,742 | 99.2% |

Population is each government's own population summed, so a city's residents also count in their county and the total exceeds the U.S. population. A government is _resolved_ when its website is found (25,279) or confirmed to have none (4,136).
The other 9,212 are still open: 8,627 searched without a result and 585 not yet looked at.

Agenda items by platform: Legistar 250,617, CivicClerk 200,135 (only meetings whose agenda PDF
matches the item tree), eScribe 8,984.

Votes by platform and value:

| Platform   |   Votes |     yes | absent |     no | other | abstain | recused |
| ---------- | ------: | ------: | -----: | -----: | ----: | ------: | ------: |
| Legistar   | 600,968 | 535,406 | 48,485 |  9,048 | 5,433 |   2,054 |     542 |
| CivicClerk | 194,500 | 190,098 |      0 |  3,256 |     0 |   1,146 |       0 |
| All        | 795,468 | 725,504 | 48,485 | 12,304 | 5,433 |   3,200 |     542 |

`other` is a member listed without a vote (`No Vote`, non-voting members, `Chair`, `Present`, …).
Vote values are as classed after the 2026-12-06 renormalize (`Voting Yes` → yes, `NAYES` → no,
`Abstain, COI` → abstain). The 2026 Legistar import (494,351 of the 600,968 Legistar votes) was
hand-checked 120 / 120 against Legistar's live roll calls on 2026-12-06 (95% CI 96.9–100;
`docs/audits/2026-12-rollcalls-audit.md`); the other 106,617 are from earlier loads. The latest
check, a re-check on 2026-12-14 data over all live Legistar votes, judged 69 / 69 (95% CI
94.7–100) and supersedes the 2026-12-06 and 2026-12-05 (25 / 25) checks. Every check is in [`TRUST.md`](TRUST.md).

Every file comes as CSV (UTF-8, RFC 4180) and Parquet with the same rows. Only rows that pass
the same publishing gates the api applies are exported. Each meetings-index row names the raw
source file it was read from (`snapshot_id`), which is stored unmodified.

- Columns, types, sources and gates: [`DATA-DICTIONARY.md`](DATA-DICTIONARY.md) (generated from
  the database migrations and the export code).
- Accuracy, methods, sample sizes and what is not checked yet: [`TRUST.md`](TRUST.md) (generated
  from `docs/benchmarks/*.json`).

## What is not in v1

- **Body and title of meetings read from governments' own pages.** The extractor reads them from
  link text and they are not checked, so only the date and the checked links ship.
- **Rows that fail a gate:** meetings from a platform account shared with another government or
  no longer listed; superseded agenda items; CivicClerk items whose agenda PDF does not match;
  votes recorded on an item that is not in that meeting; page meetings whose links are dead
  or unchecked, or with no agenda or minutes document read that names the meeting's date.
- **Document text.** Agendas, minutes and attachments are linked, never copied.
- **Links to meeting documents and agenda item attachments** (in the nightly files from the
  2026-12-25 build), the raw platform values (`outcome_raw`, `vote_raw`) and our own
  bookkeeping (candidate ids, crawl ids, evidence keys, AI session links).
- **Other loaded sources** (Census finance, employment and building permits, EPA water systems,
  opioid settlement payments, officials). They are documented in `docs/data-card.md` and may
  join a later release. Finance and officials are in the nightly files (opendataworks.org/data).
- **Special-purpose governments** (school districts, special districts) are outside the
  directory's scope.

## How the files are made

All commands only read the api and write local files. They create no bucket and publish nothing.

```
pnpm turbo build --filter=@gap-map/core
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-v1.mjs --dry-run
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-v1.mjs --out export/v1
# then, into the same folder (adds the directory to manifest-v1.json):
ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/export-release.mjs --version <v> --out export/v1
node projects/gap-map/scripts/release-v1-docs.mjs          # regenerate DATA-DICTIONARY.md, TRUST.md
node projects/gap-map/scripts/release-v1-docs.mjs --check  # fail if either is stale
```

`export-v1.mjs` is resumable: it records a cursor after every batch, so running the same command
again after a stop goes on where it stopped.

## Re-making the files

Run `export-v1.mjs` and then `export-release.mjs` into the same folder, in that order:
`export-v1.mjs` writes `manifest-v1.json` from its own tables, and `export-release.mjs` adds the
`governments` table (rows, coverage, bytes, sha256) to it. Copy `manifest-v1.json` into
`release/v1/` and run `release-v1-docs.mjs` so `TRUST.md` states the coverage from that manifest.
A new export changes the counts; check them against its manifest.

## License

[`DATA-LICENSE.md`](../../DATA-LICENSE.md) is the data license in force: the website list (each
government's website, its status and the accepted candidate's provenance) is dedicated to the
public domain under CC0 1.0, and all other compiled data is under CC BY 4.0. The code is under
Apache-2.0 ([`LICENSE`](../../LICENSE)). The government list itself comes from the U.S. Census
Bureau (public domain); cite the Census Bureau as the source of that original data.

## How to cite

> Open Data Works. _Open Data Works v1: U.S. local government website directory and meetings
> index._ Export 2026-12-07. <https://github.com/Open-Data-Works/open-data-works>

Please also cite the U.S. Census Bureau's Census of Governments for the government list.

## Corrections

Open an issue in the repository ([`CONTRIBUTING.md`](../../CONTRIBUTING.md) explains how). The
maintainer reviews issues; accepted corrections go through the same checks as every other
source and land in the next release.
