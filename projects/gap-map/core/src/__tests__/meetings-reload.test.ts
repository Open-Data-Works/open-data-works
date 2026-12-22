import { describe, expect, it } from "vitest";
import {
  RECENT_DAYS_BACK,
  RELOAD_RETRY_DAYS,
  byLastComplete,
  listDueMeetingSources,
  reloadReport,
  type ReloadTotals,
} from "../meetings-reload.js";
import { FULL_DAYS_BACK } from "../meetings.js";
import { migratedD1 } from "./sqlite-d1.js";

const NOW = new Date("2026-12-22T12:00:00Z");
const day = (back: number) => new Date(NOW.getTime() - back * 86_400_000).toISOString();

async function world() {
  const { db, sqlite } = await migratedD1();
  // Only the due rules are under test: rows without the whole chain of parents behind them.
  sqlite.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON");
  const insert = (table: string, given: Record<string, string | number | null>) => {
    const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: unknown;
      pk: number;
    }[];
    const row: Record<string, string | number | null> = {};
    for (const c of cols)
      if (c.notnull && c.dflt_value === null && !c.pk)
        row[c.name] = c.type === "INTEGER" ? 1 : `x${String(given.id ?? given.government_id)}`;
    Object.assign(row, given);
    const names = Object.keys(row);
    sqlite
      .prepare(
        `INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`,
      )
      .all(...Object.values(row));
  };
  const source = (
    id: number,
    o: {
      platform?: string;
      fetched?: number;
      outcome?: string;
      status?: string;
      full?: number;
      recent?: number;
      failed?: number[];
      verdict?: string;
    } = {},
  ) => {
    insert("government_websites", { government_id: String(id), status: "found", candidate_id: id });
    insert("essential_locations", { id, verdict: o.verdict ?? "confirmed" });
    insert("meeting_sources", {
      id,
      government_id: String(id),
      website_candidate_id: id,
      essential_location_id: id,
      platform: o.platform ?? "legistar",
      tenant: `t${id}`,
      status: o.status ?? "active",
      last_outcome: o.fetched === undefined ? null : (o.outcome ?? "loaded"),
      last_fetched_at: o.fetched === undefined ? null : day(o.fetched),
    });
    const run = (flow: string, status: string, method: string | null, back: number) =>
      insert("flow_runs", {
        flow,
        subject_id: `meeting_source:${id}`,
        status,
        method,
        ran_at: day(back),
      });
    if (o.full !== undefined) run("meetings_complete", "swept", "full", o.full);
    if (o.recent !== undefined) run("meetings_complete", "swept", "recent", o.recent);
    for (const f of o.failed ?? []) run("meetings_load", "fetch_failed", null, f);
  };
  const due = async (platform?: "escribe") =>
    (await listDueMeetingSources(db, { now: NOW, ...(platform ? { platform } : {}) })).sort(
      byLastComplete,
    );
  return { db, source, due };
}

describe("listDueMeetingSources", () => {
  it("lists what was not read whole for six days, never read first, then the oldest", async () => {
    const { source, due } = await world();
    source(1, { fetched: 6, full: 20, recent: 6 });
    source(2, { fetched: 5, full: 20, recent: 5 });
    source(3);
    source(4, { fetched: 13 }); // loaded before complete loads were recorded
    source(5, { fetched: 0, full: 9 }); // a later load was cut short: still due
    source(6, { fetched: 13, status: "shared" });
    source(7, { fetched: 13, verdict: "rejected" });
    expect((await due()).map((s) => s.id)).toEqual([3, 4, 5, 1]);
  });

  it("goes a month back, and a year back when the last full load is four weeks old", async () => {
    const { source, due } = await world();
    source(1, { fetched: 6, full: 27, recent: 6 });
    source(2, { fetched: 6, full: 28, recent: 6 });
    source(3, { fetched: 13 });
    const since = Object.fromEntries((await due()).map((s) => [s.id, [s.since, s.full]]));
    expect(since).toEqual({
      1: [day(RECENT_DAYS_BACK).slice(0, 10), false],
      2: [day(FULL_DAYS_BACK).slice(0, 10), true],
      3: [day(FULL_DAYS_BACK).slice(0, 10), true],
    });
  });

  it("asks a failing source after 1, 2, 4, 8, then 16 days", async () => {
    for (const [i, wait] of [...RELOAD_RETRY_DAYS, RELOAD_RETRY_DAYS.at(-1)!].entries()) {
      const { source, due } = await world();
      const failed = (last: number) => Array.from({ length: i + 1 }, (_, k) => last + k);
      const base = { outcome: "fetch_failed", status: "failing", full: 60 };
      source(1, { ...base, fetched: wait, failed: failed(wait) });
      source(2, { ...base, fetched: wait - 1, failed: failed(wait - 1) });
      const list = await due();
      expect(list.map((s) => s.id)).toEqual([1]);
      expect(list[0]!.failing).toBe(true);
    }
  });

  it("filters by platform and pages by id", async () => {
    const { db, source, due } = await world();
    source(1, { platform: "escribe" });
    source(2);
    source(3);
    expect((await due("escribe")).map((s) => s.id)).toEqual([1]);
    const page = await listDueMeetingSources(db, { now: NOW, afterId: 1, limit: 1 });
    expect(page.map((s) => s.id)).toEqual([2]);
  });
});

describe("reloadReport", () => {
  const ok: ReloadTotals = {
    due: 510,
    sources: 510,
    complete: 505,
    left: 0,
    oldestLeft: null,
    inserted: 1200,
    updated: 300,
    withdrawn: 7,
    suspicious: 1,
    truncated: 0,
    noAnswer: 2,
    failures: 3,
    errors: 0,
    refusedBy: [],
  };
  const report = (loader: ReloadTotals | null, loaderExit: number | null = 0) =>
    reloadReport({ now: NOW, minutes: 41.4, loader, loaderExit });

  it("is one line, and no problem when the day went well", () => {
    expect(report(ok)).toEqual({
      line:
        "Meetings reload 2026-12-22: 510 due, 505 read whole, 0 left | " +
        "1,200 new, 300 changed, 7 withdrawn | held by the 25% rule: 1 | " +
        "failed 3, no answer 2 | 41 min",
      problem: false,
    });
    expect(report({ ...ok, left: 40, oldestLeft: "2026-12-15" }).problem).toBe(false);
  });

  it("says PROBLEM and why", () => {
    for (const [over, why] of [
      [{ refusedBy: ["legistar"] }, "legistar refused 5 clients in a row; stopped asking"],
      [{ errors: 2 }, "2 script errors"],
      [{ truncated: 1 }, "1 listings longer than a load reads"],
      [{ complete: 400 }, "110 of 510 sources not read whole"],
      [{ left: 9, oldestLeft: "2026-12-14" }, "a source last read whole on 2026-12-14 still waits"],
    ] as const) {
      const r = report({
        ...ok,
        ...over,
        refusedBy: "refusedBy" in over ? [...over.refusedBy] : [],
      });
      expect(r.problem).toBe(true);
      expect(r.line).toContain(`PROBLEM (${why}) Meetings reload`);
    }
    expect(report(null, null).line).toMatch(/^PROBLEM \(the loader ended without a summary\)/);
    expect(report(ok, 1).line).toMatch(/^PROBLEM \(the loader exited 1\)/);
  });
});
