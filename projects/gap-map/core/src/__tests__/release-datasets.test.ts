// The four dataset files (jobs, permits, water, opioid money) on a real SQLite with the migrations.
import { parquetReadObjects } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { beforeAll, describe, expect, it } from "vitest";
import { BPS_UNINCORPORATED_PLACE, bpsJoinKey } from "../census-bps.js";
import { CENSUS_EMPLOYMENT_DISCLAIMER } from "../census-employment.js";
import { dataDictionary } from "../data-dictionary.js";
import { nightlyFingerprint } from "../nightly-fingerprint.js";
import { V1_DATASETS, V1_JOBS, V1_OPIOID, V1_WATER } from "../release-datasets.js";
import {
  parseMigrations,
  renderDataDictionary,
  v1CountSql,
  v1ExportPage,
  v1PageSql,
  v1ParquetColumns,
  v1ParquetMismatch,
  type V1SqlTableName,
} from "../release-v1.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";
import { seedDatasets } from "./dataset-rows.js";

let db: D1Database;
let run: (sql: string) => void;
beforeAll(async () => {
  const d1 = await migratedD1();
  db = d1.db;
  run = (sql) => d1.sqlite.exec(sql);
  seedGovernments(d1.sqlite, [{ id: "1", name: "City of One", state: "OH" }]);
  run("PRAGMA foreign_keys = OFF");
  seedDatasets(run);
});
const rows = async (t: V1SqlTableName) => (await v1ExportPage(db, t, 0, 1000)).rows;

describe("dataset files", () => {
  it("jobs: the newest finished load, unmatched units kept, the function named", async () => {
    const jobs = await rows("census_employment");
    expect(jobs.map((r) => [r["snapshot_id"], r["unit_id"], r["function_code"]])).toEqual([
      [51, "u1", "000"],
      [51, "u1", "024"],
      [51, "u2", "000"],
    ]);
    expect(jobs[1]).toMatchObject({ function_name: "Fire Protection - Firefighters" });
    expect(jobs[2]).toMatchObject({ government_id: null, ft_payroll_flag: null });
  });

  it("permits: the newest load of each file, so places, counties and months all stay", async () => {
    const got = (await rows("census_building_permits")).map((r) => [
      r["snapshot_id"],
      r["period"],
      r["geo_level"],
      r["rep_units_1"],
    ]);
    expect(got).toEqual([
      [54, "2025", "place", 1],
      [55, "2025", "county", 1],
      [56, "2026-10", "place", null],
    ]);
  });

  it("water: private systems are in, as published", async () => {
    const water = await rows("epa_water_systems");
    expect(water.map((r) => [r["pwsid"], r["owner_type"], r["name"]])).toEqual([
      ["OH0000001", "L", "ONE, CITY OF"],
      ["OH0000002", "P", "ROE MOBILE HOME PARK"],
    ]);
    expect(water[0]).toMatchObject({ lead_90th_mg_l: 0.0042 });
  });

  it("opioid: every kind of amount, each said, none from a state total's source", async () => {
    const got = (await rows("opioid_payments")).map((r) => [r["amount_kind"], r["match_status"]]);
    expect(got).toEqual([
      ["paid", "matched"],
      ["projected", "matched"],
      ["computed_from_notice", "unmatched"],
    ]);
  });

  it("counts what it exports, and pages without sorting a load", async () => {
    for (const { name } of V1_DATASETS) {
      const all = await rows(name);
      const count = await db.prepare(v1CountSql(name)).first();
      expect(count, name).toEqual({ n: all.length, governments: 1 });
      const paged = [];
      for (let after: number | null = 0; after !== null; ) {
        const page = await v1ExportPage(db, name, after, 1);
        paged.push(...page.rows);
        after = page.next_after;
      }
      expect(paged, name).toEqual(all);
      const plan = await db
        .prepare(`EXPLAIN QUERY PLAN ${v1PageSql(name)}`)
        .bind(0, 10)
        .all<{ detail: string }>();
      const steps = plan.results.map((r) => r.detail);
      expect(steps[0], name).toMatch(/SEARCH t USING INTEGER PRIMARY KEY/);
      expect(steps.join("; "), name).not.toMatch(/ORDER BY/);
    }
  });

  it("writes amounts past 32 bits and decimals to Parquet unchanged", async () => {
    for (const [table, column, value] of [
      [V1_JOBS, "ft_payroll", 3_172_376_719n],
      [V1_OPIOID, "amount_cents", 3_427_932_633n],
      [V1_OPIOID, "allocation_share", 0.0123456789],
      [V1_WATER, "lead_90th_mg_l", 0.0042],
    ] as const) {
      const file = parquetWriteBuffer({
        columnData: v1ParquetColumns(table, await rows(table.name)),
      });
      const back = (await parquetReadObjects({ file })) as Record<string, unknown>[];
      const source = await rows(table.name);
      expect(v1ParquetMismatch(table, source, back)).toBeNull();
      const other = source.map((r, i) => (i === 0 ? { ...r, [column]: 1 } : r));
      expect(v1ParquetMismatch(table, other, back)).toBe(`row 1 ${column}`);
      expect(back.map((r) => r[column])).toContain(value);
    }
  });

  it("the change check sees a finished load and a new match", async () => {
    const quick = { sleep: async () => undefined };
    const before = await nightlyFingerprint(db, quick);
    run("UPDATE src_epa_water_systems SET government_id = '1' WHERE pwsid = 'OH0000002'");
    const matched = await nightlyFingerprint(db, quick);
    expect(matched.water).not.toEqual(before.water);
    run("UPDATE source_snapshots SET row_count = 1 WHERE id = 52");
    const loaded = await nightlyFingerprint(db, quick);
    expect(loaded.jobs).not.toEqual(matched.jobs);
    expect(loaded.permits).toEqual(before.permits);
  });
});

it("the dictionary names only the codes source_water can hold", () => {
  const line = dataDictionary()
    .split("\n")
    .find((l) => l.startsWith("| `source_water`"));
  expect(line).toContain("GW ground water, SW surface water");
  expect(line).not.toMatch(/GWP|SWP|GUP/);
});

it("the dictionary says which government an area outside any town is linked to", () => {
  // The rule of bpsJoinKey: readers of the 2026-12-25 check left these rows empty for want of it.
  const row = { fips_county: "085", fips_place: BPS_UNINCORPORATED_PLACE, fips_mcd: null };
  expect(bpsJoinKey("place", row).on).toBe("county");
  expect(bpsJoinKey("place", { ...row, fips_place: null }).on).toBe("county");
  const text = dataDictionary();
  expect(text).toContain("for a county's area outside any city or town, the county");
  expect(text).toContain("An empty `government_id` does not say that no city");
});

it("the dictionary carries Census's warnings with its jobs file", () => {
  const schema = parseMigrations([]);
  expect(() => renderDataDictionary(schema)).toThrow(/not in the schema/);
  expect(V1_JOBS.caution).toBe(CENSUS_EMPLOYMENT_DISCLAIMER);
});
