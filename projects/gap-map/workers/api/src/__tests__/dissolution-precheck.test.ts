import { describe, expect, it } from "vitest";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

function env(rows: unknown[] = []) {
  const sql: string[] = [];
  const stmt = (text: string) => {
    sql.push(text);
    const r = { all: () => Promise.resolve({ results: rows }), first: () => Promise.resolve(null) };
    return { ...r, bind: () => r };
  };
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: { prepare: stmt } as unknown as D1Database,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql };
}

const change = {
  basId: "13900027412",
  name: "Fletcher village",
  fipsCode: "27412",
  countyFips: "109",
  countyName: "Miami",
  action: "X",
  authorizationType: "A",
  effectiveNumber: "23-07-803",
  effectiveDate: "2023-06-13",
  keyingYear: 2024,
  stateUsps: "OH",
  stateFips: "39",
  certFlag: "",
};

interface Hits {
  hits: { government: { id: string }; nameMatches: boolean }[];
}

const hitsOf = (r: Response): Promise<Hits> => r.json().then((j: unknown) => j as Hits);

const post = (path: string, body: unknown, e: Env, headers: Record<string, string> = AUTH) =>
  app.request(path, { method: "POST", headers, body: JSON.stringify(body) }, e);

describe("/admin/dissolution-precheck", () => {
  it("requires the admin key", async () => {
    const r = await post("/admin/dissolution-precheck/match", { changes: [change] }, env().env, {
      "Content-Type": "application/json",
    });
    expect(r.status).toBe(401);
  });

  it("refuses a year it has no file for, before any download", async () => {
    const r = await post("/admin/dissolution-precheck/snapshot", { year: 1999 }, env().env);
    expect(r.status).toBe(400);
    expect((await post("/admin/dissolution-precheck/snapshot", {}, env().env)).status).toBe(400);
  });

  it("matches deleted entities read-only and answers hits and unmatched", async () => {
    const gov = {
      id: "g1",
      name: "VILLAGE OF FLETCHER",
      gov_type: "municipal",
      state: "OH",
      county_name: "MIAMI",
      population: 500,
    };
    const { env: e, sql } = env([gov]);
    const r = await post("/admin/dissolution-precheck/match", { changes: [change] }, e);
    expect(r.status).toBe(200);
    const body = await hitsOf(r);
    expect(body.hits[0]?.government.id).toBe("g1");
    expect(body.hits[0]?.nameMatches).toBe(true);
    expect(sql.every((s) => /^\s*SELECT/i.test(s))).toBe(true);
  });

  it("ignores changes that are not deleted places, and rejects malformed ones", async () => {
    const { env: e, sql } = env([]);
    const annex = { ...change, action: "A" };
    const r = await post("/admin/dissolution-precheck/match", { changes: [annex] }, e);
    expect((await hitsOf(r)).hits).toEqual([]);
    expect(sql).toEqual([]);
    for (const bad of [{ ...change, basId: "x" }, { ...change, fipsCode: "1" }, "nope"]) {
      const b = await post("/admin/dissolution-precheck/match", { changes: [bad] }, e);
      expect(b.status).toBe(400);
    }
    expect((await post("/admin/dissolution-precheck/match", { changes: [] }, e)).status).toBe(400);
  });
});
