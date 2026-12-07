import { describe, expect, it } from "vitest";
import { MAX_OPIOID_UPSERT_ROWS, OPIOID_AMOUNT_KINDS } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/**
 * A D1 stand-in that records the SQL it was asked to run. `source` is what the snapshot lookup
 * returns; `govs` what the governments query returns.
 */
function env(source: string | null = null, govs: unknown[] = []) {
  const sql: string[] = [];
  const batches: number[] = [];
  const stmt = (text: string) => {
    sql.push(text);
    const rows = /FROM source_snapshots WHERE id/.test(text)
      ? source
        ? [{ source }]
        : []
      : /FROM governments/.test(text)
        ? govs
        : [];
    const r = {
      all: () => Promise.resolve({ results: rows }),
      first: () => Promise.resolve(rows[0] ?? null),
      run: () => Promise.resolve({ meta: { changes: 0 } }),
    };
    return { ...r, bind: () => r };
  };
  const db = {
    prepare: stmt,
    batch: (stmts: unknown[]) => {
      batches.push(stmts.length);
      return Promise.resolve(stmts.map(() => ({ results: [] })));
    },
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql, batches };
}

const row = {
  row_no: 0,
  state: "MN",
  settlement: "distributors",
  round_label: "Payment 1 (April 2022)",
  round_date: "2022-04",
  recipient_name: "AITKIN COUNTY",
  recipient_kind: "county",
  recipient_county: null,
  amount_cents: 4131411,
  amount_kind: "computed_from_notice",
  allocation_share: 0.0057,
};
const stateRow = {
  settlement: "teva",
  as_of: "2026-09-01",
  state_name: "Ohio",
  beneficiaries_eligible: 424,
  beneficiaries_paid: 423,
  total_allocated_cents: 100,
  total_paid_cents: 99,
};
const post = (path: string, body: unknown, e: Env) =>
  app.request(path, { method: "POST", headers: AUTH, body: JSON.stringify(body) }, e);

describe("GET /admin/opioid-payments/status", () => {
  it("requires the admin key", async () => {
    expect((await app.request("/admin/opioid-payments/status", {}, env().env)).status).toBe(401);
  });

  it("is read-only and lists the amount kinds", async () => {
    const e = env();
    const res = await app.request("/admin/opioid-payments/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      amount_kinds: [...OPIOID_AMOUNT_KINDS],
      snapshots: [],
      state_snapshots: [],
      not_linked: [],
    });
    expect(e.sql.every((s) => /^\s*SELECT\b/i.test(s))).toBe(true);
  });
});

describe("POST /admin/opioid-payments/upsert", () => {
  it("writes rows of a recipients snapshot and matches them", async () => {
    const e = env("opioid_mn_ag_payments", [
      { id: "1", name: "COUNTY OF AITKIN", gov_type: "county", state: "MN", county_name: "AITKIN" },
    ]);
    const res = await post("/admin/opioid-payments/upsert", { snapshot_id: 1, rows: [row] }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      upserted: 1,
      matched: 1,
      ambiguous: 0,
      unmatched: 0,
    });
    expect(e.batches).toEqual([1]);
  });

  it("rejects bad bodies, bad rows and the wrong snapshot before writing", async () => {
    const e = env("opioid_dashboard_teva_allergan");
    expect((await post("/admin/opioid-payments/upsert", { rows: [row] }, e.env)).status).toBe(400);
    const tooMany = Array.from({ length: MAX_OPIOID_UPSERT_ROWS + 1 }, (_, i) => ({
      ...row,
      row_no: i,
    }));
    expect(
      (await post("/admin/opioid-payments/upsert", { snapshot_id: 1, rows: tooMany }, e.env))
        .status,
    ).toBe(400);
    const bad = await post(
      "/admin/opioid-payments/upsert",
      { snapshot_id: 1, rows: [{ ...row, amount_kind: "x" }] },
      e.env,
    );
    expect(bad.status).toBe(400);
    const wrong = await post(
      "/admin/opioid-payments/upsert",
      { snapshot_id: 1, rows: [row] },
      e.env,
    );
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toMatch(/not one of/);
    expect(e.batches).toEqual([]);
  });
});

describe("POST /admin/opioid-payments/state-upsert", () => {
  it("writes state rows of a dashboard snapshot only", async () => {
    const ok = env("opioid_dashboard_teva_allergan");
    const res = await post(
      "/admin/opioid-payments/state-upsert",
      { snapshot_id: 2, rows: [stateRow] },
      ok.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, upserted: 1 });
    const wrong = env("opioid_mn_ag_payments");
    expect(
      (
        await post(
          "/admin/opioid-payments/state-upsert",
          { snapshot_id: 1, rows: [stateRow] },
          wrong.env,
        )
      ).status,
    ).toBe(400);
    expect(wrong.batches).toEqual([]);
  });
});
