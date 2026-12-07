# Monorepo Patterns

Workspace boundary rules for open-data-works. Conventions kept in review and CI.

---

## The boundary

```
packages/     ← shared utilities only. Zero project-specific logic.
projects/     ← self-contained vertical slices. One deployable product each.
```

**Rule:** `projects/*` may import from `packages/*`. Nothing else crosses this line.

| Import direction                              | Allowed                                   |
| --------------------------------------------- | ----------------------------------------- |
| `projects/gap-map` → `packages/fips`          | Yes                                       |
| `projects/gap-map` → `packages/robots`        | Yes                                       |
| `packages/fips` → `projects/gap-map`          | No — packages must not reference projects |
| `projects/gap-map` → `projects/other-project` | No — cross-project imports forbidden      |

**What belongs in `packages/`:** pure utility functions, shared TypeScript types, data lookup tables. No D1 table names, no queue names, no Cloudflare binding references.

**What belongs in `projects/`:** anything that references gap-map's D1 schema, R2 bucket names, queue names, or Cloudflare resource IDs.

---

## pnpm workspace conventions

`pnpm-workspace.yaml` is the single source of truth for workspace membership:

```yaml
packages:
  - "packages/*" # shared utilities
  - "projects/gap-map" # gap-map project root
  - "projects/gap-map/workers/*" # individual workers
  - "projects/gap-map/ui" # React frontend
```

Package naming convention:

- Shared utilities: `@open-data-works/{name}` (e.g. `@open-data-works/fips`)
- Workers: `@gap-map/{name}` (e.g. `@gap-map/api`)
- UI: `@gap-map/ui`

When adding a new package or worker, register it in `pnpm-workspace.yaml`. The `packages/*` and `workers/*` globs already cover most cases — verify the glob matches before adding an explicit entry.

---

## Turborepo task graph

```
build   dependsOn: ["^build"]    # build packages before workers that import them
test    dependsOn: ["^build"]    # build first, then test
lint    dependsOn: []            # independent, runs in parallel
type-check dependsOn: []         # independent, runs in parallel
deploy  dependsOn: ["build", "test"]
```

Every package and worker that participates in a Turbo task must declare that task in its own `package.json` scripts. Turbo silently skips missing tasks — it does not fail — so a worker missing `lint`/`type-check` can pass CI unchecked. Declare all three (`lint`, `type-check`, `test`) when adding a worker.

---

## Boundary violations to watch for

These are conventions, kept in review (no automated gate today):

- `YOUR_*` or `*_PLACEHOLDER` strings in committed `wrangler.toml` files (CI substitutes real IDs at deploy time)
- TypeScript imports referencing another `projects/` subtree
- Worker `package.json` missing `lint` or `type-check` scripts (Turbo silently skips them — so CI can look green while a worker is unchecked)

If one of these recurs, codify it as an ESLint rule or a test rather than a prose reminder.
