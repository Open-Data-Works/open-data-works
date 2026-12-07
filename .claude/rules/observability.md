# Observability & Logging

How to **read** Cloudflare Workers logs from this environment, and how to **write** logs so
they are queryable. Background and rationale: `docs/adr/0005-structured-logging.md`.

---

## Writing logs — always through `@open-data-works/logger`

Raw `console.*` is an ESLint **error** everywhere except `packages/logger/**` and test files.
All worker and Pages-Function code logs through the shared logger.

```typescript
import { createLogger } from "@open-data-works/logger";

const log = createLogger({ service: "gap-map-api" }); // service === $workers.scriptName

log.info("sitemap scan complete", { gov_unit_id, status: result.status, url_count: urlCount });

const reqLog = log.child({ requestId, gov_unit_id }); // bound context for correlation
reqLog.error("gov_units refresh failed", { error: err, error_kind: "sync_gov_units" });
```

**The one rule that matters:** the logger hands the record **object** to `console`, never a
string. Workers Logs indexes every top-level field of a logged object as a queryable key; a
string is only full-text searchable.

| Logging code                      | Indexed as             | Can you `… by domain`?  |
| --------------------------------- | ---------------------- | ----------------------- |
| `console.log("failed " + domain)` | `{message:"failed …"}` | no — text match only    |
| `log.error("failed", { domain })` | `{domain: "x.gov", …}` | yes — `domain` is a key |

### Field taxonomy

Use the standard field names so queries are uniform across workers. The source of truth is
`StandardFields` in `packages/logger/src/index.ts` (do not duplicate the list elsewhere —
import or reference it):

`requestId`, `domain`, `error_kind`, `error`, `durationMs`, `count`.

- `error` may be an `Error` — the logger serializes it to `{ name, message, stack }`.
- `error_kind` is a **coarse, low-cardinality** category for grouping (`rate_limited`,
  `timeout`, `queue_send_failed`, `db`, `integrity`, …). Group by `error_kind`, not by raw
  message.
- `service` and `ts` are added automatically.

Other notes: `warn`/`error` always emit; `debug`/`info` honor `sampleRate` — use it on hot
paths. Upstream limits still apply: `head_sampling_rate` in `wrangler.toml` and 256 KB of log
events per invocation.

**Only true Workers reach Workers Logs.** Two things do NOT show up in the telemetry queries
below:

- **Browser SPA logs** (any future UI) — they go to devtools
  only. To capture them, ship them to a Worker ingest endpoint (see ADR 0005).
- **Pages Functions** — Pages does not support Workers Logs or
  Logpush (Cloudflare's Pages→Workers matrix: ✅ Workers / ❌ Pages). Use `wrangler pages
deployment tail` for those, or serve the UI from a Worker with static assets. The shared
  logger is still used there for hygiene and a clean future migration.

---

## Reading logs — only via the Cloudflare MCP `execute` tool

`wrangler tail` and direct REST calls **do not work here**: outbound egress is restricted and
`api.cloudflare.com` is not allowlisted (`Host not in allowlist`). The working path is the
Cloudflare MCP server's `execute` tool, which runs `cloudflare.request()` **server-side**.
`accountId` is pre-bound inside that tool.

### Three telemetry endpoints

`POST /accounts/{accountId}/workers/observability/telemetry/{keys|query|values}`

- `keys` — list indexed fields: `{ timeframe, datasets:["cloudflare-workers"], limit }`
- `query` — run a query (below)
- `values` — unique values for one key

### `query` body shape

```jsonc
{
  "queryId": "adhoc",
  "timeframe": { "from": <unix ms>, "to": <unix ms> },
  "view": "events",            // "events" | "calculations" | "invocations"
  "limit": 25,
  "parameters": {
    "datasets": ["cloudflare-workers"],
    "filters": [               // operation: eq | neq | gt | gte | lt | lte | includes | exists
      { "key": "$metadata.level",   "operation": "eq", "value": "error", "type": "string" },
      { "key": "$workers.scriptName","operation": "eq", "value": "gap-map-api", "type": "string" }
    ],
    "calculations": [{ "alias": "events", "operator": "count" }], // calculations view
    "groupBys": [{ "type": "string", "value": "$workers.scriptName" }]
  },
  "dry": false
}
```

Useful indexed keys: `$workers.scriptName`, `$workers.outcome`, `$workers.eventType`,
`$workers.event.queue`, `$workers.wallTimeMs`, `$workers.cpuTimeMs`, `$metadata.level`,
`$metadata.message`, `$metadata.error`, `$metadata.requestId`, `$metadata.trigger`, plus any
custom field your structured logs emit (`domain`, `error_kind`, …).

### Response shapes

- `events` → `result.events.events[]`, each `{ timestamp, source:{level,message}, $workers, $metadata }`.
- `calculations` → `result.calculations[]` with `aggregates[]` (`groupKey`, `value`, `count`)
  **and** a verbose time-bucketed `series[]`.

---

## Token discipline — ALWAYS project inside the `execute` snippet

Raw responses are huge (25 events ≈ 12k tokens; a 24h grouped count dumps ~60 `series`
buckets). Never return the raw response. Project to the few fields you need and drop `series`.

```javascript
async () => {
  const to = Date.now(),
    from = to - 60 * 60 * 1000;
  const r = await cloudflare.request({
    method: "POST",
    path: `/accounts/${accountId}/workers/observability/telemetry/query`,
    body: {
      queryId: "adhoc",
      timeframe: { from, to },
      view: "events",
      limit: 20,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters: [{ key: "$metadata.level", operation: "eq", value: "error", type: "string" }],
      },
      dry: false,
    },
  });
  // Project — do NOT return r.result raw.
  return r.result.events.events.map((e) => ({
    ts: e.timestamp,
    svc: e.$workers?.scriptName,
    lvl: e.$metadata?.level,
    msg: e.source?.message,
  }));
};
```

For `calculations`, return `result.calculations[0].aggregates.map(a => ({ group: a.groupKey,
count: a.value }))` and ignore `series`.

Full recipe set: `.claude/skills/query-worker-logs/SKILL.md`.
