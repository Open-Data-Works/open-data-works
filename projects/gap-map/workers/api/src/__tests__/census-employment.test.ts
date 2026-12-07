import { describe, expect, it } from "vitest";
import { CENSUS_EMPLOYMENT_DISCLAIMER, MAX_EMPLOYMENT_UPSERT_ROWS } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in that records the SQL it was asked to run and returns no rows. */
function env(snapshots: unknown[] = []) {
  const sql: string[] = [];
  const result = (rows: unknown[]) => ({
    all: () => Promise.resolve({ results: rows }),
    first: () => Promise.resolve(rows[0] ?? null),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  });
  const stmt = (text: string) => {
    sql.push(text);
    const r = result(/FROM source_snapshots s/.test(text) ? snapshots : []);
    return { ...r, bind: () => r };
  };
  const db = {
    prepare: stmt,
    batch: (stmts: unknown[]) => Promise.resolve(stmts.map(() => ({ results: [] }))),
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql };
}

const row = {
  unit_id: "01100100100000",
  pid6: "100001",
  unit_type: "county",
  name: "Autauga",
  function_code: "000",
  ft_employees: 400,
  ft_employees_flag: "R",
  ft_payroll: 1_500_000,
  ft_payroll_flag: "R",
  pt_employees: 20,
  pt_employees_flag: null,
  pt_payroll: 30_000,
  pt_payroll_flag: "G",
};

const READ_ONLY = /^\s*SELECT\b/i;
const WRITES = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE)\b/i;

describe("GET /admin/census-employment/status", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/census-employment/status", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("is read-only and carries the Census disclaimer even before a load", async () => {
    const e = env();
    const res = await app.request("/admin/census-employment/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      snapshots: [],
      coverage: [],
      disclaimer: [...CENSUS_EMPLOYMENT_DISCLAIMER],
    });
    expect(e.sql.every((s) => READ_ONLY.test(s))).toBe(true);
  });

  it("stays read-only once a snapshot is loaded (count and coverage queries run)", async () => {
    const e = env([
      {
        source: "census_employment_2022",
        id: 9,
        sha256: "v",
        fetched_at: "2026-12-03",
        r2_key: "k",
        row_count: 1,
      },
    ]);
    const res = await app.request("/admin/census-employment/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      snapshots: [{ source: "census_employment_2022", year: 2022, id: 9, rows: 0 }],
    });
    expect(e.sql.length).toBe(3);
    expect(e.sql.every((s) => READ_ONLY.test(s))).toBe(true);
    expect(e.sql.some((s) => WRITES.test(s))).toBe(false);
  });
});

describe("POST /admin/census-employment/upsert", () => {
  const post = (body: unknown, e = env()) =>
    app.request(
      "/admin/census-employment/upsert",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e.env,
    );

  it("requires the admin key", async () => {
    const res = await app.request(
      "/admin/census-employment/upsert",
      { method: "POST", body: "{}" },
      env().env,
    );
    expect(res.status).toBe(401);
  });

  it("checks the body shape and the batch size", async () => {
    expect((await post({ rows: [] })).status).toBe(400);
    expect((await post({ snapshot_id: 1.5, rows: [] })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    const tooMany = await post({
      snapshot_id: 1,
      rows: Array.from({ length: MAX_EMPLOYMENT_UPSERT_ROWS + 1 }, () => row),
    });
    expect(tooMany.status).toBe(400);
  });

  it("validates every row before writing anything", async () => {
    const e = env();
    const res = await post({ snapshot_id: 1, rows: [row, { ...row, ft_payroll_flag: "W" }] }, e);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/ft_payroll_flag/);
    expect(e.sql).toEqual([]);
  });

  it("refuses an unknown snapshot", async () => {
    const res = await post({ snapshot_id: 7, rows: [row] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/unknown snapshot 7/);
  });
});
