import { describe, it, expect } from "vitest";
import { MAX_VERIFY_BATCH, MAX_EXTERNAL_PAGES, MAX_REQUEUE } from "@gap-map/core";
import {
  app,
  scheduled,
  verifyBatchSize,
  isStaleSweepTick,
  DEFAULT_VERIFY_BATCH,
  STALE_SWEEP_MAX_PAGES,
  STALE_SWEEP_PAGE,
  STALE_SWEEP_UTC,
  type Env,
} from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in with an empty backlog that records the SQL it was asked to run. */
function env(batch?: string) {
  const sql: { text: string; binds: unknown[] }[] = [];
  const stmt = (text: string) => ({
    bind: (...binds: unknown[]) => {
      sql.push({ text, binds });
      return {
        all: () => Promise.resolve({ results: [] }),
        run: () => Promise.resolve({ meta: { changes: 0 } }),
      };
    },
  });
  const db = { prepare: stmt, batch: () => Promise.resolve([]) } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
    ...(batch === undefined ? {} : { WEBSITE_VERIFY_BATCH: batch }),
  };
  return { env: e, sql };
}

const claimLimit = (sql: { text: string; binds: unknown[] }[]) =>
  sql.find((s) => /SET verdict = 'checking'[^]*government_id(?:, c?\.?id)? LIMIT \?/.test(s.text))
    ?.binds[1];

const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
const at = (iso: string) => ({ scheduledTime: Date.parse(iso) }) as ScheduledController;
const controller = at("2026-10-08T01:01:00Z");

describe("website verification cron", () => {
  it("reads the batch size from WEBSITE_VERIFY_BATCH, with a default", () => {
    expect(verifyBatchSize({ WEBSITE_VERIFY_BATCH: "25" })).toBe(25);
    expect(verifyBatchSize({})).toBe(DEFAULT_VERIFY_BATCH);
    expect(verifyBatchSize({ WEBSITE_VERIFY_BATCH: "lots" })).toBe(DEFAULT_VERIFY_BATCH);
  });

  it("claims one batch per tick", async () => {
    for (const minute of ["01", "10"]) {
      const { env: e, sql } = env("12");
      await scheduled(at(`2026-10-08T01:${minute}:00Z`), e, ctx);
      expect(claimLimit(sql)).toBe(12);
    }
  });

  it("scans for re-checks only every 10th minute", async () => {
    const off = env("12");
    await scheduled(at("2026-10-08T01:01:00Z"), off.env, ctx);
    expect(off.sql.some((s) => s.text.includes("ORDER BY verified_at"))).toBe(false);
    const on = env("12");
    await scheduled(at("2026-10-08T01:10:00Z"), on.env, ctx);
    expect(on.sql.some((s) => s.text.includes("ORDER BY verified_at"))).toBe(true);
  });

  it("does nothing when paused with 0", async () => {
    const { env: e, sql } = env("0");
    await scheduled(controller, e, ctx);
    expect(sql).toHaveLength(0);
  });
});

describe("POST /admin/websites/verify", () => {
  const post = (body: unknown) => ({ method: "POST", headers: AUTH, body: JSON.stringify(body) });

  it("runs a batch and returns its summary", async () => {
    const { env: e, sql } = env();
    const res = await app.request("/admin/websites/verify", post({ limit: 5 }), e);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ checked: 0, verdicts: {} });
    expect(claimLimit(sql)).toBe(5);
  });

  it.each([
    [{ limit: 0 }, /limit/],
    [{ limit: "5" }, /limit/],
    [{ candidate_ids: ["7"] }, /candidate_ids/],
    [{ candidate_ids: Array.from({ length: MAX_VERIFY_BATCH + 1 }, (_, i) => i) }, /at most/],
  ])("rejects %j", async (body, msg) => {
    const res = await app.request("/admin/websites/verify", post(body), env().env);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(msg);
  });

  it("requires the admin token", async () => {
    const res = await app.request("/admin/websites/verify", { method: "POST" }, env().env);
    expect(res.status).toBe(401);
  });
});

describe("POST /admin/websites/requeue", () => {
  const post = (body: unknown) => ({ method: "POST", headers: AUTH, body: JSON.stringify(body) });

  it("reports unknown candidates as skipped", async () => {
    const res = await app.request(
      "/admin/websites/requeue",
      post({ candidate_ids: [7], reason: "proxy_503" }),
      env().env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      requeued: 0,
      websitesWithdrawn: 0,
      websitesPromoted: 0,
      alternatesRechecked: 0,
      skipped: [{ id: 7, reason: "unknown_candidate" }],
    });
  });

  it.each([
    [{ reason: "proxy_503" }, /candidate_ids/],
    [{ candidate_ids: [], reason: "proxy_503" }, /candidate_ids/],
    [
      { candidate_ids: Array.from({ length: MAX_REQUEUE + 1 }, (_, i) => i), reason: "x" },
      /candidate_ids/,
    ],
    [{ candidate_ids: [7] }, /reason/],
    [{ candidate_ids: [7], reason: "Has Spaces" }, /reason/],
  ])("rejects %j", async (body, msg) => {
    const res = await app.request("/admin/websites/requeue", post(body), env().env);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(msg);
  });

  it("requires the admin token", async () => {
    const res = await app.request("/admin/websites/requeue", { method: "POST" }, env().env);
    expect(res.status).toBe(401);
  });
});

describe("POST /admin/websites/reject", () => {
  const post = (body: unknown) => ({ method: "POST", headers: AUTH, body: JSON.stringify(body) });

  it("reports unknown candidates as skipped", async () => {
    const res = await app.request(
      "/admin/websites/reject",
      post({ candidate_ids: [7], reason: "contact_card" }),
      env().env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      rejected: 0,
      websitesWithdrawn: 0,
      websitesPromoted: 0,
      alternatesRechecked: 0,
      skipped: [{ id: 7, reason: "unknown_candidate" }],
    });
  });

  it("accepts a host-only scope", async () => {
    const res = await app.request(
      "/admin/websites/reject",
      post({ candidate_ids: [7], reason: "hijacked_www_host", scope: "host" }),
      env().env,
    );
    expect(res.status).toBe(200);
  });

  it.each([
    [{ reason: "contact_card" }, /candidate_ids/],
    [{ candidate_ids: [], reason: "contact_card" }, /candidate_ids/],
    [
      { candidate_ids: Array.from({ length: MAX_REQUEUE + 1 }, (_, i) => i), reason: "x" },
      /candidate_ids/,
    ],
    [{ candidate_ids: [7] }, /reason/],
    [{ candidate_ids: [7], reason: "Has Spaces" }, /reason/],
    [{ candidate_ids: [7], reason: "x", scope: "page" }, /scope/],
  ])("rejects %j", async (body, msg) => {
    const res = await app.request("/admin/websites/reject", post(body), env().env);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(msg);
  });

  it("requires the admin token", async () => {
    const res = await app.request("/admin/websites/reject", { method: "POST" }, env().env);
    expect(res.status).toBe(401);
  });
});

describe("POST /admin/websites/lift-audit", () => {
  const post = (body: unknown) => ({ method: "POST", headers: AUTH, body: JSON.stringify(body) });

  it("reports unknown candidates as skipped", async () => {
    const res = await app.request(
      "/admin/websites/lift-audit",
      post({ candidate_ids: [7], reason: "wrong_audit_origin" }),
      env().env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      lifted: 0,
      copiesLifted: 0,
      liftedIds: [],
      skipped: [{ id: 7, reason: "unknown_candidate" }],
    });
  });

  it.each([
    [{ reason: "wrong_audit_origin" }, /candidate_ids/],
    [{ candidate_ids: [], reason: "wrong_audit_origin" }, /candidate_ids/],
    [{ candidate_ids: [1.5], reason: "wrong_audit_origin" }, /candidate_ids/],
    [
      { candidate_ids: Array.from({ length: MAX_REQUEUE + 1 }, (_, i) => i), reason: "x" },
      /candidate_ids/,
    ],
    [{ candidate_ids: [7] }, /reason/],
    [{ candidate_ids: [7], reason: "Has Spaces" }, /reason/],
  ])("rejects %j", async (body, msg) => {
    const res = await app.request("/admin/websites/lift-audit", post(body), env().env);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(msg);
  });

  it("requires the admin token", async () => {
    const res = await app.request("/admin/websites/lift-audit", { method: "POST" }, env().env);
    expect(res.status).toBe(401);
  });
});

describe("external check routes", () => {
  const post = (body: unknown) => ({ method: "POST", headers: AUTH, body: JSON.stringify(body) });

  it("serves the external queue with a cursor", async () => {
    const res = await app.request(
      "/admin/websites/external-queue?after=5&limit=3",
      { headers: AUTH },
      env().env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next_after: null });
  });

  it("echoes the weekly scope and refuses one it does not know", async () => {
    const get = (scope: string) =>
      app.request(`/admin/websites/external-queue?scope=${scope}`, { headers: AUTH }, env().env);
    const res = await get("weekly");
    expect(await res.json()).toEqual({ items: [], next_after: null, scope: "weekly" });
    expect((await get("daily")).status).toBe(400);
  });

  it.each([
    [{ pages: [] }, /via/],
    [{ via: "Not A Slug!", pages: [] }, /via/],
    [
      {
        via: "container",
        pages: [{ candidate_id: 1, status: 200, final_url: "ftp://x", body: "" }],
      },
      /final_url/,
    ],
    [
      { via: "container", pages: [{ candidate_id: 1, final_url: "https://x", body: "" }] },
      /status/,
    ],
    [
      { via: "container", pages: Array.from({ length: MAX_EXTERNAL_PAGES + 1 }, () => ({})) },
      /at most/,
    ],
    [{ via: "container", pages: [], no_answer: ["7"] }, /no_answer/],
    [{ via: "container", pages: [], blocked_by_robots: [7] }, /blocked_by_robots/],
    [
      { via: "container", pages: [], blocked_by_robots: [{ candidate_id: 7, reason: "rude" }] },
      /blocked_by_robots/,
    ],
    [
      {
        via: "container",
        pages: [],
        blocked_by_robots: [{ candidate_id: "7", reason: "disallowed" }],
      },
      /blocked_by_robots/,
    ],
    [
      {
        via: "container",
        pages: [],
        blocked_by_robots: [{ candidate_id: 7, reason: "disallowed", blocked_url: "ftp://x/" }],
      },
      /blocked_by_robots/,
    ],
    [
      {
        via: "container",
        pages: [],
        blocked_by_robots: Array.from({ length: 201 }, (_, i) => ({
          candidate_id: i,
          reason: "disallowed",
        })),
      },
      /blocked_by_robots/,
    ],
  ])("rejects %j", async (body, msg) => {
    const res = await app.request("/admin/websites/external", post(body), env().env);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(msg);
  });

  it("accepts a well-formed report", async () => {
    const res = await app.request(
      "/admin/websites/external",
      post({
        via: "container",
        pages: [
          { candidate_id: 1, status: 200, final_url: "https://x.gov/", body: "<title>x</title>" },
        ],
      }),
      env().env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ checked: 0 });
  });

  it("accepts robots-blocked candidates and looks them up", async () => {
    const { env: e, sql } = env();
    const res = await app.request(
      "/admin/websites/external",
      post({
        via: "container",
        pages: [],
        blocked_by_robots: [
          { candidate_id: 7, reason: "disallowed", blocked_url: "https://x.gov/private/" },
          { candidate_id: 8, reason: "robots_unreachable" },
          { candidate_id: 9, reason: "crawl_delay", blocked_url: null },
        ],
      }),
      e,
    );
    expect(res.status).toBe(200);
    // No such candidates in the stand-in: nothing logged, but they were asked for.
    expect(await res.json()).toMatchObject({ checked: 0, blockedByRobots: 0 });
    const read = sql.find((s) => s.text.includes("FROM website_candidates WHERE id IN"));
    expect(read?.binds).toEqual([7, 8, 9]);
  });
});

describe("GET /admin/status", () => {
  it("answers with coverage, queue, activity and sources", async () => {
    const res = await app.request("/admin/status", { headers: AUTH }, env().env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      coverage: [],
      queue: { pending: 0, checking: 0 },
      activity: [],
      sources: [],
    });
  });

  it("requires the admin token", async () => {
    expect((await app.request("/admin/status", {}, env().env)).status).toBe(401);
  });
});

describe("daily essentials stale sweep (cron)", () => {
  const sweeps = (sql: { text: string }[]) =>
    sql.filter((s) => s.text.includes("e.status <> 'stale'")).length;
  const tick = `2026-10-08T${String(STALE_SWEEP_UTC.hour).padStart(2, "0")}:${String(
    STALE_SWEEP_UTC.minute,
  ).padStart(2, "0")}:00Z`;

  it("runs once a day, at its minute only", async () => {
    expect(isStaleSweepTick(Date.parse(tick))).toBe(true);
    expect(isStaleSweepTick(Date.parse(tick) + 60_000)).toBe(false);
    expect(isStaleSweepTick(Date.parse(tick) + 3_600_000)).toBe(false);
    const on = env("12");
    await scheduled(at(tick), on.env, ctx);
    expect(sweeps(on.sql)).toBe(1); // empty table: one page, nothing more
    const off = env("12");
    await scheduled(controller, off.env, ctx);
    expect(sweeps(off.sql)).toBe(0);
  });

  it("takes that minute's tick: no verify batch alongside it, pages of STALE_SWEEP_PAGE", async () => {
    const { env: e, sql } = env("12");
    await scheduled(at(tick), e, ctx);
    expect(claimLimit(sql)).toBeUndefined();
    expect(sql.find((s) => s.text.includes("e.status <> 'stale'"))?.binds).toEqual([
      STALE_SWEEP_PAGE,
    ]);
    expect(STALE_SWEEP_PAGE * 4 * STALE_SWEEP_MAX_PAGES).toBeLessThanOrEqual(1000);
  });

  it("still runs while website verification is paused", async () => {
    const { env: e, sql } = env("0");
    await scheduled(at(tick), e, ctx);
    expect(sweeps(sql)).toBe(1);
    expect(claimLimit(sql)).toBeUndefined();
  });
});
