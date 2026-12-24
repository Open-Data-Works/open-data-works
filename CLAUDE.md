# Open Data Works — Claude Code Instructions

**Goal 1: the government website directory.** For every general-purpose U.S. government in
the Census of Governments (38,736 counties, municipalities and townships), record its official
website with provenance; next, where each civic essential (meetings, budget, ordinances,
elections, permits, records, notices) lives on it. Coverage milestones: 25 → 50 → 75 → 85 →
90 → 95 → 97 → 99 → 100%, by count and by population. See `docs/adr/0024-reset-goal-1-directory.md`.

TypeScript end to end on Cloudflare Workers, D1 and R2.

## Commands

| Command                                       | Purpose                                 |
| --------------------------------------------- | --------------------------------------- |
| `pnpm turbo run lint type-check test`         | The CI check (also the pre-commit)      |
| `pnpm turbo build --filter=@gap-map/core`     | Build core before dependents            |
| `pnpm format:check`                           | Prettier check                          |
| `node projects/gap-map/ops/render.mjs --list` | Ops queries (see the `ops-admin` skill) |

## Layout

```
packages/
  logger/   structured logger for Workers Observability
  robots/   robots.txt fetch + parse, crawl etiquette
  fips/     FIPS state code lookups
projects/gap-map/
  core/        @gap-map/core — all business logic (sitemap fetcher, HTML/link helpers,
               vendor fingerprints, flow_runs log); workers stay thin
  workers/api  Hono worker: the only thing that binds D1 (civic-directory)
  workers/mcp  remote MCP server (GitHub OAuth), guarded URL fetch tool; never binds D1
  migrations/  D1 schema for civic-directory
  ops/         tested SQL queries Claude runs as the admin console
reference/   UI examples kept for inspiration — not built, not deployed
```

## Cloudflare resources

| Resource | Name                   | Use                                                           |
| -------- | ---------------------- | ------------------------------------------------------------- |
| D1       | `civic-directory`      | The directory (binding `GAPMAP_DB` in api)                    |
| R2       | `civic-sources`        | Raw source files, never modified (`.claude/rules/sources.md`) |
| R2       | `civic-ledger-backups` | Daily D1 exports, auto-deleted after 30 days                  |
| D1       | `gapmap-db`, `dss-db`  | Pre-reset archives — read-only, delete after 2026-11-07       |

## Critical rules

- `packages/` holds utilities only; anything that knows the D1 schema lives in `projects/`.
- Only `api` binds D1. `mcp` reaches data through `api` (enforced by `mcp`'s shared-service test).
- Never write `government_websites.website_url` directly: insert a `website_candidates` row with its
  source; only a verified, accepted candidate updates the government.
- Every upstream source is stored raw in R2 and registered in `source_snapshots` before it is
  shaped into a `src_*` table (`.claude/rules/sources.md`).
- No real resource ids in git. D1 ids are resolved by name in CI
  (`.github/scripts/resolve-d1-id.mjs`).
- TypeScript strict; no floating promises; `import type`; no `console.*` (use the logger).
- `pnpm turbo run lint type-check test` must pass before any task is complete.

## Branch workflow

Branch from `origin/main`. Never stack a branch on a feature branch. If you find yourself on a
non-main branch you did not create, stop and confirm with the user.

## Autonomy boundaries

| Free to change                             | Ask first                              |
| ------------------------------------------ | -------------------------------------- |
| Worker and core logic, ops queries, tests  | D1 migrations (`migrations/*.sql`)     |
| Package utilities, types                   | `pnpm-workspace.yaml`, `turbo.json`    |
| Skill and rule files, CI workflows         | `SYSTEM.md`, `.claude/settings.json`   |
| Reference UI examples                      | Adding a new project under `projects/` |
| Data writes that follow the candidate rule | Deleting Cloudflare resources or data  |

## User environment

The user has **no local development environment**; Claude and its tools are the only hands.

- Never give instructions that require the user to run commands locally or click through the
  Cloudflare or GitHub UI. Use the MCP tools.
- Database reads and writes go through the Cloudflare D1 MCP tool (`d1_database_query`).
- Claude is the admin console: use the `ops-admin` skill for status, troubleshooting and fixes.
- If our own network policy blocks the container from a host, use the mcp worker's `gapmap_fetch_url` tool,
  which runs on Cloudflare; never after a site refused us (`core/src/site-refusals.ts`). WebSearch is the fallback for finding a government's website.

## References

- Lead, lanes and layers (who owns which tables, the board, handoffs) → `docs/lanes.md` — read it
  first; the user's decisions → `docs/decisions.md`
- Architecture, schema, flows → `AGENTS.md`
- Instruction system → `SYSTEM.md`
- Rules → `.claude/rules/` (sources, ai-readers, deploy-and-provision, worker-patterns,
  observability, testing, golden-path, monorepo-patterns)
- Skills → `.claude/skills/` (auto-detected)
