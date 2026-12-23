import { describe, expect, it } from "vitest";
import { FACT_KINDS, KIND_PROFILES } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };

/**
 * A D1 stand-in that records SQL and answers every query with no rows. The run marker's statements
 * are kept apart: `mine` says whether this run gets it.
 */
function env(mine = 1) {
  const sql: string[] = [];
  const marker: string[] = [];
  const stmt = (text: string) => {
    if (text.includes("'run_marker'")) {
      marker.push(text);
      const row = { mine, method: "fact-candidates", ran_at: "10:01", since: "10:00" };
      const m = {
        run: () => Promise.resolve({}),
        first: () => Promise.resolve(text.startsWith("SELECT") ? row : null),
      };
      return { ...m, bind: () => m };
    }
    sql.push(text);
    const r = {
      all: () => Promise.resolve({ results: [] }),
      first: () => Promise.resolve(null),
      run: () => Promise.resolve({ meta: { changes: 0 } }),
    };
    return { ...r, bind: () => r };
  };
  const db = {
    prepare: stmt,
    batch: () => Promise.resolve([]),
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql, marker };
}

describe("GET /admin/fact-candidates", () => {
  it("needs the admin key", async () => {
    const { env: e } = env();
    const res = await app.request("/admin/fact-candidates", {}, e);
    expect(res.status).toBe(401);
  });

  it("runs only read queries and returns facts and rejections", async () => {
    const { env: e, sql } = env();
    const res = await app.request("/admin/fact-candidates?as_of=2026-12-05", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ as_of: "2026-12-05", facts: [] });
    expect(sql.length).toBeGreaterThan(0);
    for (const s of sql) {
      expect(s.trim()).toMatch(/^(SELECT|WITH)\b/i);
      expect(s).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b/i);
    }
  });

  it("refuses a second run while one is on, and asks nothing", async () => {
    const { env: e, sql, marker } = env(0);
    const res = await app.request("/admin/fact-candidates", { headers: AUTH }, e);
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("another fact run is on since 10:00, last seen 10:01");
    expect(sql).toEqual([]);
    expect(marker.some((s) => s.includes("SET status = 'ended'"))).toBe(false);
  });

  it("takes the facts' own marker before the first query, and gives it back", async () => {
    const { env: e, marker } = env();
    await app.request("/admin/fact-candidates?as_of=2026-12-05", { headers: AUTH }, e);
    for (const s of marker) {
      expect(s).toContain("subject_id = 'facts'");
      expect(s).not.toContain("platforms");
    }
    expect(marker.at(-1)).toContain("SET status = 'ended'");
  });

  it("answers 200 with the failed kind in errors when one kind's query fails", async () => {
    const { env: e } = env();
    const db = e.GAPMAP_DB;
    e.GAPMAP_DB = {
      ...db,
      prepare: (sql: string) => {
        if (!sql.includes("agenda_items")) return db.prepare(sql);
        const fail = () => Promise.reject(new Error("D1_ERROR: malformed"));
        const stmt = { all: fail, first: fail, run: fail, bind: () => stmt };
        return stmt;
      },
    } as unknown as D1Database;
    const res = await app.request("/admin/fact-candidates", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    // Every kind that reads agenda_items reports the failure; the other kinds still answer.
    const body: { errors: unknown[] } = await res.json();
    expect(body.errors).toEqual(
      FACT_KINDS.filter((k) => KIND_PROFILES[k].table === "agenda_items").map((kind) => ({
        kind,
        error: "D1_ERROR: malformed",
      })),
    );
  });

  it("limits the run to the kinds asked for", async () => {
    const { env: e, sql } = env();
    const res = await app.request(
      "/admin/fact-candidates?kinds=opioid_paid_national",
      { headers: AUTH },
      e,
    );
    expect(res.status).toBe(200);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain("src_opioid_state_payments");
  });

  it("refuses unknown kinds and names the valid ones", async () => {
    const { env: e, sql } = env();
    const res = await app.request("/admin/fact-candidates?kinds=bogus", { headers: AUTH }, e);
    expect(res.status).toBe(400);
    const text = await res.text();
    for (const k of FACT_KINDS) expect(text).toContain(k);
    expect(sql).toEqual([]);
  });

  it("refuses a malformed as_of", async () => {
    const { env: e } = env();
    const res = await app.request("/admin/fact-candidates?as_of=yesterday", { headers: AUTH }, e);
    expect(res.status).toBe(400);
  });
});
