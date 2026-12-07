# open-data-works

A directory of U.S. local government websites, built on Cloudflare.

**Goal 1:** for every general-purpose government in the Census of Governments — 38,736
counties, municipalities and townships — record its official website with verifiable
provenance, then where each civic essential (meetings, budgets, ordinances, elections,
permits, public records, notices) can be found on it.

Status: rebuilt from scratch on 2026-10-07 (see `docs/adr/0024-reset-goal-1-directory.md`).
The earlier scorecard is preserved in git history at commit `eafa64a`.

## How it works

1. Source files (Census, the CISA .gov registry, Wikidata) are downloaded and stored as-is,
   then shaped into queryable tables.
2. Candidate websites from each source are verified by fetching the page and confirming it
   names the government; only verified sites enter the directory.
3. Scheduled jobs handle the bulk work; AI research handles what scripts cannot.

## Development

```bash
pnpm install
pnpm turbo run lint type-check test
```

See `CLAUDE.md` and `AGENTS.md` for architecture and conventions.

## License

- Code: Apache-2.0 (`LICENSE`).
- Website list (each government's `website_url`, its status and the accepted candidate's
  provenance columns): CC0 1.0.
- All other data (civic essentials, verification evidence, docs): CC BY 4.0. Source attributions
  travel with it.

Exact files and columns: `DATA-LICENSE.md`. What the data covers and where it is weak:
`docs/data-card.md`.
