# Open Data Works

An open, source-linked record of U.S. local government. Done so far:

- **Every government listed:** all 38,736 counties, cities, towns and townships in the Census of
  Governments.
- **Official websites resolved** (found, or confirmed not to exist) for 76.2% of active
  governments by count and 99.2% by population (each government's population summed).
- **An index of public meetings, agenda items and recorded votes.**

Next: where each government publishes its meetings, budget, ordinances, elections, permits,
public records and notices.

## Data: start with the v1 release

**[`release/v1/`](release/v1/README.md)** has the files, their counts and checksums
([`manifest-v1.json`](release/v1/manifest-v1.json)), every column
([`DATA-DICTIONARY.md`](release/v1/DATA-DICTIONARY.md)) and how accurate each part is, measured
on random samples checked by hand ([`TRUST.md`](release/v1/TRUST.md)).

In the 2026-12-07 export: a website directory resolving 76.2% of active governments by count and
99.2% by population (summed), 301,296 meetings, 459,736 agenda items and 795,468 roll-call votes.

What the data covers and where it is weak: [`docs/data-card.md`](docs/data-card.md). For
funders: [`docs/FUNDER_BRIEF.md`](docs/FUNDER_BRIEF.md).

## How it works

1. Source files (Census, the CISA .gov registry, Wikidata, meeting platforms) are downloaded and
   stored as-is, then shaped into queryable tables.
2. Candidate websites from each source are verified by fetching the page and confirming it
   names the government; only verified sites enter the directory. A site that answers but blocks
   automated visits enters when the .gov registry, a directory of governments or our research names it.
3. Accuracy is measured on seeded random samples checked by hand, with the sample size and a
   95% interval.
4. Every fetch follows the [crawl policy](docs/CRAWL-POLICY.md): an honest User-Agent,
   robots.txt honored, no work-arounds of walls.

## Who maintains this

Maintained by Tuan Vu, who works with AI tools. Questions and corrections go through
[GitHub issues](https://github.com/Open-Data-Works/open-data-works/issues); see
[`CONTRIBUTING.md`](CONTRIBUTING.md).

## Developers

```bash
pnpm install
pnpm turbo run lint type-check test
```

Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## License

- Code: Apache-2.0 (`LICENSE`).
- Website list (each government's `website_url`, its status and the accepted candidate's
  provenance columns): CC0 1.0.
- All other data (civic essentials, meetings index, verification evidence, docs): CC BY 4.0.
  Source attributions travel with it.

Exact files and columns: [`DATA-LICENSE.md`](DATA-LICENSE.md).
