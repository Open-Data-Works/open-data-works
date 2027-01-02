# Architecture

How Open Data Works is built, in one page. TypeScript end to end on Cloudflare Workers, D1 (SQLite)
and R2 (object storage), in a pnpm + Turborepo monorepo.

## Layout

```
packages/            shared utilities, no project logic
  logger/            structured logger for Workers Observability
  robots/            robots.txt fetch and parse, crawl etiquette
  fips/              FIPS state code lookups
projects/gap-map/
  core/              @gap-map/core: all business logic (parsers, verification, flows)
  workers/api        Hono HTTP worker; the only code that touches the database
  workers/mcp        remote MCP server; reaches data only through the api
  migrations/        D1 schema
  scripts/           loaders and exports, run from CI or a maintainer session
  ops/               tested SQL queries for operating the live system
release/v1/          the v1 release package: manifest, data dictionary, trust report
docs/                data card, audits, benchmarks, research pilots, decisions (ADRs)
```

## Data flow

1. **Sources are stored raw first.** Every upstream file (Census Government Units, the CISA .gov
   registry, Wikidata, Census finance and employment files, a meeting platform's answer, a
   crawled page) is stored byte for byte in R2 and registered with its sha256 in
   `source_snapshots` before anything is read from it. Shaped `src_*` tables carry the snapshot
   id, so every value traces to its file.
2. **The denominator.** `governments` holds the 38,736 general-purpose governments of the Census
   of Governments (counties, municipalities, townships), with dissolutions and mergers recorded
   in `government_dissolutions`.
3. **Websites are candidates until checked.** Each source proposes URLs as `website_candidates`.
   A bounded verification job fetches each candidate and checks that the page names the
   government; only an accepted candidate sets `government_websites.website_url`. "No website"
   is evidence too (`website_absences`), kept apart from "not found".
4. **Civic essentials.** A crawler proposes where meetings, budget, ordinances, elections,
   permits, public records and notices live on each found website; a validator confirms each
   page, and the page is kept as evidence.
5. **Meetings index.** Meeting listings, agenda items and roll-call votes are read from the
   platforms a government's website links to (Legistar, CivicClerk, eScribe, AgendaCenter, Municode Meetings, iQM2) and
   from governments' own meetings pages. Documents are linked, never copied.
6. **Publishing gates.** Exports and the public api apply the same gates (for example, a meeting
   from a platform account shared with another government is withheld). Accuracy is measured on
   seeded random samples checked by hand (`docs/benchmarks/`, summarised in
   `release/v1/TRUST.md`).
7. **Run log.** Every job writes an append-only `flow_runs` row (`run_marker` and `server_use` rows
   alone are updated, while their run is on).

The schema is in `projects/gap-map/migrations/`; the v1 columns are described in
`release/v1/DATA-DICTIONARY.md`.

## Quality gates

- `pnpm turbo run lint type-check test` runs in CI on every pull request and as the pre-commit
  hook. TypeScript strict; tests are Vitest in Node with hand-written D1 and fetch mocks.
- Every list of valid values (statuses, categories, verdicts) has a completeness test.
- No Cloudflare resource ids are committed; CI resolves them by name at deploy.

## Deploy and backups

On merge to `main`, CI applies D1 migrations and deploys the changed workers. The nightly public
data files are built by the api Worker's cron (04:45 UTC, `core/src/nightly-job.ts`). D1 Time Travel
(on for every D1 database, point-in-time restore for the last 30 days, no job to run) is the
database's backup; the GitHub export workflow (`gap-map-backup.yml`, a SQL dump to R2 kept 30 days)
is a second, offline copy. D1 answers no query while it exports, about 3 minutes a day.

## Crawling

Every fetch follows [`CRAWL-POLICY.md`](CRAWL-POLICY.md).
