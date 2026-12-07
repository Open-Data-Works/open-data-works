# Worker Patterns

Conventions for Cloudflare Workers in `projects/gap-map/workers/`.

---

## Worker types in this repo

| Worker | Type                            | Export shape                         |
| ------ | ------------------------------- | ------------------------------------ |
| `api`  | HTTP (always-on, Hono)          | `export default app` (Hono instance) |
| `mcp`  | HTTP (MCP server, GitHub OAuth) | `export default { fetch }`           |

---

## wrangler.toml conventions

Every worker's `wrangler.toml` uses placeholder sentinel values for Cloudflare resource IDs:

```toml
[[d1_databases]]
binding = "GAPMAP_DB"
database_name = "civic-directory"
database_id = "D1_ID_RESOLVED_IN_CI"   # resolved by name in CI (.github/scripts/resolve-d1-id.mjs)

[[kv_namespaces]]
binding = "OAUTH_KV"
id = "MCP_OAUTH_KV_ID_PLACEHOLDER"
```

CI resolves or substitutes real IDs before deploying (see `deploy.yml`). For local dev, copy `.dev.vars.example` to `.dev.vars` and add your real IDs there — never commit real IDs.

Never commit real resource IDs — see `.claude/rules/deploy-and-provision.md` for how CI fills them in.

---

## Bindings → TypeScript Env interface

Every worker declares its bindings in a local `Env` interface:

```typescript
export interface Env {
  GAPMAP_DB: D1Database; // from [[d1_databases]] binding
  SYNC_API: Fetcher; // from [[services]] binding
  API_SVC: Fetcher; // service binding to gap-map-api (mcp only)
  OAUTH_KV: KVNamespace; // from [[kv_namespaces]] binding (mcp only)
}
```

Binding names are SCREAMING_SNAKE and must exactly match the `binding =` value in `wrangler.toml`.

---

## Required scripts in every worker package.json

```json
{
  "scripts": {
    "lint": "eslint src/",
    "type-check": "tsc --noEmit",
    "test": "vitest run"
  }
}
```

All three are required. Turbo silently skips a missing task rather than failing, so a worker without `lint`/`type-check`/`test` can pass CI unchecked — always declare all three.

---

## New worker checklist

When adding a worker to `projects/gap-map/workers/`:

```
□ Create workers/{name}/
□ Create workers/{name}/package.json  (@gap-map/{name}, scripts: lint/type-check/test, devDeps: @cloudflare/workers-types typescript vitest)
□ Create workers/{name}/wrangler.toml  (name: gap-map-{name}, main: src/index.ts, placeholder IDs for all bindings)
□ Create workers/{name}/tsconfig.json  (extends ../../../../tsconfig.base.json, types: @cloudflare/workers-types)
□ Create workers/{name}/src/index.ts  (correct export shape for cron/queue/http)
□ Verify pnpm-workspace.yaml glob covers it  (projects/gap-map/workers/* already does)
□ Create workers/{name}/src/__tests__/{name}.test.ts  (at minimum one test)
□ Add deploy script to projects/gap-map/package.json
□ Update AGENTS.md worker inventory table
```

Use `.claude/skills/add-worker/SKILL.md` for the full step-by-step procedure.

---

## Deployment sequence

```bash
# 1. Build shared packages (workers import from these)
pnpm turbo build --filter=@open-data-works/*

# 2. Type-check
pnpm turbo type-check --filter=@gap-map/*

# 3. Deploy (substitute placeholder IDs first in CI)
cd projects/gap-map/workers/api && wrangler deploy
```

Workers are deployed independently. The deploy workflow (`deploy.yml`) handles both workers in sequence.
