import { describe, expect, it } from "vitest";
import { CENSUS_FINANCE_CAUTION, MAX_FINANCE_UPSERT_ROWS } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in that records the SQL it was asked to run and returns no rows. */
function env() {
  const sql: string[] = [];
  const result = {
    all: () => Promise.resolve({ results: [] }),
    first: () => Promise.resolve(null),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  };
  const stmt = (text: string) => {
    sql.push(text);
    return { ...result, bind: () => result };
  };
  const db = { prepare: stmt, batch: () => Promise.resolve([]) } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql };
}

const row = {
  finance_id: "012073225038",
  fips_state: "01",
  unit_type: "municipal",
  pid6: "225038",
  name: "BIRMINGHAM CITY",
  fiscal_year_end: "0630",
  data_year: 2022,
  item_count: 0,
  imputed_item_count: 0,
  reported_item_count: 0,
  imputed: false,
};
const nullTotals = Object.fromEntries(
  [
    "total_revenue",
    "general_revenue",
    "taxes",
    "property_tax",
    "general_sales_tax",
    "charges",
    "intergovernmental_revenue",
    "utility_revenue",
    "total_expenditure",
    "current_operations",
    "capital_outlay",
    "interest_on_debt",
    "intergovernmental_expenditure",
    "debt_outstanding",
    "long_term_debt_outstanding",
    "long_term_debt_issued",
    "long_term_debt_retired",
  ].map((k) => [k, null]),
);

describe("GET /admin/census-finance/status", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/census-finance/status", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("is read-only and carries the Census caution even before a load", async () => {
    const e = env();
    const res = await app.request("/admin/census-finance/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      snapshots: [],
      caution: [...CENSUS_FINANCE_CAUTION],
    });
    expect(e.sql.every((s) => /^\s*SELECT/i.test(s))).toBe(true);
  });

  it("stays read-only once a snapshot is loaded (coverage and latest-year queries run)", async () => {
    const e = env();
    const sql: string[] = [];
    const snap = {
      source: "census_finance_2024",
      id: 4,
      sha256: "v",
      fetched_at: "2026-12-03",
      r2_key: "k",
      row_count: 1,
    };
    const result = (rows: unknown[]) => ({
      all: () => Promise.resolve({ results: rows }),
      first: () => Promise.resolve(rows[0] ?? null),
    });
    const db = {
      prepare: (text: string) => {
        sql.push(text);
        const r = result(/FROM source_snapshots/.test(text) ? [snap] : []);
        return { ...r, bind: () => r };
      },
      batch: (stmts: unknown[]) => Promise.resolve(stmts.map(() => ({ results: [] }))),
    } as unknown as D1Database;
    const res = await app.request(
      "/admin/census-finance/status",
      { headers: AUTH },
      { ...e.env, GAPMAP_DB: db },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      snapshots: [{ source: "census_finance_2024", year: 2024, id: 4, rows: 0 }],
    });
    expect(sql.length).toBe(4);
    expect(sql.every((s) => /^\s*(SELECT|WITH)\b/i.test(s))).toBe(true);
    expect(sql.some((s) => /\b(INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE)\b/i.test(s))).toBe(false);
  });
});

describe("POST /admin/census-finance/upsert", () => {
  const post = (body: unknown, e = env()) =>
    app.request(
      "/admin/census-finance/upsert",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e.env,
    );

  it("requires the admin key", async () => {
    const res = await app.request(
      "/admin/census-finance/upsert",
      { method: "POST", body: "{}" },
      env().env,
    );
    expect(res.status).toBe(401);
  });

  it("checks the body shape and the batch size", async () => {
    expect((await post({ rows: [] })).status).toBe(400);
    expect((await post({ snapshot_id: 1.5, rows: [] })).status).toBe(400);
    const tooMany = await post({
      snapshot_id: 1,
      rows: Array.from({ length: MAX_FINANCE_UPSERT_ROWS + 1 }, () => row),
    });
    expect(tooMany.status).toBe(400);
  });

  it("validates every row before writing anything", async () => {
    const e = env();
    const res = await post(
      { snapshot_id: 1, rows: [{ ...row, ...nullTotals, unit_type: "county" }] },
      e,
    );
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/match the finance id/);
    expect(e.sql).toEqual([]);
  });

  it("refuses an unknown snapshot", async () => {
    const res = await post({ snapshot_id: 7, rows: [{ ...row, ...nullTotals }] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/unknown snapshot 7/);
  });
});
