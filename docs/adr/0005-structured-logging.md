# ADR 0005: Structured Logging & Observability Access

**Status:** Accepted
**Date:** 2026-06-14

---

## Context

Every gap-map worker has `[observability] enabled = true` in its `wrangler.toml`, so
Cloudflare ingests, indexes, and stores all `console` output for 7 days (Workers Logs,
GA). Despite this, the workers logged the wrong way, and we had no documented way to read
the logs back.

**Problem 1 — logs were strings, so their useful fields were not queryable.**
Workers Logs deserializes a logged object and indexes each top-level field as a key. The
official guidance is explicit:

| Logging code                     | Indexed as             | Queryable by       |
| -------------------------------- | ---------------------- | ------------------ |
| `console.log("user_id: " + 123)` | `{message:"user_id…"}` | full-text only     |
| `console.log({ user_id: 123 })`  | `{user_id: 123}`       | `user_id` as a key |

Every worker used the first form — e.g. a classifier failure was logged as the interpolated
string `[classifier] failed <domain>: <error>`. The domain and the failure category were
buried inside that string. Real example pulled from production logs: ~1,000 lines of
`[classifier] failed <domain>: Error: Queue send failed: Too Many Requests` that could not be
grouped by domain or by error category without text matching.

**Problem 2 — no enforcement.** `no-console` was set to `["warn", { allow: ["warn",
"error"] }]`, so `console.warn`/`console.error` (the two most-used) were permitted and the
rest were warnings, not errors. Nothing pushed code toward structured logs.

**Problem 3 — reading logs from an agent session is non-obvious.** In the web/agent
execution environment, outbound network egress is restricted by policy: `api.cloudflare.com`
is not in the allowlist, so `wrangler tail` and direct REST calls fail. The only working
path is the Cloudflare MCP server, whose `execute` tool runs `cloudflare.request()`
**server-side**. Raw query responses are also enormous (25 events ≈ 12k tokens; a grouped
24h count returns a 60-bucket time series), which wastes context unless projected.

This affects Pages too, with a sharp caveat. `projects/admin` ships a browser SPA (`src/`)
**and** a server-side Pages Function (`functions/api/[[path]].ts`); `projects/gap-map/ui` is a
browser-only SPA. Pages Functions run on the Workers runtime, but **Pages does not feed
Workers Logs** — per Cloudflare's Pages→Workers compatibility matrix, Workers Logs and Logpush
are ✅ for Workers and ❌ for Pages. So admin's Pages-Function logs are **not** queryable via
the telemetry API we rely on; they are only visible through `wrangler pages deployment tail`
(real-time, and blocked by egress here). Structured logging in the Pages Function is still
worthwhile hygiene — and becomes queryable the day admin migrates to a Worker with static
assets — but today only true Workers reach Observability.

---

## Decision

### 1. A shared structured logger: `@open-data-works/logger`

A zero-dependency logger in `packages/logger`. Chosen over pino/winston because Workers
Observability ingests `console` output natively — a logging framework adds bundle weight and
worker-runtime friction (worker-threads/transports) without benefit.

Key design points:

- **Emits the object, never a string.** The default sink calls `console[level](record)` with
  the record **object** so Observability indexes its fields. Passing `JSON.stringify(record)`
  would defeat the entire purpose (see the table above).
- **`createLogger({ service })`** — set `service` to the worker's script name so it aligns
  with `$workers.scriptName`.
- **`log.child({ requestId, domain })`** — bind context for correlation; child fields merge
  over parent, parent is never mutated.
- **Standard field taxonomy** (`requestId`, `domain`, `error_kind`, `error`, `durationMs`,
  `count`) so queries are uniform across workers. `error` values that are `Error`s serialize
  to `{ name, message, stack }`.
- **Level threshold, sampling, redaction.** `warn`/`error` always emit; `debug`/`info` honor
  `sampleRate` for hot paths (the classifier processes thousands of domains per run).
  `redact` blanks named fields to `"[redacted]"`.
- **Never throws.** A logging failure must not break a worker.
- **Isomorphic.** The only dependency is `console`, so the same logger runs in the browser
  SPAs. Browser logs surface in devtools but do **not** reach Observability (that backend
  only ingests Worker/Pages-Function invocations); a browser sink would need to POST to an
  endpoint. Documented, not built.

### 2. Enforce it: `no-console` → `error`

`eslint.config.js` sets `"no-console": "error"` for all application code, with two
exemptions: `packages/logger/**` (it _is_ the wrapper) and test files. All worker and
Pages-Function code must log through the logger. `admin`'s lint script is widened from
`eslint src/` to `eslint src/ functions/` so the Pages Function is actually linted.

### 3. Migrate all workers

The 18 `console.*` call sites across `analytics`, `orchestrator`, `classifier`,
`browser-classifier`, and `api` are converted to structured `log.*` calls, lifting `domain`,
`error_kind`, counts, and durations into fields. `mcp` and the SPAs had no `console` usage;
the lint rule governs them going forward.

### 4. Document the read path

The egress constraint, the MCP `execute` access pattern, the three telemetry endpoints
(`keys` / `query` / `values`), the query body shape (views, filters, calculations, groupBys),
the response shapes, and **token-discipline projection recipes** are captured so future
sessions don't re-derive them. The happy path ("view/tail/debug worker logs") gets a skill.

---

## Required System Additions

| Type          | What                                                             | File                                                                                               |
| ------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Package (new) | `@open-data-works/logger` — structured logger + unit tests       | `packages/logger/`                                                                                 |
| Lint (change) | `no-console: error`, exempt logger + tests                       | `eslint.config.js`                                                                                 |
| Lint (change) | admin lint covers `functions/`                                   | `projects/admin/package.json`                                                                      |
| Rule (new)    | Observability read path + logging field taxonomy                 | `.claude/rules/observability.md`                                                                   |
| Skill (new)   | Query worker logs via the MCP `execute` tool (projected recipes) | `.claude/skills/query-worker-logs/SKILL.md`                                                        |
| Migration     | 5 workers converted to `@open-data-works/logger`                 | `projects/gap-map/workers/{analytics,orchestrator,classifier,browser-classifier,api}/src/index.ts` |

---

## Consequences

**Enables:**

- Group/filter production logs by `domain`, `error_kind`, `service`, `outcome` — not text
  matching. The "Queue send failed: Too Many Requests" burst becomes a one-line
  `count() by error_kind` query.
- Per-invocation correlation via `requestId` child loggers.
- A single enforced logging discipline across workers, Pages Functions, and SPAs.
- Future sessions can read logs immediately using the documented MCP `execute` recipes
  without rediscovering the egress workaround.

**Costs / caveats:**

- Structured fields only become queryable **after the next deploy** — the migration cannot
  be verified live from the agent environment (no deploy access).
- Browser SPA logs are structured but do not reach Observability until a client sink is
  added.
- `head_sampling_rate` and the 256 KB-per-invocation log budget still apply upstream;
  high-volume `debug`/`info` should use the logger's `sampleRate`.

**Not in scope:**

- Logpush / Tail Worker export pipelines.
- A browser log-shipping sink.
- Tracing spans (`traceId`/`spanId` exist as Observability keys but the logger does not yet
  emit them).
