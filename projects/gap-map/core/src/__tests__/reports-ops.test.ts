import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  REPORT_OPEN_STATUSES,
  USER_REPORT_STATUSES,
  recordReport,
  reportsSummary,
  updateReport,
  type NewReport,
} from "../reports.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// The reports ops queries (ops/queries/8x-reports-*.sql) run against the real migrations.
const dir = new URL("../../../ops/queries/", import.meta.url);
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const raw = (name: string) => readText(new URL(name, dir), "utf8");
const sql = (name: string) =>
  raw(name)
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n")
    .trim();
const FILES = ["80-reports-new.sql", "81-reports-open-by-age.sql", "82-reports-response-times.sql"];

const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY);
const r: NewReport = {
  governmentId: "1",
  section: "meetings",
  kind: "missing",
  note: "private words",
  url: "https://x.gov/",
};

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [{ id: "1", name: "City of Rockport", state: "TX", status: "found" }]);
  // 1: new, 40 days old. 2: new, today. 3: triaged after 1 day, 10 days old.
  // 4: fixed (triaged after 3 days, resolved after 5), 20 days old. 5: fixing, 4 days old.
  await recordReport(db, r, ago(40));
  await recordReport(db, r, ago(0.1));
  await recordReport(db, r, ago(10));
  await updateReport(db, 3, { status: "triaged" }, ago(9));
  await recordReport(db, r, ago(20));
  await updateReport(db, 4, { status: "triaged" }, ago(17));
  await updateReport(db, 4, { status: "fixed" }, ago(15));
  await recordReport(db, r, ago(4));
  await updateReport(db, 5, { status: "fixing" }, ago(3.5));
  return { db, sqlite };
}

describe("reports ops queries", () => {
  it("80-reports-new: new reports oldest first, with the private note, bounded", async () => {
    const { sqlite } = await seeded();
    const rows = sqlite.prepare(sql("80-reports-new.sql")).all("50");
    expect(rows.map((x) => x["id"])).toEqual([1, 2]);
    expect(rows[0]).toMatchObject({
      name: "City of Rockport",
      note: "private words",
      age_days: 40,
    });
    expect(sqlite.prepare(sql("80-reports-new.sql")).all("1")).toHaveLength(1);
  });

  it("81-reports-open-by-age: open reports by status and age band", async () => {
    const { sqlite } = await seeded();
    const rows = sqlite.prepare(sql("81-reports-open-by-age.sql")).all();
    expect(rows.map((x) => [x["status"], x["age_band"], x["reports"]])).toEqual([
      ["new", "0-1 days", 1],
      ["new", "31+ days", 1],
      ["triaged", "8-30 days", 1],
      ["fixing", "2-7 days", 1],
    ]);
  });

  it("82-reports-response-times: the same medians as the public page", async () => {
    const { db, sqlite } = await seeded();
    const [row] = sqlite.prepare(sql("82-reports-response-times.sql")).all("90");
    const s = await reportsSummary(db);
    expect(row).toEqual({
      filed: 5,
      waiting: 2,
      median_days_to_first_response: s.median_days_to_first_response,
      median_days_to_resolution: s.median_days_to_resolution,
    });
    expect(s.median_days_to_first_response).toBe(1);
    expect(s.median_days_to_resolution).toBe(5);
    const [narrow] = sqlite.prepare(sql("82-reports-response-times.sql")).all("5");
    expect(narrow).toMatchObject({ filed: 2, waiting: 1 });
  });

  it("names only statuses of the code-owned vocabulary, and lists every open one", () => {
    for (const f of FILES) {
      const literals = [...sql(f).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
      const statuses = literals.filter((l) => !["now"].includes(l));
      for (const s of statuses) expect(USER_REPORT_STATUSES, `${f}: '${s}'`).toContain(s);
    }
    const open = sql("81-reports-open-by-age.sql");
    for (const s of REPORT_OPEN_STATUSES) expect(open).toContain(`'${s}'`);
  });
});
