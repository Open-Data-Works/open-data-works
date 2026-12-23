// core/src/packet-minutes.ts on the real schema: what is stored, refused and shown.
import { beforeEach, describe, expect, it } from "vitest";
import {
  PacketMinutesError,
  listPacketMinutesRead,
  recordPacketMinutes,
} from "../packet-minutes.js";
import { checkSampleSql } from "../check-harness.js";
import { packetMinutesLabel } from "../packet-minutes-kind.js";
import { meetingsIndexStatus } from "../meetings.js";
import { RECEIPT_LIST_LIMIT, meetingReceipt } from "../trust.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const NOW = new Date("2026-12-24T03:00:00Z");
const PACKET = "https://one.example/ViewFile/Agenda/_7?packet=true";
type Db = Awaited<ReturnType<typeof migratedD1>>["db"];

describe("packet minutes", () => {
  let db: Db;
  let run: (sql: string, ...p: unknown[]) => unknown[];
  let files: Map<string, string>;
  let bucket: R2Bucket;

  beforeEach(async () => {
    const d1 = await migratedD1();
    db = d1.db;
    run = (sql, ...p) => d1.sqlite.prepare(sql).all(...p);
    files = new Map();
    bucket = {
      put: (k: string, v: ArrayBuffer) => {
        files.set(k, new TextDecoder().decode(v));
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    seedGovernments(d1.sqlite, [{ id: "1", name: "City of One", state: "TX", population: 9000 }]);
    run("PRAGMA foreign_keys = OFF");
    run(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (2, 'meetings_agendacenter', 'https://one.example/', 'k2', 'h2', 1, 'x'),
                (3, 'meeting_pdfs', '${PACKET}#page=9', 'k3', 'h3', 1, 'x')`);
    const meeting = (id: number, date: string, body: string | null = "Council", gov = "1") =>
      run(
        `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body,
           meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
         VALUES (?, 1, ?, 'agendacenter', ?, ?, ?, ?, 2, 'x', 'x')`,
        id,
        gov,
        `e${id}`,
        body,
        date,
        `https://one.example/ViewFile/Agenda/_${id}`,
      );
    meeting(5, "2026-06-02");
    meeting(6, "2026-06-09");
    meeting(7, "2026-06-16");
    meeting(8, "2026-06-16", "Zoning Board");
    meeting(9, "2026-06-16", "Council", "2");
    meeting(10, "2026-06-02", null);
    meeting(11, "2026-06-16", null);
  });

  const find = (over: Record<string, unknown> = {}) => ({
    meeting_id: 5,
    status: "found",
    packet_meeting_id: 7,
    packet_url: PACKET,
    page: 9,
    evidence_snapshot_id: 3,
    ...over,
  });
  const body = (results: unknown[], over: Record<string, unknown> = {}) =>
    JSON.stringify({ rules: "a".repeat(64), checked_at: "2026-12-24T02:00:00Z", results, ...over });
  const post = (results: unknown[], over = {}) =>
    recordPacketMinutes(db, bucket, body(results, over), NOW);
  const links = () =>
    run(`SELECT meeting_id, kind, label, url, snapshot_id FROM meeting_documents ORDER BY id`);

  it("stores the file as sent, links the page and remembers what was read", async () => {
    const results = [find(), { meeting_id: 6, status: "not_found", packet_meeting_id: 7 }];
    const out = await post(results);
    expect(out).toMatchObject({ duplicate: false, added: 1, skipped: 0 });
    expect([...files.values()]).toEqual([body(results)]);
    expect(links()).toEqual([
      {
        meeting_id: 5,
        kind: "minutes_in_packet",
        label: packetMinutesLabel(9),
        url: `${PACKET}#page=9`,
        snapshot_id: out.snapshotId,
      },
    ]);
    expect(await listPacketMinutesRead(db)).toEqual({
      items: [
        { meetingId: 5, status: "found", packetUrl: PACKET, at: "2026-12-24T02:00:00.000Z" },
        { meetingId: 6, status: "not_found", packetUrl: null, at: "2026-12-24T02:00:00.000Z" },
      ],
      nextAfterId: null,
    });
    expect(await listPacketMinutesRead(db, { limit: 1 })).toMatchObject({ nextAfterId: 5 });
    expect((await listPacketMinutesRead(db, { afterId: 5 })).items).toHaveLength(1);
  });

  it("writes nothing for the same file sent again, and finishes one that failed part-way", async () => {
    const first = await post([find()]);
    expect(await post([find()])).toEqual({ ...first, duplicate: true, added: 0 });
    expect(links()).toHaveLength(1);
    run("DELETE FROM flow_runs");
    run("DELETE FROM meeting_documents");
    expect(await post([find()])).toEqual(first);
    expect(links()).toHaveLength(1);
  });

  it("can be drawn for an accuracy check, until the platform lists minutes", async () => {
    await post([find(), { meeting_id: 6, status: "not_found", packet_meeting_id: 7 }]);
    const { sql, binds } = checkSampleSql({ type: "packet_minutes", seed: 20261224, n: 10 });
    const draw = () => run(sql, ...binds);
    expect(draw()).toEqual([
      expect.objectContaining({
        meeting_id: 5,
        name: "City of One",
        body: "Council",
        meeting_date: "2026-06-02",
        packet_date: "2026-06-16",
        url: `${PACKET}#page=9`,
      }),
    ]);
    run("UPDATE meetings SET minutes_url = 'https://one.example/m.pdf' WHERE id = 5");
    expect(draw()).toEqual([]);
    run("UPDATE meetings SET minutes_url = NULL WHERE id = 5");
    run(`INSERT INTO meeting_documents (meeting_id, kind, label, url, format, snapshot_id,
           first_seen_at, updated_at) VALUES (5, 'minutes', 'Minutes', 'https://m', 'pdf', 2, 'x', 'x')`);
    expect(draw()).toEqual([]);
  });

  it("keeps the first find, and stores none once the platform lists minutes", async () => {
    await post([find()]);
    expect(await post([find({ page: 10 })])).toMatchObject({ added: 0, skipped: 1 });
    run("UPDATE meetings SET minutes_url = 'https://one.example/m.pdf' WHERE id = 6");
    expect(await post([find({ meeting_id: 6 })])).toMatchObject({ added: 0, skipped: 1 });
    expect(links()).toHaveLength(1);
    expect((await listPacketMinutesRead(db)).items).toHaveLength(2);
  });

  it("takes a file of the packet meeting's CivicClerk tenant, and no other's", async () => {
    run(
      "UPDATE meetings SET detail_url = 'https://one.portal.civicclerk.com/event/7/files' WHERE id = 7",
    );
    const file = (t: string) =>
      `https://${t}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=1,plainText=false)`;
    await expect(post([find({ packet_url: file("two") })])).rejects.toThrow("not a packet of");
    expect(await post([find({ packet_url: file("one") })])).toMatchObject({ added: 1 });
  });

  it("keeps two files of one day apart, even when they arrive together", async () => {
    const other = { meeting_id: 6, status: "not_found", packet_meeting_id: 7 };
    await Promise.all([post([find()]), post([other])]);
    expect([...files.values()].sort()).toEqual([body([find()]), body([other])].sort());
  });

  it("is not counted among the platform's documents", async () => {
    await post([find()]);
    const status = await meetingsIndexStatus(db, NOW);
    const p = status.platforms.find((x) => x.platform === "agendacenter")!;
    expect(p.documents).toBe(0);
    expect(p.documentMeetings).not.toHaveProperty("minutes_in_packet");
  });

  it.each([
    ["an earlier meeting's packet", { meeting_id: 7, packet_meeting_id: 5 }],
    ["another board's packet", { packet_meeting_id: 8 }],
    ["another government's packet", { packet_meeting_id: 9 }],
    ["boards that are not known", { meeting_id: 10, packet_meeting_id: 11 }],
    ["another place's file", { packet_url: "https://other.example/ViewFile/Agenda/_7" }],
    ["another meeting's packet", { packet_url: PACKET.replace("_7", "_6") }],
    ["an unknown meeting", { meeting_id: 99 }],
    ["a proof that is not a stored document", { evidence_snapshot_id: 2 }],
    ["no proof", { evidence_snapshot_id: undefined }],
    ["no page", { page: 0 }],
    ["a page already in the address", { packet_url: `${PACKET}#page=2` }],
    ["an address that is not the web's", { packet_url: "javascript:alert(1)" }],
    ["an unknown status", { status: "maybe" }],
  ])("refuses the whole file for %s", async (_what, over) => {
    const good = { meeting_id: 6, status: "not_found", packet_meeting_id: 7 };
    await expect(post([good, find(over)])).rejects.toThrow(PacketMinutesError);
    expect(files.size).toBe(0);
    expect(run("SELECT * FROM flow_runs")).toEqual([]);
  });

  it("refuses a file without its rules, from the future, or naming a meeting twice", async () => {
    await expect(post([find()], { rules: "v1" })).rejects.toThrow("sha256");
    await expect(post([find()], { checked_at: "2027-01-01T00:00:00Z" })).rejects.toThrow("future");
    await expect(post([find(), find()])).rejects.toThrow("twice");
    await expect(recordPacketMinutes(db, bucket, "{", NOW)).rejects.toThrow("JSON");
  });

  it("is on the receipt under its own label, never as the platform's, until minutes appear", async () => {
    await post([find()]);
    expect(await meetingReceipt(db, 5)).toMatchObject({
      documents: [],
      packetMinutes: [{ label: packetMinutesLabel(9), url: `${PACKET}#page=9` }],
    });
    const listed = (kind: string, n: number) =>
      run(
        `INSERT INTO meeting_documents (meeting_id, kind, url, snapshot_id, first_seen_at, updated_at)
         VALUES (5, ?, ?, 2, 'x', 'x')`,
        kind,
        `https://one.example/${kind}/${n}`,
      );
    for (let n = 0; n < RECEIPT_LIST_LIMIT; n++) listed("agenda", n);
    const full = (await meetingReceipt(db, 5))!;
    expect(full.documents).toHaveLength(RECEIPT_LIST_LIMIT);
    expect(full.packetMinutes).toHaveLength(1);
    run("DELETE FROM meeting_documents WHERE kind = 'agenda'");
    listed("minutes", 1);
    expect((await meetingReceipt(db, 5))!.packetMinutes).toEqual([]);
  });
});
