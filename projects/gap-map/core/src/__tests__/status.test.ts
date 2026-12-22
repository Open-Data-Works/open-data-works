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

  it("never reads a growing table whole, nor any list once per government (query plans)", async () => {
    const { db, sqlite } = await migratedD1();
    const statements: string[] = [];
    const recording = {
      prepare: (sql: string) => {
        statements.push(sql);
        return db.prepare(sql);
      },
      batch: (list: D1PreparedStatement[]) => db.batch(list),
    } as unknown as D1Database;
    await directoryStatus(recording);
    expect(statements).toHaveLength(5);
    const plans = statements.map((sql) =>
      sqlite
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => String(r["detail"])),
    );
    const scans = plans.map((plan) => plan.filter((step) => /^SCAN (?!CONSTANT ROW)/.test(step)));
    // Every scan is named here, so a new one needs a reason: the governments (one row each, twice:
    // by type and all), the snapshot count (its index, never the table), and the held withdrawals
    // (a few rows). A scan of a joined list is read once per government (2026-12-22: 36 s).
    expect(scans.slice(0, 4)).toEqual([
      ["SCAN g", "SCAN g"],
      [],
      [],
      ["SCAN s USING COVERING INDEX idx_source_snapshots_source"],
    ]);
    for (const step of scans[4]!) expect(step).toMatch(/^SCAN (h|held|waiting)\b/);
    // A SEARCH can still read a whole flow: the not-found lookup must seek by government too.
    const seek = "SEARCH flow_runs USING INDEX idx_flow_runs_subject (flow=? AND subject_id=?)";
    expect(plans[0]!.filter((step) => step === seek)).toHaveLength(2);
    // The newest snapshot of a source is one seek, not a sort of all of them.
    expect(plans[3]!.join("\n")).not.toContain("TEMP B-TREE");
  });

  it("takes a source's row count from its newest file, whatever order they were stored in", async () => {
    const { db, sqlite } = await migratedD1();
    const add = sqlite.prepare(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count)
       VALUES (?, ?, 'x', ?, 's', 1, ?, ?)`,
    );
    add.all(1, "wikidata", "a", "2026-10-02", 20);
    add.all(2, "wikidata", "b", "2026-10-01", 10); // an older file, stored later
    add.all(3, "census_gus", "c", "2026-09-01", 5);
    expect((await directoryStatus(db)).sources).toEqual([
      { source: "census_gus", snapshots: 1, latest_at: "2026-09-01", latest_rows: 5 },
      { source: "wikidata", snapshots: 2, latest_at: "2026-10-02", latest_rows: 20 },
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
