# Skill: Add a Worker

Worker author. ALWAYS invoke this skill when adding a new Cloudflare Worker to `projects/gap-map/workers/`. Do not create the files manually from memory — use this skill first to ensure all sync points are complete and the worker's `lint`/`type-check`/`test` scripts are declared.

---

## Step 1 — Choose the worker type

| Type           | Trigger           | Export shape                                                     |
| -------------- | ----------------- | ---------------------------------------------------------------- |
| Cron           | `scheduled` event | `export default { async scheduled(event, env, ctx) {} }`         |
| Queue consumer | Queue batch       | `export default { async queue(batch, env) {} }`                  |
| HTTP           | Fetch (Hono)      | `const app = new Hono<{ Bindings: Env }>(); export default app;` |

---

## Step 2 — Create the directory and files

```bash
mkdir -p projects/gap-map/workers/{name}/src/__tests__
```

### `projects/gap-map/workers/{name}/package.json`

```json
{
  "name": "@gap-map/{name}",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "lint": "eslint src/",
    "type-check": "tsc --noEmit",
    "test": "vitest run"
  },
  "devDependencies": {
    "@cloudflare/workers-types": "^4.20260101.0",
    "typescript": "*",
    "vitest": "^3.0.0"
  }
}
```

### `projects/gap-map/workers/{name}/wrangler.toml`

```toml
name = "gap-map-{name}"
main = "src/index.ts"
compatibility_date = "2024-09-23"

# Add only the bindings this worker actually needs:
[[d1_databases]]
binding = "GAPMAP_DB"
database_name = "gapmap-db"
database_id = "GAPMAP_DB_ID_PLACEHOLDER"
```

Use `*_PLACEHOLDER` for all resource IDs. CI substitutes real values. Never commit real IDs.

### `projects/gap-map/workers/{name}/tsconfig.json`

```json
{
  "extends": "../../../../tsconfig.base.json",
  "compilerOptions": {
    "types": ["@cloudflare/workers-types"]
  },
  "include": ["src/**/*.ts"]
}
```

### `projects/gap-map/workers/{name}/src/index.ts`

Scaffold for the chosen worker type (see Step 1).

### `projects/gap-map/workers/{name}/vitest.config.ts`

```typescript
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { environment: "node" },
});
```

---

## Step 3 — Write at least one test

```typescript
// src/__tests__/{name}.test.ts
import { describe, it, expect } from "vitest";

describe("{name} worker", () => {
  it("placeholder — replace with real tests", () => {
    expect(true).toBe(true);
  });
});
```

---

## Step 4 — Verify workspace glob covers it

`pnpm-workspace.yaml` already includes `projects/gap-map/workers/*`. No change needed unless the new worker is outside that pattern.

---

## Step 5 — Add deploy script to gap-map package.json

```json
"deploy:{name}": "cd workers/{name} && wrangler deploy"
```

---

## Step 6 — Update AGENTS.md

Add a row to the **Worker inventory** table in `AGENTS.md`.

---

## Completeness check

```
□ workers/{name}/package.json  (lint, type-check, test scripts)
□ workers/{name}/wrangler.toml  (placeholder IDs)
□ workers/{name}/tsconfig.json
□ workers/{name}/src/index.ts
□ workers/{name}/vitest.config.ts
□ workers/{name}/src/__tests__/{name}.test.ts
□ AGENTS.md worker inventory updated
□ deploy.yml change-detection covers the new worker
□ pnpm turbo lint type-check test --filter=@gap-map/{name} passes
```
