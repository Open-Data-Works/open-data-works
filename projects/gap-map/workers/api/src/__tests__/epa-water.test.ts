import { describe, expect, it } from "vitest";
import { MAX_WATER_UPSERT_ROWS } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in that records the SQL it was asked to run and returns no rows. */
function env() {
  const sql: string[] = [];
  const binds: unknown[][] = [];
  const result = {
    all: () => Promise.resolve({ results: [] }),
    first: () => Promise.resolve(null),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  };
  const stmt = (text: string) => {
    sql.push(text);
    return {
      ...result,
      bind: (...b: unknown[]) => {
        binds.push(b);
        return result;
      },
    };
  };
  const db = { prepare: stmt, batch: () => Promise.resolve([]) } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql, binds };
}

const AS_OF = "2026-09-30";
const row = {
  pwsid: "OR4100041",
  name: "AMITY, CITY OF",
  state: "OR",
  owner_type: "L",
  population_served: 1810,
  service_connections: 700,
  source_water: "SW",
  is_wholesaler: false,
  counties_served: "071",
  cities_served: "AMITY",
  violations_5y: 0,
  health_violations_5y: 0,
  open_health_violations: 0,
  lead_copper_violations_5y: 0,
  last_health_violation: null,
  lead_90th_mg_l: null,
  lead_90th_date: null,
  lead_exceedances_5y: 0,
  government_id: "100001",
  match_method: "name_type_county_population",
  match_reason: "matched",
};

describe("GET /admin/epa-water/status and /governments", () => {
  it("require the admin key", async () => {
    for (const path of ["/admin/epa-water/status", "/admin/epa-water/governments?state=OR"]) {
      expect((await app.request(path, {}, env().env)).status).toBe(401);
    }
  });

  it("status is read-only and answers before any load", async () => {
    const e = env();
    const res = await app.request("/admin/epa-water/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ source: "epa_sdwa", snapshot: null, rows: 0 });
    expect(e.sql.every((s) => /^\s*SELECT/i.test(s))).toBe(true);
  });

  it("governments takes one two-letter state and reads only", async () => {
    const e = env();
    const ok = await app.request("/admin/epa-water/governments?state=or", { headers: AUTH }, e.env);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ governments: [] });
    expect(e.binds).toEqual([["OR"]]);
    expect(e.sql.every((s) => /^\s*SELECT/i.test(s))).toBe(true);
    const bad = await app.request("/admin/epa-water/governments", { headers: AUTH }, env().env);
    expect(bad.status).toBe(400);
  });
});

describe("POST /admin/epa-water/upsert", () => {
  const post = (body: unknown, e = env()) =>
    app.request(
      "/admin/epa-water/upsert",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e.env,
    );

  it("requires the admin key", async () => {
    const res = await app.request(
      "/admin/epa-water/upsert",
      { method: "POST", body: "{}" },
      env().env,
    );
    expect(res.status).toBe(401);
  });

  it("checks the body shape and the batch size", async () => {
    expect((await post({ as_of: AS_OF, rows: [] })).status).toBe(400);
    expect((await post({ snapshot_id: 1, rows: [] })).status).toBe(400); // no quarter
    expect((await post({ snapshot_id: 1.5, as_of: AS_OF, rows: [] })).status).toBe(400);
    const tooMany = await post({
      snapshot_id: 1,
      as_of: AS_OF,
      rows: Array.from({ length: MAX_WATER_UPSERT_ROWS + 1 }, () => row),
    });
    expect(tooMany.status).toBe(400);
  });

  it("validates every row before writing anything", async () => {
    const e = env();
    const res = await post(
      { snapshot_id: 1, as_of: AS_OF, rows: [row, { ...row, match_reason: "guess" }] },
      e,
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/match_reason/);
    expect(e.sql).toEqual([]);
  });

  it("refuses an unknown snapshot", async () => {
    const res = await post({ snapshot_id: 7, as_of: AS_OF, rows: [row] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/unknown snapshot 7/);
  });
});
