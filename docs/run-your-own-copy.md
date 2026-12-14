# Run your own copy

How to stand up your own deployment of the directory on your own Cloudflare account. **Written
from the CI configuration and the deploy workflow; not yet tested end to end on a fresh account.**
Corrections welcome. If you only want the data, you do not need this: see
[`release/v1/README.md`](../release/v1/README.md) and [`DATA-LICENSE.md`](../DATA-LICENSE.md).

## What it needs

Cloudflare (a free account is enough to start, paid plans for larger loads): Workers, D1 (SQLite),
R2, and for some readers Workers AI. Node 20 or later and pnpm 9 or later. The code is built for
Cloudflare's bindings; there is no ported alternative
([`digital-public-good.md`](digital-public-good.md), indicator 4).

## Steps

1. **Fork and install.** `pnpm install`, then `pnpm turbo run lint type-check test` to see the
   checks pass.
2. **Create the resources**, with these exact names (the `wrangler.toml` files refer to them by
   name): D1 database `civic-directory`; R2 bucket `civic-sources`; optionally R2 bucket
   `civic-ledger-backups` for daily exports; a KV namespace for the `mcp` worker's OAuth state, only
   if you deploy `mcp`. Real ids are never committed:
   [`resolve-d1-id.mjs`](../.github/scripts/resolve-d1-id.mjs) looks up the D1 id by name at deploy.
3. **Set the repository secrets and variables** the deploy workflow reads
   ([`deploy.yml`](../.github/workflows/deploy.yml)): secrets `CF_API_TOKEN` and `CF_ACCOUNT_ID`;
   variables `CF_WORKERS_SUBDOMAIN` and, for `mcp`, `MCP_OAUTH_KV_ID`. The token needs permission to
   deploy Workers and edit D1, R2 and KV on the account.
4. **Change the domain.** `projects/gap-map/workers/site/wrangler.toml` routes the site to
   `opendataworks.org`. Replace it with your own domain, or remove the route to use a workers.dev
   address. Remove or change the optional daily-report email settings in the api's `wrangler.toml`
   if you have no Email Routing.
5. **Deploy.** Merge to `main` (or run the workflow by hand). CI applies the D1 migrations in
   `projects/gap-map/migrations/` and deploys `gap-map-api`, then `gap-map-site` (the site binds to
   the api, so the api goes first), then `mcp` if you use it.
6. **Load the data.** Nothing ships with the code. Load the Census government list first, then each
   source through its script in `projects/gap-map/scripts/` (`load-directory.mjs` for the Census
   governments, `load-source.mjs` and the `load-*.mjs` family for the others). Every source is stored
   raw in R2 and registered before it is shaped into tables
   ([`.claude/rules/sources.md`](../.claude/rules/sources.md)). The architecture is in
   [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`AGENTS.md`](../AGENTS.md); the schema is in the
   migrations.
7. **Check it.** Open the site, search for a government, and call `/v1/coverage`.

## Known gaps in this guide

- There is no single command that loads everything, and no seed dataset.
- Several scripts take options (a source, a state, a batch size) that are documented in the script,
  not here.
- Crawling scripts follow [`CRAWL-POLICY.md`](CRAWL-POLICY.md); set an honest User-Agent with your
  own contact address, not ours.
