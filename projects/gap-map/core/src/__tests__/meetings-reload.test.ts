import { describe, expect, it } from "vitest";
import {
  RECENT_DAYS_BACK,
  REFUSED_REASONS,
  REFUSED_RETRY_DAYS,
  RELOAD_RETRY_DAYS,
  byLastComplete,
  countLateMeetingSources,
  fullIsDue,
  listDueMeetingSources,
  reloadReport,
  type ReloadTotals,
} from "../meetings-reload.js";
import { FULL_DAYS_BACK } from "../meetings.js";
import { migratedD1 } from "./sqlite-d1.js";

const NOW = new Date("2027-06-22T12:00:00Z");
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
      tried?: number[];
      empty?: number;
      verdict?: string;
      /** Why its tries failed. */
      reason?: string;
      /** Days back of a load that worked. */
      loaded?: number;
      meeting?: boolean;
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
    if (o.empty !== undefined)
      insert("flow_runs", {
        flow: "meetings_complete",
        subject_id: `meeting_source:${id}`,
        status: "skipped",
        method: "recent",
        failure_reason: "empty_listing",
        ran_at: day(o.empty),
      });
    if (o.loaded !== undefined) run("meetings_load", "loaded", null, o.loaded);
    for (const f of o.tried ?? [])
      insert("flow_runs", {
        flow: "meetings_load",
        subject_id: `meeting_source:${id}`,
        status: o.outcome ?? "loaded",
        failure_reason: o.reason ?? null,
        ran_at: day(f),
      });
    if (o.meeting) insert("meetings", { id, meeting_source_id: id });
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
    source(8, { fetched: 0 }); // so was its first: no complete load on record
    source(6, { fetched: 13, status: "shared" });
    source(7, { fetched: 13, verdict: "rejected" });
    expect((await due()).map((s) => s.id)).toEqual([3, 4, 5, 1, 8]);
  });

  it("reads a year once in each source's own 28 days, so not all in the same days", () => {
    const days = Array.from({ length: 85 }, (_, i) => day(84 - i).slice(0, 10));
    const perDay = new Map<string, number>();
    for (let id = 1; id <= 280; id++) {
      // Everything read in full on the first day, then on whichever day falls due.
      let last = days[0]!;
      const fulls = days.slice(1).filter((d) => {
        if (!fullIsDue(id, last, d)) return false;
        last = d;
        return true;
      });
      expect(fulls).toHaveLength(3);
      for (const d of fulls) perDay.set(d, (perDay.get(d) ?? 0) + 1);
    }
    expect(Math.max(...perDay.values())).toBe(10);
    expect(fullIsDue(1, null, days[0]!)).toBe(true);
  });

  it("goes a month back, a year back when that is due or the last month was empty", async () => {
    const { source, due } = await world();
    source(1, { fetched: 6, full: 6 });
    source(2, { fetched: 6, full: 40, recent: 6 });
    source(3, { fetched: 13 });
    source(4, { fetched: 6, full: 7, empty: 6 });
    const since = Object.fromEntries((await due()).map((s) => [s.id, [s.since, s.full]]));
    expect(since).toEqual({
      1: [day(RECENT_DAYS_BACK).slice(0, 10), false],
      2: [day(FULL_DAYS_BACK).slice(0, 10), true],
      3: [day(FULL_DAYS_BACK).slice(0, 10), true],
      4: [day(FULL_DAYS_BACK).slice(0, 10), true],
    });
  });

  it("asks a source it cannot read whole after 1, 2, 4, 8, then 16 days", async () => {
    for (const [i, wait] of [...RELOAD_RETRY_DAYS, RELOAD_RETRY_DAYS.at(-1)!].entries()) {
      for (const outcome of ["fetch_failed", "loaded"]) {
        // Pages that load without ever making a whole listing wait too, from the second day.
        if (outcome === "loaded" && i === 0) continue;
        const { source, due } = await world();
        const tries = (last: number) => Array.from({ length: i + 1 }, (_, k) => last + k);
        const o = { outcome, full: 60 };
        source(1, { ...o, fetched: wait, tried: tries(wait) });
        source(2, { ...o, fetched: wait - 1, tried: tries(wait - 1) });
        const list = await due();
        expect(list.map((s) => s.id)).toEqual([1]);
        expect(list[0]).toMatchObject({ failing: outcome === "fetch_failed", full: false });
      }
    }
  });

  it("still lists a source the same day when its load was cut short or a dry run", async () => {
    const { source, due } = await world();
    source(1, { fetched: 0, tried: [0], full: 60 });
    source(2, { fetched: 0, tried: [0] });
    expect((await due()).map((s) => [s.id, s.full])).toEqual([
      [1, true],
      [2, true],
    ]);
  });

  it("does not count the last page of a complete load, or tries before they were recorded", async () => {
    const { source, due } = await world();
    source(1, { fetched: 1, outcome: "fetch_failed", tried: [1, 7], full: 7 });
    source(2, { fetched: 1, outcome: "fetch_failed", tried: [1, 300, 301, 302] });
    expect((await due()).map((s) => s.id)).toEqual([1, 2]);
  });

  it("counts late sources, those waiting for their next try included", async () => {
    const { db, source } = await world();
    source(1, { fetched: 7, full: 7 });
    source(2, { fetched: 8, full: 8 });
    source(3, { fetched: 1, outcome: "fetch_failed", tried: [1, 2, 3], full: 30 });
    source(4, { fetched: 1, outcome: "fetch_failed", tried: [1, 2, 3] });
    source(5, { fetched: 9, status: "shared" });
    source(6, { fetched: 0, tried: [0, 3] }); // pages of it load, never the whole
    expect(await countLateMeetingSources(db, { now: NOW })).toEqual({
      sources: 5,
      late: 4,
      held: 0,
    });
  });

  it("holds a source that never let us in, and asks it again after 90 days", async () => {
    const refused = { outcome: "fetch_failed", tried: [40, 41], fetched: 40 };
    for (const reason of REFUSED_REASONS) {
      const { db, source, due } = await world();
      source(1, { ...refused, reason });
      const waited = REFUSED_RETRY_DAYS;
      source(2, { ...refused, reason, tried: [waited, waited + 1], fetched: waited });
      expect((await due()).map((s) => s.id)).toEqual([2]);
      expect(await countLateMeetingSources(db, { now: NOW })).toEqual({
        sources: 0,
        late: 0,
        held: 2,
      });
    }
  });

  it("does not hold a source that ever loaded, failed once or for a passing reason, or is on its own site", async () => {
    const { db, source, due } = await world();
    const refused = { outcome: "fetch_failed", reason: "wall_403", tried: [40, 41], fetched: 40 };
    source(1, { ...refused, loaded: 90 });
    source(2, { ...refused, meeting: true });
    source(3, { ...refused, tried: [40] });
    source(4, { ...refused, reason: "http_500" });
    source(5, { ...refused, reason: "http_429" });
    source(6, { ...refused, platform: "agendacenter" });
    expect((await due()).map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await countLateMeetingSources(db, { now: NOW })).held).toBe(0);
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
    lookedUp: 0,
    gone: 0,
    open: 0,
    kept: 0,
    truncated: 0,
    noAnswer: 2,
    failures: 3,
    errors: 0,
    refusedBy: [],
  };
  const report = (loader: ReloadTotals | null, loaderExit: number | null = 0) =>
    reloadReport({
      now: NOW,
      minutes: 41.4,
      loader,
      loaderExit,
      late: { sources: 3040, late: 55 },
    });

  it("is one line, and no problem when the day went well", () => {
    expect(report(ok)).toEqual({
      line:
        "Meetings reload 2027-06-22: 510 due, 505 read whole, 0 left | " +
        "1,200 new, 300 changed, 7 withdrawn | held by the 25% rule: 1 | " +
        "failed 3, no answer 2 | not read whole for 8 days: 55 of 3,040 sources | 41 min",
      problem: false,
    });
    expect(report({ ...ok, left: 40, oldestLeft: "2027-06-15" }).problem).toBe(false);
  });

  it("counts the sources that never let us in apart, when there are any", () => {
    const late = { sources: 3019, late: 34, held: 21 };
    const r = reloadReport({ now: NOW, minutes: 41.4, loader: ok, loaderExit: 0, late });
    expect(r.line).toContain("34 of 3,019 sources | never let us in, asked every 90 days: 21 | 41");
    expect(r.problem).toBe(false);
  });

  it("says what the lookups of held meetings came to, when there were any", () => {
    expect(report({ ...ok, lookedUp: 1100, gone: 1098, open: 2, kept: 9 }).line).toContain(
      "held by the 25% rule: 1 | looked up 1,100: 1,098 gone and marked, 2 still open; " +
        "9 past ones with an agenda or minutes kept | failed 3",
    );
  });

  it("says who was not asked because of an earlier refusal", () => {
    const r = report({ ...ok, leftAlone: ["legistar"] });
    expect(r.line).toContain("no answer 2 | not asked, refused us earlier: legistar | not read");
    expect(r.problem).toBe(false);
  });

  it("counts the towns whose own site refused another reader of ours, as no problem", () => {
    const r = report({ ...ok, closedSites: 119 });
    expect(r.line).toContain(
      "no answer 2 | not asked, the town's own site refused another of our readers: 119 | not read",
    );
    expect(r.problem).toBe(false);
  });

  it("names the meetings that may show twice after a site moved, as no problem", () => {
    const r = report({ ...ok, maybeTwice: ["source 868: 2026-12-08 and 2026-12-10"] });
    expect(r.line).toContain(
      "no answer 2 | may show twice after the site moved, look at both: " +
        "source 868: 2026-12-08 and 2026-12-10 | not read",
    );
    expect(r.problem).toBe(false);
    expect(report({ ...ok, maybeTwice: [] }).line).toBe(report(ok).line);
  });

  it("says PROBLEM and why", () => {
    for (const [over, why] of [
      [{ refusedBy: ["legistar"] }, "legistar refused us; stopped asking"],
      [{ errors: 2 }, "2 script errors"],
      [{ truncated: 1 }, "1 listings longer than a load reads"],
      [{ complete: 400 }, "110 of 510 sources not read whole"],
      [{ left: 9, oldestLeft: "2027-06-14" }, "a source last read whole on 2027-06-14 still waits"],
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
