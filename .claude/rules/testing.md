# Testing Conventions

Two-tier test architecture, both on Vitest (Node). Each tier has a different scope.

---

## Tier 1 — Package unit tests (Vitest, Node)

**Location:** `packages/{name}/src/__tests__/`
**Runner:** `vitest run` (standard Node environment)
**Scope:** Pure utility functions with deterministic input/output. No network, no D1, no Cloudflare bindings.

| Package           | Test file                      | What it covers                                                  |
| ----------------- | ------------------------------ | --------------------------------------------------------------- |
| `packages/fips`   | `src/__tests__/fips.test.ts`   | `lookupFips`, `lookupByState`, `isValidFips`, `stateFipsPrefix` |
| `packages/robots` | `src/__tests__/robots.test.ts` | `checkRobots` (mock fetch), `computeWaitMs`                     |

Run: `pnpm turbo test --filter=@open-data-works/*`

---

## Tier 2 — Worker unit tests (Vitest, Node + mocks)

**Location:** `projects/gap-map/workers/{name}/src/__tests__/`
**Runner:** `vitest run` with mock D1/KV/Queue objects
**Scope:** Worker business logic — HTTP response shapes, aggregation math, signal emission.

Mock pattern for D1 and KV:

```typescript
const mockD1 = {
  prepare: (sql: string) => ({
    bind: (...args: unknown[]) => ({
      all: async () => ({ results: [] }),
      first: async () => null,
    }),
    all: async () => ({ results: [] }),
  }),
  batch: async () => [],
} as unknown as D1Database;

const mockKV = {
  get: async (_key: string) => null,
  put: async () => {},
} as unknown as KVNamespace;
```

For Hono route tests, use `app.request(path, options?, mockEnv)`:

```typescript
const res = await app.request("/v1/coverage", {}, mockEnv);
expect(res.status).toBe(200);
```

Run: `pnpm turbo test --filter=@gap-map/*`

---

## When you add something, add a test

| What you add                       | Where to add the test                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------- |
| New function in `packages/`        | `packages/{name}/src/__tests__/*.test.ts`                                                   |
| New category-extraction flow       | `core/src/__tests__/{flow}.test.ts` (completeness test covers the flow's status vocabulary) |
| New API route                      | `workers/api/src/__tests__/{route}.test.ts`                                                 |
| New worker                         | `workers/{name}/src/__tests__/{name}.test.ts`                                               |
| New read of agenda or meeting text | An entry in `core/src/__tests__/public-text-guard.test.ts` (it fails until there is one)    |

---

## Tests that run a script

- `scriptRig()` (`core/src/__tests__/script-run.ts`) gives a copy of the scripts beside a build of core.
  Never load `core/dist` itself; `script-dist-guard.test.ts` fails a test that does.
- Give the `describe` its own `{ timeout: 30_000 }`: a child process can pass vitest's 5 s on a busy
  runner. Never raise the global timeout.
- Give each pretend site its own address (`127.0.0.10`, `.11` …) when a test has several: requests to
  one host wait at least 2 s for each other.
- Keep a test file under about 80 s; start a new file rather than adding to the longest one.

A saved agenda or page keeps no private person: replace residents, applicants, claimants, award
recipients and employees in personnel items with `[Name]`, and their home address with `[Address]`.
Officials acting in office stay. In test code use an invented name ("Gerald Voss"), never one from an
agenda, and a 555-01xx phone number.

---

## vitest.config.ts pattern

Every package and worker with tests needs a `vitest.config.ts`:

```typescript
import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { environment: "node" },
});
```
