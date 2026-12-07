# Skill: Query Worker Logs

Log investigator. ALWAYS invoke this skill when asked to view, tail, debug, or investigate
Cloudflare Worker logs, errors, or runtime behavior in gap-map. Do not reach for `wrangler
tail` or guess at the API — it fails in this environment; use this skill's `execute` recipes,
which run server-side and project results to stay within context budget. Note: these recipes
cover **Workers only** — Pages (the admin/ui SPAs and admin's Pages Functions) is not in
Workers Logs (see `.claude/rules/observability.md`).

---

## Why this skill exists

- `wrangler tail` and direct `api.cloudflare.com` calls **fail here** — egress is restricted.
  The only working path is the Cloudflare MCP `execute` tool (`cloudflare.request()`,
  server-side, `accountId` pre-bound).
- Raw telemetry responses are **token bombs** (25 events ≈ 12k tokens; grouped counts dump a
  ~60-bucket `series`). Every recipe below **projects** the response. Never `return r.result`
  raw.

Reference (endpoints, body schema, keys, field taxonomy): `.claude/rules/observability.md`.

---

## Step 0 — Confirm what's deployed (optional)

Use the MCP `workers_list` tool to see worker script names. gap-map workers:
`gap-map-{api,mcp}`.

---

## Recipe 1 — Recent errors across all workers

```javascript
async () => {
  const to = Date.now(),
    from = to - 60 * 60 * 1000; // last 1h
  const r = await cloudflare.request({
    method: "POST",
    path: `/accounts/${accountId}/workers/observability/telemetry/query`,
    body: {
      queryId: "adhoc",
      timeframe: { from, to },
      view: "events",
      limit: 25,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters: [{ key: "$metadata.level", operation: "eq", value: "error", type: "string" }],
      },
      dry: false,
    },
  });
  return r.result.events.events.map((e) => ({
    ts: e.timestamp,
    svc: e.$workers?.scriptName,
    kind: e.error_kind,
    domain: e.domain,
    msg: e.source?.message,
  }));
};
```

## Recipe 2 — Errors for one worker over N hours

Change `limit`, the timeframe, and the `scriptName` value.

```javascript
async () => {
  const to = Date.now(),
    from = to - 24 * 60 * 60 * 1000;
  const r = await cloudflare.request({
    method: "POST",
    path: `/accounts/${accountId}/workers/observability/telemetry/query`,
    body: {
      queryId: "adhoc",
      timeframe: { from, to },
      view: "events",
      limit: 50,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters: [
          {
            key: "$workers.scriptName",
            operation: "eq",
            value: "gap-map-api",
            type: "string",
          },
          { key: "$metadata.level", operation: "eq", value: "error", type: "string" },
        ],
      },
      dry: false,
    },
  });
  return r.result.events.events.map((e) => ({
    ts: e.timestamp,
    domain: e.domain,
    kind: e.error_kind,
    msg: e.source?.message,
  }));
};
```

## Recipe 3 — Counts grouped by a key (aggregates only, drop `series`)

Group by `$workers.scriptName`, `error_kind`, `$workers.outcome`, etc.

```javascript
async () => {
  const to = Date.now(),
    from = to - 24 * 60 * 60 * 1000;
  const r = await cloudflare.request({
    method: "POST",
    path: `/accounts/${accountId}/workers/observability/telemetry/query`,
    body: {
      queryId: "adhoc",
      timeframe: { from, to },
      view: "calculations",
      limit: 50,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters: [{ key: "$metadata.level", operation: "eq", value: "error", type: "string" }],
        calculations: [{ alias: "events", operator: "count" }],
        groupBys: [{ type: "string", value: "error_kind" }],
      },
      dry: false,
    },
  });
  // aggregates only — the time-bucketed series[] is huge and usually unneeded.
  return r.result.calculations[0].aggregates.map((a) => ({ group: a.groupKey, count: a.value }));
};
```

## Recipe 4 — Trace one invocation by requestId

```javascript
async () => {
  const to = Date.now(),
    from = to - 6 * 60 * 60 * 1000;
  const r = await cloudflare.request({
    method: "POST",
    path: `/accounts/${accountId}/workers/observability/telemetry/query`,
    body: {
      queryId: "adhoc",
      timeframe: { from, to },
      view: "events",
      limit: 100,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters: [
          { key: "$metadata.requestId", operation: "eq", value: "REQUEST_ID_HERE", type: "string" },
        ],
      },
      dry: false,
    },
  });
  return r.result.events.events
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((e) => ({ ts: e.timestamp, lvl: e.$metadata?.level, msg: e.source?.message }));
};
```

## Recipe 5 — Discover indexed fields / unique values

```javascript
// What keys exist?  (swap path to .../telemetry/values with { key } for unique values)
async () => {
  const to = Date.now(),
    from = to - 24 * 60 * 60 * 1000;
  const r = await cloudflare.request({
    method: "POST",
    path: `/accounts/${accountId}/workers/observability/telemetry/keys`,
    body: { timeframe: { from, to }, datasets: ["cloudflare-workers"], limit: 200 },
  });
  return r.result.map((k) => k.key);
};
```

---

## Rules

1. **Project every response.** Map to `{ ts, svc, domain, kind, msg }` for events;
   `{ group, count }` for calculations. Never return `r.result` whole.
2. **Cap `limit`** (≤ 50 for events unless tracing) and **narrow the timeframe** first.
3. **Filter server-side**, not by returning everything and filtering in your head.
4. Custom fields (`domain`, `error_kind`) are only present on logs emitted **after** the
   structured-logging migration deployed — older lines only have `message`.
