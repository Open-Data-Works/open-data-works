import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  GOVERNING_STALE_REASONS,
  GOVERNING_STALE_STATUSES,
  classifyGoverningStaleness,
  governingStaleOpsSql,
  governingStaleness,
  staleCutoff,
} from "../meetings-stale.js";
import type { GoverningStaleRow } from "../meetings-stale.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const OPS_FILE = new URL("../../../ops/queries/70-meetings-governing-stale.sql", import.meta.url);

const row = (over: Partial<GoverningStaleRow> = {}): GoverningStaleRow => ({
  government_id: "1",
  name: "City of Example",
  state: "TX",
  population: 1000,
  governing_latest: null,
  other_latest: null,
  reachable: 1,
  holds: 0,
  sources: "agendacenter:https://www.example.gov",
  ...over,
});

describe("classifyGoverningStaleness", () => {
  const AS_OF = "2026-12-20";
  it("puts the cutoff `days` before the day", () => {
    expect(staleCutoff(AS_OF, 90)).toBe("2026-09-21");
    expect(staleCutoff("2026-03-01", 1)).toBe("2026-02-28");
  });
  it("is fresh on the cutoff day and stale the day before", () => {
    expect(classifyGoverningStaleness(row({ governing_latest: "2026-09-21" }), AS_OF).status).toBe(
      "fresh",
    );
    const stale = classifyGoverningStaleness(row({ governing_latest: "2026-09-20" }), AS_OF);
    expect(stale).toMatchObject({ status: "stale", flagged: true, governing_age_days: 91 });
  });
  it("flags a stale governing body when another body is current (Rockport)", () => {
    const r = classifyGoverningStaleness(
      row({ governing_latest: "2024-10-03", other_latest: "2026-12-14", reachable: 0 }),
      AS_OF,
    );
    expect(r).toMatchObject({ status: "stale", reason: "others_fresh", flagged: true });
  });
  it("flags it when nothing is current but a source still loads", () => {
    const r = classifyGoverningStaleness(
      row({ governing_latest: "2025-01-01", other_latest: "2025-02-01" }),
      AS_OF,
    );
    expect(r).toMatchObject({ reason: "source_answers", flagged: true });
  });
  it("does not flag it when every source fails and nothing is current", () => {
    const r = classifyGoverningStaleness(
      row({ governing_latest: "2025-01-01", other_latest: null, reachable: 0 }),
      AS_OF,
    );
    expect(r).toMatchObject({ status: "stale", reason: "source_failing", flagged: false });
  });
  it("flags no governing body only while another body is current", () => {
    expect(classifyGoverningStaleness(row({ other_latest: "2026-12-01" }), AS_OF)).toMatchObject({
      status: "no_governing_body",
      reason: "governing_missing",
      flagged: true,
    });
    expect(classifyGoverningStaleness(row({ other_latest: "2026-01-01" }), AS_OF)).toMatchObject({
      status: "no_governing_body",
      reason: null,
      flagged: false,
    });
  });
  it("flags a source that answers but holds no meeting, not a failing or upcoming-only one", () => {
    expect(classifyGoverningStaleness(row(), AS_OF)).toMatchObject({
      status: "no_meetings",
      reason: "source_empty",
      flagged: true,
      governing_age_days: null,
    });
    // Nothing loads: a fetch problem first. Only upcoming or cancelled meetings: not empty.
    for (const over of [{ reachable: 0 }, { holds: 1 }])
      expect(classifyGoverningStaleness(row(over), AS_OF)).toMatchObject({
        status: "no_meetings",
        reason: null,
        flagged: false,
      });
  });
  it("honours a wider window", () => {
    const r = classifyGoverningStaleness(row({ governing_latest: "2026-07-01" }), AS_OF, 180);
    expect(r.status).toBe("fresh");
  });
});

/** "YYYY-MM-DD", `days` from today (UTC): the ops query reads date('now'). */
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Rockport", state: "TX", status: "found", population: 4000 },
    { id: "2", name: "Freshtown", status: "found", population: 9000 },
    { id: "3", name: "Endedville", status: "found", population: 3000 },
    { id: "4", name: "Failingburg", status: "found", population: 2000 },
    { id: "5", name: "Planning Only", status: "found", population: 1000 },
    { id: "6", name: "Empty", status: "found", population: 500 },
    { id: "7", name: "Shared Town", status: "found", population: 8000 },
    { id: "8", name: "Moved Website", status: "found", population: 7000 },
    { id: "9", name: "Upcoming Only", status: "found", population: 400 },
    { id: "10", name: "All Withdrawn", status: "found", population: 300 },
  ]);
  for (const id of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]) {
    const cid = Number(id) * 10;
    sqlite.exec(`
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (${cid}, '${id}', 'https://g${id}.gov/', 'manual', '2026-10-01', 'accepted');
      INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
        VALUES (${cid + 1}, '${id}', 'https://new${id}.gov/', 'manual', '2026-10-01', 'accepted');
      UPDATE government_websites SET website_url = 'https://g${id}.gov/',
        candidate_id = ${id === "8" ? cid + 1 : cid} WHERE government_id = '${id}';
      INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
          host_kind, method, verdict, found_at)
        VALUES (${cid}, '${id}', ${cid}, 'meetings', 'https://g${id}.gov/AgendaCenter',
                'own_site', 'vendor_link', 'confirmed', '2026-10-01');
      INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
          platform, tenant, portal_url, status, last_outcome, created_at)
        VALUES (${cid}, '${id}', ${cid}, ${cid}, 'agendacenter', 'https://g${id}.gov',
                'https://g${id}.gov/AgendaCenter',
                '${id === "4" ? "failing" : id === "7" ? "shared" : "active"}',
                '${id === "4" ? "fetch_failed" : "loaded"}', '2026-10-01');
    `);
  }
  sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
                VALUES (2, 'meetings_agendacenter', 'x', 'k2', 's', 1, '2026-12-01')`);
  let n = 0;
  const meeting = (gov: string, body: string | null, date: string, cancelled = 0) =>
    sqlite
      .prepare(
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
            body, meeting_date, cancelled, snapshot_id, first_seen_at, updated_at)
         VALUES (?, ?, ?, 'agendacenter', ?, ?, ?, ?, 2, '2026-12-01', '2026-12-01')`,
      )
      .all(++n, Number(gov) * 10, gov, `e${n}`, body, date, cancelled);
  meeting("1", "City Council", day(-800));
  meeting("1", "Municipal Court", day(-10));
  meeting("1", "City Council", day(30)); // a future meeting: not counted
  meeting("1", "City Council", day(-5), 1); // cancelled: not counted
  meeting("2", "City Council", day(-3));
  meeting("2", "Planning Commission", day(-400));
  meeting("3", "Board of Aldermen", day(-200));
  meeting("3", null, day(-150));
  meeting("3", "Board of Aldermen", day(-20)); // withdrawn below: not counted
  sqlite.exec(`INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id,
                 withdrawn_at, withdrawn_snapshot_id, updated_at)
               VALUES (${n}, '2026-12-01', 2, '2026-12-02', 2, '2026-12-02')`);
  meeting("4", "Village Board", day(-300));
  meeting("4", "Plan Commission", day(-200));
  meeting("5", "Planning Commission", day(-2));
  meeting("7", "Town Council", day(-500));
  meeting("7", "Library Board", day(-1));
  meeting("8", "Town Council", day(-500));
  meeting("8", "Library Board", day(-1));
  meeting("9", "City Council", day(14));
  meeting("10", "City Council", day(-20));
  sqlite.exec(`INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id,
                 withdrawn_at, withdrawn_snapshot_id, updated_at)
               VALUES (${n}, '2026-12-01', 2, '2026-12-02', 2, '2026-12-02')`);
  return { db, sqlite };
}

describe("governingStaleness", () => {
  it("classifies every government with a loadable source", async () => {
    const { db } = await seeded();
    const r = await governingStaleness(db);
    const by = new Map(r.items.map((i) => [i.government_id, i]));
    // 7 is shared, 8's source is on a website layer 1 no longer stands behind: neither is read.
    expect([...by.keys()].sort()).toEqual(["1", "10", "2", "3", "4", "5", "6", "9"]);
    expect(by.get("1")).toMatchObject({
      status: "stale",
      reason: "others_fresh",
      flagged: true,
      governing_latest: day(-800),
      other_latest: day(-10),
    });
    expect(by.get("2")).toMatchObject({ status: "fresh", flagged: false });
    expect(by.get("3")).toMatchObject({
      status: "stale",
      reason: "source_answers",
      governing_latest: day(-200),
      other_latest: day(-150),
    });
    expect(by.get("4")).toMatchObject({ reason: "source_failing", flagged: false, reachable: 0 });
    expect(by.get("5")).toMatchObject({
      status: "no_governing_body",
      reason: "governing_missing",
      flagged: true,
    });
    for (const id of ["6", "10"])
      expect(by.get(id)).toMatchObject({ reason: "source_empty", flagged: true, holds: 0 });
    expect(by.get("9")).toMatchObject({ status: "no_meetings", flagged: false, holds: 1 });
    expect(r.counts).toEqual({ fresh: 1, stale: 3, no_governing_body: 1, no_meetings: 3 });
    expect(r.reasons).toEqual({
      others_fresh: 1,
      governing_missing: 1,
      source_answers: 1,
      source_failing: 1,
      source_empty: 2,
    });
    expect(r.items.map((i) => i.government_id)).toEqual(["2", "1", "3", "4", "5", "6", "9", "10"]);
    // Every status and reason the report can carry is one the vocabulary lists.
    expect(Object.keys(r.counts)).toEqual([...GOVERNING_STALE_STATUSES]);
    expect(Object.keys(r.reasons)).toEqual([...GOVERNING_STALE_REASONS]);
  });
});

describe("ops query 70-meetings-governing-stale", () => {
  const fileSql = () =>
    readText(OPS_FILE, "utf8")
      .split("\n")
      .filter((l) => !/^\s*--/.test(l))
      .join("\n")
      .trim();

  it("is exactly the generated SQL (regenerate it from governingStaleOpsSql when this fails)", () => {
    expect(fileSql()).toBe(governingStaleOpsSql());
  });

  it("flags the same governments, for the same reasons, as the api", async () => {
    const { db } = await seeded();
    const { results } = await db.prepare(fileSql()).all<Record<string, unknown>>();
    const api = (await governingStaleness(db)).items.filter((i) => i.flagged);
    expect(results.map((r) => [r["government_id"], r["reason"], r["governing_age_days"]])).toEqual(
      api.map((i) => [i.government_id, i.reason, i.governing_age_days]),
    );
  });
});
