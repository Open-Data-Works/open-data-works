# Skill: Add a Shared Package

Package author. ALWAYS invoke this skill when creating a new shared utility package under `packages/`. Do not create the directory without registering it and adding tests — use this skill first to ensure the package is complete and importable.

---

## Context

`packages/` contains utilities shared across workers. A package here must:

- Have zero knowledge of gap-map D1 tables, queue names, or Cloudflare resource IDs
- Export pure TypeScript functions or types
- Be importable as `@open-data-works/{name}` by any worker

---

## Step 1 — Create the directory structure

```bash
mkdir -p packages/{name}/src/__tests__
```

---

## Step 2 — Create `packages/{name}/package.json`

```json
{
  "name": "@open-data-works/{name}",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "tsc --project tsconfig.json",
    "lint": "eslint src/",
    "type-check": "tsc --noEmit",
    "test": "vitest run"
  },
  "devDependencies": {
    "typescript": "*",
    "vitest": "^3.0.0"
  }
}
```

---

## Step 3 — Create `packages/{name}/tsconfig.json`

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true
  },
  "include": ["src/**/*.ts"],
  "exclude": ["src/**/__tests__/**"]
}
```

---

## Step 4 — Create `packages/{name}/src/index.ts`

Export your public API. Keep it focused — a package should do one thing.

---

## Step 5 — Create `packages/{name}/vitest.config.ts`

```typescript
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { environment: "node" },
});
```

---

## Step 6 — Write tests

```typescript
// src/__tests__/{name}.test.ts
import { describe, it, expect } from "vitest";
import { myFunction } from "../index.js";

describe("myFunction", () => {
  it("returns expected value", () => {
    expect(myFunction("input")).toBe("expected");
  });
});
```

---

## Step 7 — Verify workspace glob

`pnpm-workspace.yaml` already includes `packages/*`. No change needed unless the package is outside that path.

---

## Step 8 — Update AGENTS.md

Add a row to the **Package descriptions** table in `AGENTS.md`.

---

## Completeness check

```
□ packages/{name}/package.json  (build, lint, type-check, test scripts)
□ packages/{name}/tsconfig.json
□ packages/{name}/src/index.ts  (public exports)
□ packages/{name}/vitest.config.ts
□ packages/{name}/src/__tests__/{name}.test.ts
□ AGENTS.md package descriptions table updated
□ pnpm turbo build --filter=@open-data-works/{name} passes
□ pnpm turbo test --filter=@open-data-works/{name} passes
```
