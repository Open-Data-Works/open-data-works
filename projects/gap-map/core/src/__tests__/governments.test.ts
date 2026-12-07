import { describe, it, expect } from "vitest";
import {
  GOV_TYPES,
  CENSUS_UNIT_TYPES,
  validateGovernment,
  STATE_BY_FIPS,
  upsertGovernments,
  SnapshotMismatchError,
  type GovernmentInput,
} from "../governments.js";

const base = {
  id: "100001",
  census_gid: "01100100100000",
  name: "COUNTY OF AUTAUGA",
  gov_type: "county",
  state: "AL",
  fips_state: "01",
  fips_county: "001",
  fips_place: "99001",
  county_name: "AUTAUGA",
  population: 59095,
  census_website: "http://www.autaugaco.org",
  is_active: true,
};

function fakeDb(source: string | null) {
  const stmts: { sql: string; binds: unknown[] }[] = [];
  let batches = 0;
  const db = {
    prepare: (sql: string) => ({
      bind: (...binds: unknown[]) => {
        stmts.push({ sql, binds });
        return { first: () => Promise.resolve(source ? { source } : null) };
      },
    }),
    batch: () => {
      batches++;
      return Promise.resolve([]);
    },
  } as unknown as D1Database;
  return { db, stmts, batches: () => batches };
}

describe("Census unit types (completeness)", () => {
  it("map exactly onto GOV_TYPES", () => {
    expect([...new Set(Object.values(CENSUS_UNIT_TYPES))].sort()).toEqual([...GOV_TYPES].sort());
  });
});

describe("validateGovernment", () => {
  it("accepts a well-formed row and trims empty strings to null", () => {
    const v = validateGovernment({ ...base, census_website: "  ", county_name: "" });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.value).toMatchObject({ census_website: null, county_name: null });
  });

  it.each([
    [{ id: "12345" }, /6-digit/],
    [{ name: "" }, /name/],
    [{ gov_type: "city" }, /gov_type/],
    [{ state: "Alabama", fips_state: null }, /state/],
    [{ population: -1 }, /population/],
    [{ is_active: "Y" }, /is_active/],
  ])("rejects %j", (patch, message) => {
    const v = validateGovernment({ ...base, ...patch });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error).toMatch(message);
  });
});

describe("state from FIPS", () => {
  it("takes the state from FIPS_STATE, not the mailing address's STATE", () => {
    // Town of Wolcott, CT: Census lists its mailing address in Alabama.
    const v = validateGovernment({ ...base, state: "AL", fips_state: "09" });
    expect(v.ok && v.value.state).toBe("CT");
  });
  it("falls back to STATE when there is no FIPS code", () => {
    const v = validateGovernment({ ...base, state: "AL", fips_state: null });
    expect(v.ok && v.value.state).toBe("AL");
  });
  it("covers the 50 states and DC with distinct codes", () => {
    const codes = Object.values(STATE_BY_FIPS);
    expect(codes).toHaveLength(51);
    expect(new Set(codes).size).toBe(51);
  });
});

describe("upsertGovernments", () => {
  const rows: GovernmentInput[] = Array.from({ length: 15 }, (_, i) => {
    const v = validateGovernment({
      ...base,
      id: String(100001 + i),
      census_website: i % 2 ? null : "x.gov",
    });
    if (!v.ok) throw new Error(v.error);
    return v.value;
  });

  it("chunks under the 100-parameter limit and seeds candidates only for listed websites", async () => {
    const { db, stmts, batches } = fakeDb("census_gus");
    const res = await upsertGovernments(db, 9, rows, "2026-10-07T00:00:00Z");
    expect(res).toEqual({ upserted: 15, candidates: 8 });
    const govStmts = stmts.filter((s) => s.sql.includes("INSERT INTO governments"));
    const candStmts = stmts.filter((s) => s.sql.includes("INSERT INTO website_candidates"));
    expect(govStmts).toHaveLength(3); // 7 + 7 + 1 rows
    for (const s of [...govStmts, ...candStmts]) expect(s.binds.length).toBeLessThanOrEqual(100);
    expect(candStmts[0]!.binds.slice(2, 4)).toEqual(["census", "snapshot:9"]);
    expect(govStmts[0]!.sql).not.toMatch(/website_url\s*=/);
    expect(batches()).toBe(1);
  });

  it("refuses an unknown snapshot or a snapshot from another source", async () => {
    await expect(upsertGovernments(fakeDb(null).db, 1, rows)).rejects.toBeInstanceOf(
      SnapshotMismatchError,
    );
    await expect(upsertGovernments(fakeDb("cisa_dotgov").db, 1, rows)).rejects.toThrow(
      /not census_gus/,
    );
  });
});
