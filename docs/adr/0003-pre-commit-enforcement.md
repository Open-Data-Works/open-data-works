# ADR 0003: Pre-Commit Enforcement

**Status:** Accepted — **implemented** (lefthook, 2026-06-24)
**Date:** 2026-06-12

> **Implemented.** `lefthook.yml` runs the **full CI check job** on pre-commit —
> `pnpm turbo lint type-check test` (not just lint/type-check as originally sketched) — plus
> prettier on staged files and a `--frozen-lockfile` integrity check. Lefthook is a root
> devDependency wired via the `prepare` script, so `pnpm install` reinstalls the git hook on
> every fresh clone. This brings pre-commit to **parity with `.github/workflows/ci.yml`**, which
> is what authorizes pushing straight to `main` (see `.claude/rules/deploy-and-provision.md`).
> Caveat: this gates _validation_; wrangler **deploy** failures still surface post-push in any
> flow (PR-merge or direct).

---

## Context

Linting, type-checking, and formatting are fully configured (ESLint 9.17, TypeScript strict, Prettier 3.4, Ruff for Python) but run only in CI. A developer can commit broken TypeScript, unformatted files, or structural violations and only discover the failure after a push triggers GitHub Actions.

Additionally, several classes of structural error are not caught by any existing tool:

| Error class                                                                   | Current state                                  |
| ----------------------------------------------------------------------------- | ---------------------------------------------- |
| `wrangler.toml` files committed with `YOUR_*` resource ID placeholders        | Not caught — will cause silent deploy failures |
| Cross-project TypeScript imports (`projects/A` → `projects/B`)                | Not caught by ESLint or tsc                    |
| New worker package missing required Turbo tasks (`lint`, `type-check`)        | Not caught                                     |
| WASM build output (`packages/classifier-core/pkg/`) absent when workers build | Build fails late with a confusing error        |

**Pre-commit tool options considered:**

| Tool                | Pros                                                                         | Cons                                                                                  |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Husky + lint-staged | Ecosystem default, well-documented                                           | Node.js runtime required for hook execution; lint-staged configuration is per-package |
| Lefthook            | Single binary, parallel execution, polyglot (TS + Rust + Python globs), fast | Less familiar than Husky                                                              |
| pre-commit (Python) | Polyglot, declarative                                                        | Adds Python dependency to a Node.js-primary workflow; slower                          |

Lefthook is the right fit: it handles three language runtimes with one config file, runs hooks in parallel, and has no runtime dependency.

---

## Decision

### 1. Lefthook for pre-commit hooks

Install Lefthook as a root devDependency. Configure `lefthook.yml` at the repo root.

**`lefthook.yml` structure:**

```yaml
pre-commit:
  parallel: true
  commands:
    prettier:
      glob: "*.{ts,tsx,js,json,md}"
      run: pnpm prettier --check {staged_files}

    eslint:
      glob: "*.{ts,tsx}"
      run: pnpm turbo lint --filter=[{staged_files}]

    type-check:
      glob: "*.{ts,tsx}"
      run: pnpm turbo type-check --filter=[{staged_files}]

    ruff:
      glob: "*.py"
      run: uv run ruff check {staged_files}

    validate-repo:
      run: node scripts/validate-repo.mjs
```

Lefthook is installed via `pnpm add -D lefthook` at the root and registered with `lefthook install` in the `prepare` script.

### 2. Validation script — `scripts/validate-repo.mjs`

A Node.js ESM script run on every pre-commit. Four checks:

| Check                    | What it scans                                               | Error condition                                                                       |
| ------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| No placeholder IDs       | All `wrangler.toml` files under `projects/` and `packages/` | Any value matching `/YOUR_[A-Z_]+/`                                                   |
| No cross-project imports | All `*.ts` files under `projects/gap-map/`                  | Import path containing another `projects/` subdirectory                               |
| Worker task completeness | All `package.json` files under `projects/gap-map/workers/`  | Missing `lint` or `type-check` script                                                 |
| WASM output present      | `packages/classifier-core/pkg/` directory                   | Absent when any `workers/*/src/` file imports from `@open-data-works/classifier-core` |

Script exits 0 on success, exits 1 with a descriptive error message on failure. The pre-commit hook blocks the commit on exit 1.

### 3. CI alignment

`repo-ci.yml` adds a `validate` job that runs `node scripts/validate-repo.mjs` — same script, same checks, no duplication.

---

## Required System Additions

| Type             | What                                                                            | File                                       |
| ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------ |
| Skill (new)      | Add a worker — includes task completeness checklist that the validator enforces | `.claude/skills/add-worker/SKILL.md`       |
| Rule (update)    | `worker-patterns.md` — note that `lint` + `type-check` are required scripts     | `.claude/rules/worker-patterns.md`         |
| Pre-commit check | Placeholder ID detection                                                        | `scripts/validate-repo.mjs`                |
| Pre-commit check | Cross-project import detection                                                  | `scripts/validate-repo.mjs`                |
| Pre-commit check | Worker task completeness                                                        | `scripts/validate-repo.mjs`                |
| Pre-commit check | WASM output presence                                                            | `scripts/validate-repo.mjs`                |
| Config (new)     | Lefthook hook registration                                                      | `lefthook.yml`                             |
| Test             | validate-repo.mjs self-tests (fixture files covering each error case)           | `scripts/__tests__/validate-repo.test.mjs` |

---

## Consequences

**Enables:**

- CI failures shift left — developer sees lint/type/format errors before push
- Structural violations (bad wrangler.toml, cross-project imports) are caught at commit time, not deploy time
- `scripts/validate-repo.mjs` is the single source of truth for structural rules — prose rules in `AGENTS.md` reference it rather than duplicate it

**Harder:**

- First commit after setup requires `lefthook install` — documented in `CLAUDE.md` setup section
- Parallel hook execution means error output may be interleaved — acceptable tradeoff for speed

**Deferred:**

- Commit message linting (conventional commits) — not enforced here; can be added to `lefthook.yml` as a `commit-msg` hook in a future ADR
- Auto-fix on pre-commit (Prettier `--write`, `ruff --fix`) — deferred to avoid surprising developers; currently check-only
