# Open Data Works v1 release package (DRAFT)

**Status: draft, unpublished.** Nothing in this folder has been released, uploaded or made public.
The license, the release date and every publishing step are the maintainer's decisions
(`docs/release-checklist.md`).

## What is in v1

Two datasets about U.S. general-purpose local governments (counties, municipalities and
townships in the Census of Governments):

1. **The website directory.** One row per government: its official website, the source that
   proposed it and the check that accepted it, and where each civic essential (meetings, budget,
   ordinances, elections, permits, public records, notices) lives on that website.
   File: `odw-governments` (written by `projects/gap-map/scripts/export-release.mjs`).
2. **The meetings index.** Public meetings and what they decide, read from the meeting platforms
   a government's website links to and from governments' own meetings pages:

   | File                | Rows                                                         |
   | ------------------- | ------------------------------------------------------------ |
   | `odw-meetings`      | meetings listed by Legistar, CivicClerk, AgendaCenter, …     |
   | `odw-meeting-pages` | meetings read from a government's own meetings page (1)      |
   | `odw-agenda-items`  | agenda items: title, number, section, action, outcome, topic |
   | `odw-votes`         | per-member roll-call votes on those items                    |

   Files written by `projects/gap-map/scripts/export-v1.mjs`.

   (1) As of 2026-12-06 (extractor page-v18): 3,955 rows from 1,436 governments covering
   20,058,887 people. Only rows whose agenda or minutes document was read and names the meeting's
   exact date are included; the set grows as more documents are read.

## Counts in the final export (2026-12-06)

From the local export's [`manifest-v1.json`](manifest-v1.json) (generated 2026-12-06T14:45:54Z; every file's sha256
checked against it, and the CSV row counts against its rows; the `odw-governments` entry was added to the
manifest later, at 2026-12-06T17:23Z, from its own export). Nothing has been uploaded.

| File                |    Rows | Governments |      CSV | Parquet |
| ------------------- | ------: | ----------: | -------: | ------: |
| `odw-meetings`      | 301,296 |       2,343 |  99.7 MB | 12.3 MB |
| `odw-meeting-pages` |   3,955 |       1,436 |   0.8 MB |  0.3 MB |
| `odw-agenda-items`  | 459,736 |         550 | 151.1 MB | 35.8 MB |
| `odw-votes`         | 795,468 |         352 |  69.6 MB |  6.8 MB |
| `odw-governments`   |  38,736 |      38,736 |  14.2 MB |  4.8 MB |

The directory file `odw-governments` (written by `export-release.mjs`, 2026-12-07) holds one row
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
hand-checked 120 / 120 against Legistar's live roll calls (95% CI 96.9–100;
`docs/audits/2026-12-rollcalls-audit.md`); the other 106,617 are from earlier loads. The 2026-12-05
check (25 / 25) drew from live Legistar votes on publishable items, not from one load. Every check is in [`TRUST.md`](TRUST.md).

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
- **Agenda item attachments**, the raw platform values (`outcome_raw`, `vote_raw`) and our own
  bookkeeping (candidate ids, crawl ids, evidence keys, AI session links).
- **Other loaded sources** (Census finance, employment and building permits, EPA water systems,
  opioid settlement payments, officials). They are documented in `docs/data-card.md` and may
  join a later release.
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

## Release notes: re-run both exports at release

The release step must re-run `export-v1.mjs` **and** `export-release.mjs` into the same folder, in
that order. The files written for this draft lived in a cloud container and are lost; only the
manifest and these documents are committed. Order matters: `export-v1.mjs` rewrites
`manifest-v1.json` from its own tables, and `export-release.mjs` then adds the `governments`
table (rows, coverage, bytes, sha256) to it. Then copy `manifest-v1.json` from that folder into `release/v1/` and run `release-v1-docs.mjs` so `TRUST.md` states the
coverage from that manifest. The counts above are as of 2026-12-06 and will change with a new
export; check them against the new manifest, not against this page.

## License (draft)

Two drafts await the maintainer's choice; neither is in effect, and the repository's root
`LICENSE` and `DATA-LICENSE.md` are unchanged:

- [`LICENSE-DATA.draft`](LICENSE-DATA.draft): CC BY 4.0 for the v1 data files (recommended).
- [`LICENSE-CODE.draft`](LICENSE-CODE.draft): Apache-2.0 for the code, as the repository today.

The open choice: `DATA-LICENSE.md` today dedicates the website list to the public domain (CC0)
and puts all other compiled data under CC BY 4.0. Either keep that split for v1, or license all
v1 data under CC BY 4.0 as the draft proposes. The government list itself comes from the U.S.
Census Bureau (public domain); cite the Census Bureau as the source of that original data.

## How to cite (draft)

Until a DOI is minted at release:

> Open Data Works. _Open Data Works v1: U.S. local government website directory and meetings
> index._ Version 2026.12-preview (draft). <repository or landing page URL, set at release>

At release the citation gains the release version, its date and a Zenodo DOI
(`docs/release-checklist.md`, Phase 2). Please also cite the U.S. Census Bureau's Census of
Governments for the government list.

## Corrections

The corrections channel is not open yet (`docs/release-checklist.md`, Phase 2). Until then,
corrections go through the repository's issues.
