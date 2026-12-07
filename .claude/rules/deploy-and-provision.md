# Deploy & Provision — CI ships code, MCP provisions and operates

The division of labor between **GitHub Actions** and the **Cloudflare/D1 MCP tools**. Get this
wrong and you either can't ship (MCP can't deploy code) or you lose the test gate and audit
trail (hand-deploying around CI).

---

## The rule

```
CI (GitHub Actions)  →  builds + test-gates + DEPLOYS worker/Pages code.
MCP (Cloudflare/D1)  →  PROVISIONS infra (D1/KV/R2), runs SQL, and OPERATES the live system.
```

**Why the split is not negotiable:** the Cloudflare MCP has **no deploy-a-Worker tool** (only
`workers_list` / `workers_get_worker(_code)` + data-plane creates/queries). You cannot publish
worker code from MCP, and hand-rolling an upload through the raw API reimplements `wrangler`'s
bundling — fragile, unbuilt, unaudited. CI is the only path that builds the TS, resolves
workspace deps, injects secrets, and ties a deploy to a commit (provenance + rollback).

| Task                               | Owner                                                                                     |
| ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Deploy a worker / Pages app        | **CI** (`wrangler deploy` in a workflow, on merge to `main`)                              |
| Create a D1/KV/R2 resource         | **MCP** (`d1_database_create`, …) — then wire its ID into CI                              |
| Apply a D1 migration               | **CI** (`wrangler d1 migrations apply`) — keeps wrangler's migration ledger authoritative |
| Seed / backfill / fix data         | **MCP** (`d1_database_query`)                                                             |
| Inspect prod data, read state      | **MCP**                                                                                   |
| Trigger a run / operate at runtime | **MCP** (the project's own MCP tools, or `d1_database_query` per the `ops-admin` skill)   |

---

## Resource IDs: provision via MCP, resolve in CI, never commit

1. Create the resource with the MCP tool.
2. **D1:** name it in `wrangler.toml` (`database_name`) and leave `database_id =
"D1_ID_RESOLVED_IN_CI"`. CI runs `.github/scripts/resolve-d1-id.mjs`, which looks the id up
   by name with the deploy token — no repository variable, no user action, and a missing
   database fails the deploy. Prefer this pattern for any new resource type that can be
   looked up by name.
3. **Other ids (e.g. the MCP OAuth KV):** keep the `*_PLACEHOLDER` sentinel; CI substitutes it
   from a GitHub repository variable. Hand the user the id + the variable name to set. Resource ids are non-secret; secrets
   (`*_SECRET`, API keys) are set on the worker (dashboard or `wrangler secret put`) after the
   first deploy — design the worker to degrade safely until they exist (empty auth secret →
   auth disabled; missing API key → documented fallback), so the first deploy is functional.

---

## Pushing to `main`: PR vs. direct

A PR's only automated gate is CI's check job (`turbo run lint type-check test`). The
**pre-commit hook (`lefthook.yml`, ADR 0003) runs that exact job**, so a commit that would fail
PR CI fails locally first. With the hook active, **pushing straight to `main` is acceptable when
the user has authorized it** — the validation is identical; you skip only the human-review step
and the CI round-trip.

Hard rules when pushing direct to `main`:

- **Never bypass the hook** (`--no-verify` is forbidden). The guarantee is only real if the gate
  always runs.
- The hook gates **code validation, not deploys.** Pushing to `main` triggers the deploy
  workflows; a wrangler/Cloudflare failure (e.g. the subdomain race above) surfaces _post-push_
  exactly as it would after merging a PR. So **still watch the deploy** (the CI app lacks
  `actions: write`, so fix-forward, don't re-run).
- If a change is **ambiguous, architectural, or hard to reverse**, open a PR for review anyway —
  the gate proves it compiles/passes, not that it's the right call.

## The PR → merge → watch → verify flow

The user has no local environment and merges to deploy. Drive it like this:

1. **Develop on the feature branch**; verify locally (see the pre-push gate below).
2. **Provision** any new infra via MCP; wire the id into the deploy workflow + give the user the
   variable to set.
3. **Open one PR.** CI (`ci.yml`) runs lint/type-check/test on affected packages.
4. **`subscribe_pr_activity`** to the PR. Webhooks deliver CI _failures_ and review comments —
   **but not CI success, new pushes, or merge transitions.** So also arm an hourly self check-in
   (`CronCreate`, recurring) that re-checks PR status + check runs and re-arms silently; cancel
   it (`CronDelete`) on merge/close.
5. On a **CI failure**: pull the job logs, fix on the branch, push (CI re-runs). On a small,
   unambiguous fix, just do it; if ambiguous or architectural, ask first.
6. After **merge**: confirm the deploy workflow(s) went green, then **verify live via MCP**
   (query the DB, trigger a dry-run) and report. Then `CronDelete` the check-in.

---

## Pre-push gate — run lint AND type-check AND test on affected packages

`type-check` passing is **not** sufficient. ESLint runs rules `tsc` does not (e.g.
`no-unnecessary-type-assertion`), and a **contract change in one package can break lint or tests
in a dependent or in test files** that type-check still accepts. Before every push that CI will
lint:

```
pnpm turbo run lint type-check test --filter=<each affected package>
```

Concretely: after changing a shared type/signature, re-run **lint** on the package _and its
dependents and their tests_, not just the package you edited. CI red on a one-line lint nit is a
wasted round-trip — catch it locally.

---

## Cross-worker deploy ordering (service bindings)

A worker with a `[[services]]` binding to another worker may fail to deploy if the target does
not exist yet. When adding a new service that existing workers bind to: deploy the **target
first**, supervise the **first** deploy, and re-run the dependent deploy if it races. Isolate a
new subsystem's deploy in its own workflow rather than refactoring a working pipeline under
uncertainty.

## Internal workers: `workers_dev = false`

A worker reached **only** via a service binding or cron (no public traffic) must set
`workers_dev = false` in its `wrangler.toml`. Two reasons:

1. **It avoids a first-deploy failure.** On a brand-new worker, wrangler uploads the script and
   then immediately calls the `*.workers.dev` subdomain API, which can race and fail with
   `This Worker does not exist on your account [code: 10007]` — the script exists but hasn't
   propagated to the subdomain endpoint yet. `workers_dev = false` skips that call entirely.
2. **It's the correct surface.** An internal worker should not have a public URL. Service
   bindings and cron triggers work regardless of `workers_dev`.

The CI integration here lacks `actions: write`, so an agent **cannot** re-run or dispatch a
failed deploy — fix the config and let the merge re-trigger the deploy, rather than relying on
a manual re-run.
