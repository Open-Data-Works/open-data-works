import { describe, expect, it } from "vitest";
import {
  RECEIPT_KINDS,
  groupHandChecks,
  parseCheckSample,
  type StatusHandCheck,
  STATUS_MONTHS,
  agendaItemReceipt,
  getSnapshots,
  meetingReceipt,
  receiptPath,
  snapshotPath,
  trustStatus,
  voteReceipt,
  wilson,
} from "../trust.js";

type Row = Record<string, unknown>;

/**
 * A D1 stand-in: each prepared statement answers with the rows of the first matcher whose
 * pattern its SQL contains. Records SQL and binds.
 */
function fakeDb(answers: [RegExp, Row[]][]) {
  const seen: { sql: string; binds: unknown[] }[] = [];
  const answer = (sql: string) => answers.find(([re]) => re.test(sql))?.[1] ?? [];
  const stmt = (sql: string, binds: unknown[] = []) => ({
    sql,
    bind: (...b: unknown[]) => {
      seen.push({ sql, binds: b });
      return stmt(sql, b);
    },
    all: () => Promise.resolve({ results: answer(sql) }),
    first: () => Promise.resolve(answer(sql)[0] ?? null),
    binds,
  });
  const db = {
    prepare: (sql: string) => stmt(sql),
    batch: (stmts: { sql: string }[]) =>
      Promise.resolve(stmts.map((s) => ({ results: answer(s.sql) }))),
  } as unknown as D1Database;
  return { db, seen };
}

const MEETING_ROW: Row = {
  m_id: 5,
  m_platform: "legistar",
  m_body: "City Council",
  m_title: "Regular <Meeting>",
  m_date: "2026-11-02",
  m_time: "18:00",
  m_cancelled: 0,
  m_agenda: "https://x.legistar.com/a.pdf",
  m_minutes: null,
  m_video: null,
  m_detail: "https://x.legistar.com/MeetingDetail.aspx?ID=5",
  m_portal: "https://x.legistar.com/Calendar.aspx",
  m_first_seen: "2026-11-01T00:00:00Z",
  m_updated: "2026-11-03T00:00:00Z",
  g_id: "100",
  g_name: "CITY OF X",
  g_state: "CO",
  g_population: 1234,
  s_id: 9,
  s_source: "meetings_legistar",
  s_source_url: "https://webapi.legistar.com/v1/x/events",
  s_r2_key: "sources/meetings_legistar/2026-11-01/x.json",
  s_sha256: "c".repeat(64),
  s_bytes: 100,
  s_fetched_at: "2026-11-01T00:00:00Z",
};

describe("paths", () => {
  it("gives every receipt kind a stable path", () => {
    expect(RECEIPT_KINDS.map((k) => receiptPath(k, 7))).toEqual([
      "/receipts/meeting/7",
      "/receipts/agenda-item/7",
      "/receipts/vote/7",
      "/receipts/evidence/7",
      "/receipts/search/7",
    ]);
    expect(receiptPath("evidence", "dc 1/2")).toBe("/receipts/evidence/dc%201%2F2");
    expect(snapshotPath(3)).toBe("/receipts/snapshot/3");
    expect(snapshotPath(3, "0-99")).toBe("/receipts/snapshot/3?bytes=0-99");
  });
});

describe("wilson", () => {
  it("matches the published intervals", () => {
    // 189/199 → 91.0–97.2 (timeline, page-v8 check); 116/120 → 91.7–98.7.
    expect(wilson(189, 199)).toEqual({ low: 91.0, high: 97.2 });
    expect(wilson(116, 120)).toEqual({ low: 91.7, high: 98.7 });
  });
  it("handles the edges", () => {
    expect(wilson(0, 0)).toBeNull();
    expect(wilson(5, 4)).toBeNull();
    expect(wilson(10, 10)!.high).toBe(100);
    expect(wilson(0, 10)!.low).toBe(0);
  });
});

describe("receipts", () => {
  it("returns null for a missing row", async () => {
    const { db } = fakeDb([]);
    expect(await meetingReceipt(db, 1)).toBeNull();
    expect(await agendaItemReceipt(db, 1)).toBeNull();
    expect(await voteReceipt(db, 1)).toBeNull();
  });

  it("shapes a meeting with its documents, checks and stored copy", async () => {
    const { db, seen } = fakeDb([
      [/FROM meetings m/, [MEETING_ROW]],
      [/FROM meeting_documents/, [{ kind: "agenda", label: "Agenda", url: "https://a" }]],
      [
        /FROM meeting_checks/,
        [
          {
            sample: "s1",
            verdict: "correct",
            checked_url: "https://x",
            note: null,
            checked_at: "2026-12-01T00:00:00Z",
            evidence_snapshot_id: null,
          },
        ],
      ],
    ]);
    const r = await meetingReceipt(db, 5);
    expect(r!.meeting).toMatchObject({ id: 5, cancelled: false, title: "Regular <Meeting>" });
    expect(r!.government).toEqual({ id: "100", name: "CITY OF X", state: "CO", population: 1234 });
    expect(r!.snapshot).toMatchObject({ id: 9, bytes: 100 });
    expect(r!.documents).toHaveLength(1);
    expect(r!.handChecks[0]).toMatchObject({ verdict: "correct", evidenceSnapshotId: null });
    expect(seen.every((s) => s.binds[0] === 5)).toBe(true);
    expect(seen.filter((s) => /LIMIT/.test(s.sql))).toHaveLength(2);
  });

  it("shapes an agenda item, its gate and cross-check", async () => {
    const { db, seen } = fakeDb([
      [
        /FROM agenda_items i/,
        [
          {
            ...MEETING_ROW,
            i_id: 3,
            i_platform: "civicclerk",
            i_title: "Approve",
            i_number: "4.A",
            i_first_seen: "x",
            i_updated: "y",
            publishable: 1,
            agenda_check: "matched",
            crosscheck: "match|2026-12-03T08:15:20Z",
            s_id: null,
          },
        ],
      ],
      [
        /FROM agenda_item_votes/,
        [{ id: 1, person_name: "A", vote: "yes", motion_seq: 0, attribution: "direct" }],
      ],
    ]);
    const r = await agendaItemReceipt(db, 3);
    // The cross-check is judged against today's tree and agenda URL, as the gate does.
    expect(seen.find((q) => /FROM agenda_items i/.test(q.sql))!.sql).toMatch(
      /THEN 'stale' ELSE f\.status END/,
    );
    expect(r!.publishable).toBe(true);
    expect(r!.agendaCheck).toBe("matched");
    expect(r!.crosscheck).toEqual({ verdict: "match", ranAt: "2026-12-03T08:15:20Z" });
    expect(r!.snapshot).toBeNull();
    expect(r!.votes).toEqual([
      { id: 1, person: "A", vote: "yes", motionSeq: 0, attribution: "direct" },
    ]);
  });

  it("a withheld item keeps its outcome readable without its action", async () => {
    const { db } = fakeDb([
      [
        /FROM agenda_items i/,
        [
          {
            ...MEETING_ROW,
            m_body: "Special Magistrate",
            i_id: 3,
            i_title: "[case title withheld]",
            i_section: "Frayne, 12 Elm St",
            i_action: "Denied the appeal of Frayne",
            i_outcome: "passed",
          },
        ],
      ],
    ]);
    const { item } = (await agendaItemReceipt(db, 3))!;
    expect(item).toMatchObject({ section: null, action: null, outcome: "passed" });
    expect(item.outcomeText).toMatch(/motion to deny/);
  });

  it("shapes a vote", async () => {
    const { db } = fakeDb([
      [
        /FROM agenda_item_votes v/,
        [
          {
            ...MEETING_ROW,
            v_id: 8,
            v_person: "B",
            v_vote: "no",
            v_raw: "Nay",
            v_seq: 0,
            v_attr: "inherited",
            v_source_item: "77",
            i_id: 3,
            i_title: "T",
          },
        ],
      ],
    ]);
    const r = await voteReceipt(db, 8);
    expect(r!.vote).toMatchObject({ id: 8, vote: "no", voteRaw: "Nay", attribution: "inherited" });
    expect(r!.item.id).toBe(3);
  });

  it("reads several snapshots in one query, deduplicated", async () => {
    const { db, seen } = fakeDb([
      [/FROM source_snapshots/, [{ id: 4, source: "s", sha256: "d", bytes: 1 }]],
    ]);
    const m = await getSnapshots(db, [4, 4, 5]);
    expect([...m.keys()]).toEqual([4]);
    expect(seen[0]!.binds).toEqual([4, 5]);
    expect((await getSnapshots(db, [])).size).toBe(0);
  });
});

describe("trustStatus", () => {
  it("adds states up, keeps months in order and computes intervals", async () => {
    const { db, seen } = fakeDb([
      [
        /FROM governments g LEFT JOIN government_websites/,
        [
          {
            state: "CO",
            n: 10,
            pop: 1000,
            found: 5,
            resolved: 6,
            found_pop: 800,
            updated: "2026-12-01",
          },
          {
            state: "AK",
            n: 4,
            pop: 100,
            found: 1,
            resolved: 1,
            found_pop: 50,
            updated: "2026-12-02",
          },
        ],
      ],
      [
        /FROM meetings\s+GROUP BY government_id/,
        [{ state: "CO", govs: 2, pop: 700, meetings: 30, updated: "2026-12-02T01" }],
      ],
      [
        /FROM agenda_items\s+WHERE superseded_at IS NULL GROUP BY government_id/,
        [{ state: "AK", govs: 1, pop: 50, items: 9, updated: "2026-12-03T01" }],
      ],
      [
        /FROM agenda_item_votes v JOIN/,
        [{ state: "AK", votes: 12, govs: 1, updated: "2026-12-03T02" }],
      ],
      [
        /substr\(first_seen_at, 1, 7\) month, COUNT\(\*\) n FROM meetings/,
        [
          { month: "2026-12", n: 20 },
          { month: "2026-11", n: 10 },
        ],
      ],
      [
        /substr\(first_seen_at, 1, 7\) month, COUNT\(\*\) n FROM agenda_items/,
        [{ month: "2026-12", n: 9 }],
      ],
      [
        /FROM meeting_checks/,
        [
          {
            sample: "s",
            target: "meeting_pages",
            n: 199,
            correct: 189,
            wrong: 10,
            dead: 0,
            unclear: 0,
            first_at: "a",
            last_at: "b",
          },
        ],
      ],
      [/WHERE id = \(SELECT MAX\(id\)/, [{ fetched_at: "2026-12-03T09:00:00Z" }]],
      [
        /'unchecked'/,
        [
          { k: "match", n: 3 },
          { k: "mismatch", n: 1 },
        ],
      ],
      [
        /i.platform k, COUNT/,
        [
          { k: "legistar", n: 7 },
          { k: "civicclerk", n: 2 },
        ],
      ],
    ]);
    const s = await trustStatus(db, new Date("2026-12-03T10:00:00Z"));
    expect(s.totals).toEqual({ governments: 14, population: 1100 });
    expect(s.datasets.map((d) => [d.key, d.rows, d.governments, d.publishable])).toEqual([
      ["websites", 6, 6, 7],
      ["meetings", 30, 2, null],
      ["agenda_items", 9, 1, 9],
      ["votes", 12, 1, null],
    ]);
    expect(s.datasets[0]!.population).toBe(850);
    expect(s.datasets[0]!.updatedAt).toBe("2026-12-02");
    expect(s.states.map((r) => r.state)).toEqual(["AK", "CO"]);
    expect(s.states[0]).toMatchObject({ agendaItems: 9, votes: 12, websites: 1 });
    expect(s.months).toEqual([
      { month: "2026-11", meetings: 10, agendaItems: 0 },
      { month: "2026-12", meetings: 20, agendaItems: 9 },
    ]);
    expect(s.handChecks[0]!.ci).toEqual({ low: 91.0, high: 97.2 });
    expect(s.crosscheck.match).toBe(3);
    expect(s.lastSnapshotAt).toBe("2026-12-03T09:00:00Z");
    // The month window starts STATUS_MONTHS months back, on the first of the month.
    const monthBind = seen.find((q) => /FROM meetings\s+GROUP BY 1/.test(q.sql))!.binds[0];
    expect(STATUS_MONTHS).toBe(24);
    expect(monthBind).toBe("2025-01");
  });
});

describe("hand-check samples", () => {
  const check = (sample: string, lastAt: string, n = 100, correct = 90): StatusHandCheck => ({
    sample,
    target: "meeting_pages",
    n,
    correct,
    wrong: n - correct,
    dead: 0,
    unclear: 0,
    firstAt: lastAt,
    lastAt,
    ci: null,
  });

  it("reads the sample naming", () => {
    expect(parseCheckSample("il-oh-pa-tx-page-v8-2026-12-seed20261204")).toEqual({
      states: ["IL", "OH", "PA", "TX"],
      version: 8,
      dropAudit: false,
    });
    expect(parseCheckSample("wi-page-v6-dropped-2026-12")).toEqual({
      states: ["WI"],
      version: 6,
      dropAudit: true,
    });
    expect(parseCheckSample("trial-2026-12-seed20261201")).toBeNull();
  });

  it("leads with the latest run per state set and files the rest as earlier (prod's samples)", () => {
    const g = groupHandChecks([
      check("ny-ca-fl-nj-mi-ga-page-v9-2026-12-seed20261205", "2026-12-02T23:56"),
      check("il-oh-pa-tx-page-v8-2026-12-seed20261204", "2026-12-02T19:39"),
      check("il-oh-pa-tx-page-v7-2026-12-seed20261203", "2026-12-02T18:55"),
      check("il-oh-pa-tx-page-v6-2026-12-seed20261202", "2026-12-02T16:46"),
      check("wi-page-v6-dropped-2026-12", "2026-12-02T13:43", 7, 0),
      check("co-wi-page-v5-2026-12-seed20261210", "2026-12-02T13:12"),
      check("co-wi-page-v4-2026-12-seed20261204", "2026-12-01T15:16"),
      check("co-page-v1-2026-12-seed20261201", "2026-12-01T03:43"),
      check("trial-x", "2026-11-30T00:00"),
    ]);
    expect(g.current.map((c) => c.sample)).toEqual([
      "ny-ca-fl-nj-mi-ga-page-v9-2026-12-seed20261205",
      "il-oh-pa-tx-page-v8-2026-12-seed20261204",
      "co-wi-page-v5-2026-12-seed20261210",
      "trial-x",
    ]);
    expect(g.earlier.map((e) => [e.check.sample, e.replacedBy, e.dropAudit])).toEqual([
      [
        "il-oh-pa-tx-page-v7-2026-12-seed20261203",
        "il-oh-pa-tx-page-v8-2026-12-seed20261204",
        false,
      ],
      [
        "il-oh-pa-tx-page-v6-2026-12-seed20261202",
        "il-oh-pa-tx-page-v8-2026-12-seed20261204",
        false,
      ],
      ["wi-page-v6-dropped-2026-12", "co-wi-page-v5-2026-12-seed20261210", true],
      ["co-wi-page-v4-2026-12-seed20261204", "co-wi-page-v5-2026-12-seed20261210", false],
      ["co-page-v1-2026-12-seed20261201", "co-wi-page-v5-2026-12-seed20261210", false],
    ]);
  });

  it("keeps meetings and meeting-page samples apart", () => {
    const a = { ...check("co-page-v2-x", "2026-12-02"), target: "meetings" };
    const b = check("co-page-v1-x", "2026-12-01");
    expect(groupHandChecks([a, b]).current).toHaveLength(2);
  });

  it("handles no samples", () => {
    expect(groupHandChecks([])).toEqual({ current: [], earlier: [] });
  });
});
