# ADR 0024: Reset to Goal 1 — the government website directory

**Status:** Accepted · **Date:** 2026-10-07

## Decision

Start over on a narrow goal: for every general-purpose U.S. government in the Census of
Governments (38,736 counties, municipalities and townships), record its official website and,
next, where each civic essential lives on it. The directory is the product; scores and public
pages come after coverage milestones are met (25/50/75/85/90/95/97/99/100%, tracked by count
and by population).

## What changed

- **Data:** a new D1 database `civic-directory` with one clean migration. The pre-reset
  database `gapmap-db` (and `dss-db`) are left untouched as archives until 2026-11-07, then
  deleted. Nothing reads from them.
- **Provenance first:** raw source files in R2 `civic-sources`, registered in
  `source_snapshots`, shaped into `src_*` tables (`.claude/rules/sources.md`). A website is
  written only from a verified `website_candidates` row.
- **Removed:** the Data Source Sync project and its packages, the seven category-extraction
  flows, meeting-records, pattern rules, knowledge base, saved filters, the admin SPA, the
  public scorecard site, the retired classifier/cron workers, and 22 superseded ADRs.
- **Kept:** `@open-data-works/{logger,robots,fips}`, the api and mcp worker shells (health
  check; GitHub-OAuth MCP with the guarded URL fetch tool), the sitemap fetcher, HTML link
  helpers and vendor fingerprints in `@gap-map/core`, CI and pre-commit tooling, and reusable UI
  examples under `reference/` (not built or deployed).
- **Operations:** Claude is the admin console. The `ops-admin` skill holds tested queries run
  through the Cloudflare D1 MCP. Bulk gathering runs as scheduled Worker jobs; scheduled Claude
  routines handle the hard residue and propose rule improvements as PRs.
- **Deploys:** CI resolves the D1 id by database name (`.github/scripts/resolve-d1-id.mjs`), so
  switching databases needs no repository settings change.

## Why

The previous system scored sitemaps with URL regexes before it knew where governments'
websites were, could not assess the largest governments (no sitemap), had stale data and a
backup job that never stored a file. Trust has to be rebuilt from verifiable sources up.

Everything removed is recoverable from git history at commit `eafa64a`.
