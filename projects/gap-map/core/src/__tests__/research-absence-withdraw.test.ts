// Withdrawing a research "none" (withdrawResearchAbsences), against real SQL: the absence is kept
// as history but stops counting, the status is re-derived, the government is researched again,
// and a later research run can record a fresh "none".
import { describe, it, expect } from "vitest";
import {
  ABSENCE_WITHDRAW_FLOW,
  ABSENCE_WITHDRAW_STATUSES,
  MAX_ABSENCE_WITHDRAW,
  parseAbsenceWithdraw,
  recordResearch,
  researchQueue,
  withdrawResearchAbsences,
  type ResearchInput,
} from "../website-research.js";
import {
  RESEARCH_PUBLISHER,
  WITHDRAWN_PUBLISHER_PREFIX,
  absenceStatement,
  refreshNoneStatus,
} from "../website-absence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const T0 = new Date("2026-11-01T00:00:00.000Z");
const T1 = new Date("2026-12-01T00:00:00.000Z");
const T2 = new Date("2026-12-02T00:00:00.000Z");
const BY = "https://claude.ai/code/session_redacted06";

const bucket = { put: () => Promise.resolve(null) } as unknown as R2Bucket;

const none = (ids: string[], session: string): ResearchInput => ({
  session,
  source: "ai",
  items: [],
  none: ids.map((governmentId) => ({ governmentId, note: "searched: no site" })),
});

async function setup() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "TOWNSHIP OF ONE", population: 300 },
    { id: "2", name: "TOWNSHIP OF TWO", population: 200 },
    { id: "3", name: "TOWNSHIP OF THREE", population: 100, status: "found" },
  ]);
  // A directory lists 1 and 2 without a website: with a research "none", confirmed_none.
  for (const id of ["1", "2"]) {
    await absenceStatement(
      db,
      {
        governmentId: id,
        source: "directory",
        publisher: "directory_in_townships",
        sourceRef: "snapshot:1",
      },
      T0.toISOString(),
    ).all();
  }
  await recordResearch(db, bucket, none(["1", "2", "3"], `${BY}/first`), "first", T0);
  const status = (id: string) =>
    sqlite
      .prepare(
        `SELECT COALESCE((SELECT status FROM government_websites WHERE government_id = ?), 'unresolved') s`,
      )
      .get(id)?.s;
  const absences = (id: string) =>
    sqlite
      .prepare(`SELECT publisher, note FROM website_absences WHERE government_id = ? ORDER BY id`)
      .all(id) as { publisher: string; note: string | null }[];
  const queued = async (now: Date) =>
    (await researchQueue(db, { limit: 100, now })).map((g) => g.id);
  return { db, sqlite, status, absences, queued };
}

describe("withdrawResearchAbsences", () => {
  it("keeps the absence as history, re-derives the status and sends the government back to research", async () => {
    const { db, sqlite, status, absences, queued } = await setup();
    expect(status("1")).toBe("confirmed_none");
    expect(await queued(T1)).toEqual([]); // confirmed, and researched within 90 days

    const s = await withdrawResearchAbsences(
      db,
      { governmentIds: ["1"], reason: "wrong_none", by: BY },
      T1,
    );
    expect(s).toEqual({
      withdrawn: 1,
      skipped: [],
      statusChanged: 1,
      statuses: { "1": "none_found" },
    });
    // Renamed, not deleted; who and why on the row.
    const rows = absences("1");
    expect(rows.map((r) => r.publisher)).toEqual([
      "directory_in_townships",
      expect.stringMatching(new RegExp(`^${WITHDRAWN_PUBLISHER_PREFIX}research:\\d+$`)),
    ]);
    expect(rows[1]!.note).toBe(
      `searched: no site [withdrawn ${T1.toISOString()} by ${BY}: wrong_none]`,
    );
    // The log row says who, why and what the absence was.
    const run = sqlite
      .prepare(`SELECT subject_id, status, method, note, detail FROM flow_runs WHERE flow = ?`)
      .all(ABSENCE_WITHDRAW_FLOW) as Record<string, string>[];
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ subject_id: "1", status: "withdrawn", method: BY });
    expect(run[0]!.note).toBe("wrong_none");
    expect(JSON.parse(run[0]!.detail!)).toMatchObject({
      by: BY,
      publisher: RESEARCH_PUBLISHER,
      source: "ai",
      found_at: T0.toISOString(),
      note: "searched: no site",
    });
    // Researched within 90 days, but the research was withdrawn: back in the queue. 2 is not.
    expect(await queued(T1)).toEqual(["1"]);
    expect(status("2")).toBe("confirmed_none");

    // A later run records a fresh "none": confirmed again, and out of the queue again.
    await recordResearch(db, bucket, none(["1"], `${BY}/second`), "second", T2);
    expect(absences("1").filter((r) => r.publisher === RESEARCH_PUBLISHER)).toHaveLength(1);
    expect(status("1")).toBe("confirmed_none");
    expect(await queued(T2)).toEqual([]);
  });

  it("a withdrawn absence alone is no evidence: the government is unresolved", async () => {
    const { db, sqlite, status } = await setup();
    sqlite.prepare(`DELETE FROM website_absences WHERE publisher <> 'research'`).all();
    await refreshNoneStatus(db, ["1"], T1.toISOString());
    expect(status("1")).toBe("none_found");
    const s = await withdrawResearchAbsences(
      db,
      { governmentIds: ["1"], reason: "wrong_none", by: BY },
      T1,
    );
    expect(s.statuses).toEqual({ "1": "unresolved" });
    expect(status("1")).toBe("unresolved");
  });

  it("skips governments with no research none, and a second withdrawal changes nothing", async () => {
    const { db, sqlite, absences } = await setup();
    await withdrawResearchAbsences(db, { governmentIds: ["1"], reason: "wrong_none", by: BY }, T1);
    const again = await withdrawResearchAbsences(
      db,
      { governmentIds: ["1", "999"], reason: "wrong_none", by: BY },
      T2,
    );
    expect(again).toEqual({ withdrawn: 0, skipped: ["1", "999"], statusChanged: 0, statuses: {} });
    // The directory's absence is never touched.
    expect(absences("1")[0]!.publisher).toBe("directory_in_townships");
    const runs = sqlite
      .prepare(`SELECT COUNT(*) n FROM flow_runs WHERE flow = ?`)
      .get(ABSENCE_WITHDRAW_FLOW);
    expect(runs?.n).toBe(1);
  });

  it("logs nothing when an overlapping request withdrew the absence first", async () => {
    const { db, sqlite } = await setup();
    // Another request renames the row between this one's read and its write.
    const racing = {
      ...db,
      prepare: (sql: string) => {
        const st = db.prepare(sql);
        if (!sql.includes("SELECT id, government_id, source")) return st;
        return {
          bind: (...b: unknown[]) => {
            const bound = st.bind(...b);
            return {
              all: async () => {
                const r = await bound.all();
                sqlite
                  .prepare(
                    `UPDATE website_absences SET publisher = 'withdrawn_research:' || id
                     WHERE publisher = 'research' AND government_id = '1'`,
                  )
                  .all();
                return r;
              },
            };
          },
        };
      },
      batch: db.batch.bind(db),
    } as unknown as D1Database;
    const s = await withdrawResearchAbsences(
      racing,
      { governmentIds: ["1"], reason: "wrong_none", by: BY },
      T1,
    );
    expect(s).toEqual({ withdrawn: 0, skipped: ["1"], statusChanged: 0, statuses: {} });
    const runs = sqlite
      .prepare(`SELECT COUNT(*) n FROM flow_runs WHERE flow = ?`)
      .get(ABSENCE_WITHDRAW_FLOW);
    expect(runs?.n).toBe(0);
  });

  it("never touches a found government's website", async () => {
    const { db, sqlite, status } = await setup();
    const before = sqlite
      .prepare(`SELECT * FROM government_websites WHERE government_id = '3'`)
      .get();
    const s = await withdrawResearchAbsences(
      db,
      { governmentIds: ["3"], reason: "wrong_none", by: BY },
      T1,
    );
    expect(s.withdrawn).toBe(1);
    expect(s.statuses).toEqual({ "3": "found" });
    expect(status("3")).toBe("found");
    expect(
      sqlite.prepare(`SELECT * FROM government_websites WHERE government_id = '3'`).get(),
    ).toEqual(before);
  });

  it("writes only the statuses ABSENCE_WITHDRAW_STATUSES lists", async () => {
    const { db, sqlite } = await setup();
    await withdrawResearchAbsences(
      db,
      { governmentIds: ["1", "2", "3", "4"], reason: "wrong_none", by: BY },
      T1,
    );
    const written = sqlite
      .prepare(`SELECT DISTINCT status FROM flow_runs WHERE flow = ?`)
      .all(ABSENCE_WITHDRAW_FLOW)
      .map((r) => r.status);
    expect([...ABSENCE_WITHDRAW_STATUSES]).toEqual(expect.arrayContaining(written));
  });
});

describe("parseAbsenceWithdraw", () => {
  const ok = { government_ids: ["1", "2", "1"], reason: "wrong_none", by: ` ${BY} ` };

  it("accepts ids, a slug reason and who; dedupes ids and trims who", () => {
    expect(parseAbsenceWithdraw(ok)).toEqual({
      ok: true,
      value: { governmentIds: ["1", "2"], reason: "wrong_none", by: BY },
    });
  });

  it.each([
    ["not an object", []],
    ["no ids", { ...ok, government_ids: [] }],
    [
      "too many ids",
      {
        ...ok,
        government_ids: Array.from({ length: MAX_ABSENCE_WITHDRAW + 1 }, (_, i) => String(i)),
      },
    ],
    ["a bad id", { ...ok, government_ids: ["1; DROP"] }],
    ["a numeric id", { ...ok, government_ids: [1] }],
    ["no reason", { ...ok, reason: undefined }],
    ["a prose reason", { ...ok, reason: "It Was Wrong" }],
    ["no by", { ...ok, by: undefined }],
    ["a blank by", { ...ok, by: "   " }],
    ["a long by", { ...ok, by: "x".repeat(201) }],
  ])("rejects %s", (_, body) => {
    expect(parseAbsenceWithdraw(body).ok).toBe(false);
  });
});
