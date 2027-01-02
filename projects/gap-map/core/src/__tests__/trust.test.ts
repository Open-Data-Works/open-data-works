import { describe, expect, it } from "vitest";
import {
  RECEIPT_KINDS,
  agendaItemReceipt,
  getSnapshots,
  meetingReceipt,
  receiptPath,
  snapshotPath,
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
    expect(seen.filter((s) => /LIMIT \d{2,}/.test(s.sql))).toHaveLength(2);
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
