// Reopening a recorded not_found (reopenNotFound), against real SQL: the dated finding is kept,
// the reopen is logged with reason, evidence and who, the government is researched again, and no
// website or candidate is written.
import { describe, it, expect } from "vitest";
import {
  ABSENCE_WITHDRAW_FLOW,
  MAX_NOT_FOUND_REOPEN,
  WEBSITE_RESEARCH_FLOW,
  parseNotFoundReopen,
  reopenNotFound,
  researchQueue,
} from "../website-research.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const T0 = new Date("2026-12-01T00:00:00.000Z");
const T1 = new Date("2026-12-13T00:00:00.000Z");
const BY = "https://claude.ai/code/session_redacted07";
const base = {
  reason: "township_city_rule",
  evidence: "https://granvillend.net/ lists the township",
  by: BY,
};

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWNSHIP OF ONE", population: 300 },
    { id: "2", name: "TOWNSHIP OF TWO", population: 200 },
    { id: "3", name: "TOWNSHIP OF THREE", population: 100, status: "found" },
    { id: "4", name: "TOWNSHIP OF FOUR", population: 50, status: "confirmed_none" },
    { id: "5", name: "TOWNSHIP OF FIVE", population: 40 },
    { id: "6", name: "TOWNSHIP OF SIX", population: 30 },
  ]);
  for (const id of ["1", "3"]) {
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES (?, ?, 'not_found', 'standard_search', NULL, '{}', ?)`,
      )
      .all(WEBSITE_RESEARCH_FLOW, id, T0.toISOString());
  }
  const queued = async () =>
    (await researchQueue(db, { limit: 100, now: T1 }))
      .map((g) => g.id)
      .filter((id) => id === "1" || id === "2");
  const count = (table: string) =>
    (sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as { n: number }).n;
  return { db, sqlite, queued, count };
}

describe("reopenNotFound", () => {
  it("logs who, why and the evidence, keeps the not_found, and puts the government back in the queue", async () => {
    const { db, sqlite, queued, count } = await setup();
    expect(await queued()).toEqual(["2"]); // 1 is held by its not_found; 3 has a website
    const websites = count("government_websites");
    const candidates = count("website_candidates");

    const s = await reopenNotFound(db, { governmentIds: ["1"], ...base }, T1);
    expect(s).toEqual({ reopened: ["1"], skipped: [] });
    expect(await queued()).toEqual(["1", "2"]);

    const runs = sqlite
      .prepare(`SELECT subject_id, status, method, note, detail FROM flow_runs WHERE flow = ?`)
      .all(ABSENCE_WITHDRAW_FLOW) as Record<string, string>[];
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ subject_id: "1", status: "withdrawn", method: BY });
    expect(runs[0]!.note).toBe("township_city_rule");
    expect(JSON.parse(runs[0]!.detail!)).toEqual({
      kind: "not_found_reopened",
      by: BY,
      evidence: base.evidence,
      not_found_ran_at: T0.toISOString(),
    });
    // The finding stays; nothing about websites changed.
    expect(
      sqlite.prepare(`SELECT COUNT(*) n FROM flow_runs WHERE status = 'not_found'`).get(),
    ).toEqual({ n: 2 });
    expect(count("government_websites")).toBe(websites);
    expect(count("website_candidates")).toBe(candidates);
  });

  it("skips a government with no not_found, one with a website, and one already reopened", async () => {
    const { db } = await setup();
    const s = await reopenNotFound(db, { governmentIds: ["1", "2", "3"], ...base }, T1);
    expect(s).toEqual({ reopened: ["1"], skipped: ["2", "3"] });
    const again = await reopenNotFound(db, { governmentIds: ["1"], ...base }, T1);
    expect(again).toEqual({ reopened: [], skipped: ["1"] });
  });

  it("skips a confirmed none, a dissolved government and a not_found older than a year", async () => {
    const { db, sqlite } = await setup();
    sqlite.prepare(`UPDATE governments SET is_active = 0 WHERE id = '5'`).all();
    const old = new Date(T1.getTime() - 400 * 24 * 60 * 60 * 1000).toISOString();
    for (const [id, at] of [
      ["4", T0.toISOString()],
      ["5", T0.toISOString()],
      ["6", old],
    ] as const) {
      sqlite
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
           VALUES (?, ?, 'not_found', 'standard_search', NULL, '{}', ?)`,
        )
        .all(WEBSITE_RESEARCH_FLOW, id, at);
    }
    const s = await reopenNotFound(db, { governmentIds: ["4", "5", "6"], ...base }, T1);
    expect(s).toEqual({ reopened: [], skipped: ["4", "5", "6"] });
  });

  it("a new not_found after the reopen can be reopened again", async () => {
    const { db, sqlite, queued } = await setup();
    await reopenNotFound(db, { governmentIds: ["1"], ...base }, T1);
    sqlite
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES (?, '1', 'not_found', 'standard_search', NULL, '{}', '2026-12-14T00:00:00.000Z')`,
      )
      .all(WEBSITE_RESEARCH_FLOW);
    expect(await queued()).toEqual(["2"]);
    const s = await reopenNotFound(
      db,
      { governmentIds: ["1"], ...base },
      new Date("2026-12-15T00:00:00.000Z"),
    );
    expect(s.reopened).toEqual(["1"]);
  });
});

describe("parseNotFoundReopen", () => {
  const body = { government_ids: ["191102"], ...base };
  it("accepts a complete request and trims", () => {
    expect(parseNotFoundReopen({ ...body, evidence: "  see site  " })).toEqual({
      ok: true,
      value: { governmentIds: ["191102"], reason: base.reason, evidence: "see site", by: BY },
    });
  });
  it("requires reason, evidence and by, and bounds the ids", () => {
    for (const bad of [
      { ...body, reason: "Not A Slug" },
      { ...body, reason: undefined },
      { ...body, evidence: "" },
      { ...body, evidence: undefined },
      { ...body, evidence: "x".repeat(501) },
      { ...body, by: " " },
      { ...body, government_ids: [] },
      {
        ...body,
        government_ids: Array.from({ length: MAX_NOT_FOUND_REOPEN + 1 }, (_, i) => `${i}`),
      },
      { ...body, government_ids: ["a b"] },
      null,
    ]) {
      expect(parseNotFoundReopen(bad).ok).toBe(false);
    }
  });
});
