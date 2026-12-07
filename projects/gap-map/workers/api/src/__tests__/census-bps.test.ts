import { describe, expect, it } from "vitest";
import { MAX_BPS_UPSERT_ROWS, bpsFile } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/**
 * A D1 stand-in that records the SQL it was asked to run. The snapshot lookup answers with
 * `snapshot`; batch() fails with `batchError` when given.
 */
function env(
  opts: { snapshot?: { source: string; source_url: string } | null; batchError?: Error } = {},
) {
  const sql: string[] = [];
  const result = (rows: unknown[]) => ({
    all: () => Promise.resolve({ results: rows }),
    first: () => Promise.resolve(rows[0] ?? null),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  });
  const stmt = (text: string) => {
    sql.push(text);
    const isLookup = /SELECT source, source_url FROM source_snapshots WHERE id/.test(text);
    const r = result(isLookup && opts.snapshot ? [opts.snapshot] : []);
    return { ...r, bind: () => r };
  };
  const db = {
    prepare: stmt,
    batch: (stmts: unknown[]) =>
      opts.batchError
        ? Promise.reject(opts.batchError)
        : Promise.resolve(stmts.map(() => ({ results: [{ government_id: "160626" }] }))),
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql };
}

const SO = { source: "census_bps", source_url: bpsFile("so2025a.txt").url };

const row = {
  fips_state: "01",
  bps_id: "001000",
  fips_county: "067",
  fips_place: "00124",
  fips_mcd: null,
  name: "Abbeville",
  population: 2553,
  months_reported: 12,
  source_code: null,
  footnote_code: null,
  footnote: null,
  ...Object.fromEntries(
    ["1", "2", "3_4", "5p"].flatMap((s) =>
      ["bldgs", "units", "value"].flatMap((m) => [
        [`${m}_${s}`, 1],
        [`rep_${m}_${s}`, 1],
      ]),
    ),
  ),
};

const post = (path: string, body: unknown, e: Env) =>
  app.request(path, { method: "POST", headers: AUTH, body: JSON.stringify(body) }, e);

describe("/admin/census-bps", () => {
  it("requires the admin key", async () => {
    for (const [method, path] of [
      ["GET", "/admin/census-bps/status"],
      ["POST", "/admin/census-bps/snapshot"],
      ["POST", "/admin/census-bps/upsert"],
    ]) {
      const res = await app.request(path!, { method: method! }, env().env);
      expect(res.status, path).toBe(401);
    }
  });

  it("GET /status is read-only and validates period", async () => {
    const e = env();
    const res = await app.request("/admin/census-bps/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ snapshots: [], coverage: [] });
    for (const s of e.sql) expect(s).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i);
    const bad = await app.request(
      "/admin/census-bps/status?period=2025-1",
      { headers: AUTH },
      e.env,
    );
    expect(bad.status).toBe(400);
  });

  it("POST /snapshot refuses a file outside the BPS registry without fetching", async () => {
    const e = env();
    for (const file of [undefined, "https://evil.example/x.txt", "so2610c.txt"]) {
      const res = await post("/admin/census-bps/snapshot", { file }, e.env);
      expect(res.status, String(file)).toBe(400);
    }
    expect(e.sql).toEqual([]);
  });

  it("POST /upsert validates the body and every row before writing", async () => {
    const e = env({ snapshot: SO });
    expect((await post("/admin/census-bps/upsert", { rows: [] }, e.env)).status).toBe(400);
    const tooMany = Array.from({ length: MAX_BPS_UPSERT_ROWS + 1 }, () => row);
    expect(
      (await post("/admin/census-bps/upsert", { snapshot_id: 1, rows: tooMany }, e.env)).status,
    ).toBe(400);
    const bad = await post(
      "/admin/census-bps/upsert",
      { snapshot_id: 1, rows: [row, { ...row, bps_id: "x" }] },
      e.env,
    );
    expect(bad.status).toBe(400);
    expect(e.sql.some((s) => /INSERT/.test(s))).toBe(false);
  });

  it("POST /upsert refuses a snapshot that is not a BPS file", async () => {
    const e = env({ snapshot: { source: "cisa_dotgov", source_url: "x" } });
    const res = await post("/admin/census-bps/upsert", { snapshot_id: 1, rows: [row] }, e.env);
    expect(res.status).toBe(400);
    expect(await res.text()).toMatch(/cisa_dotgov/);
  });

  it("POST /upsert writes and reports joins", async () => {
    const e = env({ snapshot: SO });
    const res = await post("/admin/census-bps/upsert", { snapshot_id: 1, rows: [row] }, e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, upserted: 1, joined: 1 });
    expect(e.sql.some((s) => /INSERT INTO src_census_bps/.test(s))).toBe(true);
  });

  it("POST /upsert answers D1 overload (7429) with 503 so the loader backs off", async () => {
    const e = env({
      snapshot: SO,
      batchError: new Error("D1_ERROR: D1 DB is overloaded. Too many requests queued."),
    });
    const res = await post("/admin/census-bps/upsert", { snapshot_id: 1, rows: [row] }, e.env);
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("10");
  });
});
