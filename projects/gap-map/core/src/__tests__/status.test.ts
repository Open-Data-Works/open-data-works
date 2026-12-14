import { describe, it, expect } from "vitest";
import { directoryStatus } from "../status.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

describe("directoryStatus", () => {
  it("reads coverage, queue, activity and sources in one batch", async () => {
    const seen: { sql: string; binds: unknown[] }[] = [];
    const stmt = (sql: string) => {
      const s = { sql, binds: [] as unknown[] };
      seen.push(s);
      return { ...s, bind: (...b: unknown[]) => ((s.binds = b), s) };
    };
    const db = {
      prepare: stmt,
      batch: () =>
        Promise.resolve([
          { results: [{ gov_type: "all", governments: 2, found: 1, pct: 50, pop_pct: 66.7 }] },
          { results: [{ pending: 3, checking: 0, last_check_at: "2026-10-09T15:00:00Z" }] },
          { results: [{ window: "last_hour", status: "accepted", method: "worker", checks: 40 }] },
          { results: [{ source: "census_gus", snapshots: 1, latest_at: "x", latest_rows: 38736 }] },
        ]),
    } as unknown as D1Database;
    const s = await directoryStatus(db, new Date("2026-10-09T16:00:00Z"));
    expect(s.coverage[0]).toMatchObject({ gov_type: "all", pct: 50 });
    expect(s.queue).toMatchObject({ pending: 3 });
    expect(s.activity[0]).toMatchObject({ method: "worker", checks: 40 });
    expect(s.sources[0]).toMatchObject({ latest_rows: 38736 });
    // Recent-activity reads go through the time index, not all history (see the module note).
    const windows = seen.filter(
      (x) => x.sql.includes("FROM flow_runs") && /ran_at > \?/.test(x.sql),
    );
    expect(windows).toHaveLength(2);
    for (const q of windows) expect(q.sql).toContain("+flow");
    // The not-found count reads one flow's year through the subject index's flow prefix.
    expect(seen[0]!.sql).toMatch(/WHERE flow = 'website_research' AND status = 'not_found'/);
    expect(seen[2]!.binds.slice(0, 2)).toEqual([
      "2026-10-09T15:00:00.000Z",
      "2026-10-08T16:00:00.000Z",
    ]);
  });

  it("counts confirmed-none governments as resolved, not as found (real SQL)", async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [
      { id: "1", name: "A", status: "found", population: 600 },
      { id: "2", name: "B", status: "confirmed_none", population: 300 },
      { id: "3", name: "C", status: "none_found", population: 50 },
      { id: "4", name: "D", status: "unresolved", population: 50 },
    ]);
    const s = await directoryStatus(db);
    const all = s.coverage.find((c) => c.gov_type === "all")!;
    expect(all).toMatchObject({
      governments: 4,
      found: 1,
      pct: 25,
      pop_pct: 60,
      none_found: 1,
      confirmed_none: 1,
      resolved: 2,
      resolved_pct: 50,
      resolved_pop_pct: 90,
    });
  });
});
