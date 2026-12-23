import { beforeEach, describe, expect, it } from "vitest";
import {
  AGENDA_CHECKS,
  AGENDA_CHECK_WORDS,
  TOWN_AGENDA_ITEMS,
  TOWN_AGENDA_MEETINGS,
  addTakedown,
  governmentAgenda,
} from "../index.js";
import { pickDecisions } from "../town-agenda.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

type D1 = Awaited<ReturnType<typeof migratedD1>>;
const NOW = new Date("2026-12-01T12:00:00Z");
let d1: D1;
const run = (sql: string, ...p: unknown[]) => d1.sqlite.prepare(sql).all(...p);

function meeting(id: number, date: string, body = "City Council", platform = "legistar") {
  run(
    `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id, body,
       meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
     VALUES (?, 1, '1', ?, ?, ?, ?, 'https://m.example/a', 2, 'x', 'x')`,
    id,
    platform,
    `e${id}`,
    body,
    date,
  );
}
function item(id: number, meetingId: number, v: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id,
    meeting_id: meetingId,
    government_id: "1",
    platform: "legistar",
    vendor_item_id: `v${id}`,
    title: `Item ${id}`,
    snapshot_id: 2,
    first_seen_at: "x",
    updated_at: "x",
    ...v,
  };
  const cols = Object.keys(row);
  run(
    `INSERT INTO agenda_items (${cols.join()}) VALUES (${cols.map(() => "?").join()})`,
    ...Object.values(row),
  );
}
const read = async () => (await governmentAgenda(d1.db, "1", NOW))!;

beforeEach(async () => {
  d1 = await migratedD1();
  seedGovernments(d1.sqlite, [
    { id: "1", name: "City of One", state: "TX", status: "found", population: 9000 },
    { id: "2", name: "City of Two", state: "TX", population: 10 },
  ]);
  run("PRAGMA foreign_keys = OFF");
  run(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count)
       VALUES (2, 'agenda_legistar', 'https://m.example/', 'k2', 'h2', 1, '2026-11-20T01:00:00Z', 1)`);
  run(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (11, '1', 'https://one.example/', 'manual', 'x', 'accepted')`);
  run("UPDATE government_websites SET candidate_id = 11 WHERE government_id = '1'");
  run(`INSERT INTO essential_locations (id, government_id, website_candidate_id, category, url,
         host_kind, method, verdict, found_at)
       VALUES (101, '1', 11, 'meetings', 'https://m.example/', 'vendor', 'vendor_link', 'confirmed', 'x')`);
  run(`INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
         platform, tenant, portal_url, status, created_at)
       VALUES (1, '1', 11, 101, 'legistar', 'one', 'https://m.example/', 'active', 'x')`);
});

describe("governmentAgenda", () => {
  it("is null for an unknown government and empty lists where we hold no items", async () => {
    expect(await governmentAgenda(d1.db, "nope", NOW)).toBeNull();
    meeting(1, "2026-11-01");
    expect(await read()).toMatchObject({ id: "1", decisions: [], meetings: [] });
  });

  it("lists the latest meetings that have items, with counts and the read date", async () => {
    for (let i = 1; i <= 7; i++) {
      meeting(i, `2026-11-0${i}`);
      if (i !== 7) item(i, i);
    }
    item(20, 6, { outcome: "passed", sequence: 1, action: "approved" });
    const a = await read();
    expect(a.meetings).toHaveLength(TOWN_AGENDA_MEETINGS);
    expect(a.meetings.map((m) => m.date)).toEqual([
      "2026-11-06",
      "2026-11-05",
      "2026-11-04",
      "2026-11-03",
      "2026-11-02",
    ]);
    expect(a.meetings[0]).toMatchObject({
      upcoming: false,
      items_total: 2,
      items_with_outcome: 1,
      read_on: "2026-11-20",
      agenda_url: "https://m.example/a",
    });
    // By the agenda's own order; an item the platform gives no place in it comes last.
    expect(a.meetings[0]!.items.map((x) => x.id)).toEqual([20, 6]);
    expect(a.meetings[0]!.items[0]!.check).toBe("not_needed");
  });

  it("counts every item but lists a bounded number", async () => {
    meeting(1, "2026-11-01");
    for (let i = 1; i <= TOWN_AGENDA_ITEMS + 5; i++) item(i, 1, { sequence: i });
    const [m] = (await read()).meetings;
    expect(m!.items_total).toBe(TOWN_AGENDA_ITEMS + 5);
    expect(m!.items).toHaveLength(TOWN_AGENDA_ITEMS);
    expect(m!.items.at(-1)!.id).toBe(TOWN_AGENDA_ITEMS);
  });

  it("shows a meeting ahead, but never as a decision, and none far ahead", async () => {
    meeting(1, "2026-12-08");
    item(1, 1, { outcome: "passed" });
    meeting(2, "2027-02-08");
    item(2, 2);
    const a = await read();
    expect(a.meetings.map((m) => [m.date, m.upcoming])).toEqual([["2026-12-08", true]]);
    expect(a.decisions).toEqual([]);
  });

  it("keeps the recorded action with the outcome, and leaves out procedure and unclear outcomes", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { sequence: 1, outcome: "passed", item_type: "procedural" });
    item(2, 1, { sequence: 2, outcome: "other" });
    item(3, 1, { sequence: 3 });
    item(4, 1, { sequence: 4, outcome: "passed", action: "Motion to deny" });
    const a = await read();
    expect(a.decisions.map((d) => [d.id, d.outcome, d.action])).toEqual([
      [4, "passed", "Motion to deny"],
    ]);
    // All four still show under the meeting.
    expect(a.meetings[0]!.items.map((x) => x.id)).toEqual([1, 2, 3, 4]);
  });

  it("folds one matter's meetings into its newest decision", async () => {
    meeting(1, "2026-10-01", "Finance Committee");
    meeting(2, "2026-11-01");
    item(1, 1, { matter_id: "900", outcome: "passed", action: "recommended" });
    item(2, 2, { matter_id: "900", outcome: "passed", action: "adopted" });
    // The same matter id under another government, or on another platform, is another matter.
    item(3, 2, { matter_id: "900", government_id: "2" });
    item(4, 2, { matter_id: "900", platform: "civicclerk" });
    const a = await read();
    expect(a.decisions).toHaveLength(1);
    expect(a.decisions[0]).toMatchObject({ id: 2, date: "2026-11-01", body: "City Council" });
    expect(a.decisions[0]!.same_matter.map((x) => [x.id, x.body, x.action])).toEqual([
      [1, "Finance Committee", "recommended"],
    ]);
  });

  it("follows the public gates: withdrawn meetings, superseded items, cancelled meetings", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { outcome: "passed", superseded_at: "2026-11-02" });
    meeting(2, "2026-11-02");
    item(2, 2, { outcome: "passed" });
    run("UPDATE meetings SET cancelled = 1 WHERE id = 2");
    meeting(3, "2026-11-03");
    item(3, 3, { outcome: "passed" });
    run(`INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id, withdrawn_at, updated_at)
         VALUES (3, 'x', 2, '2026-11-09', 'x')`);
    expect(await read()).toMatchObject({ decisions: [], meetings: [] });
  });

  it("shows a title as published, and a name taken down on request is gone", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { title: "Appointment of Zelmira Zquorvath", outcome: "passed" }); // pr-gate: allow (invented name)
    expect((await read()).decisions[0]!.title).toContain("Zquorvath");
    await addTakedown(d1.db, { itemId: 1, words: ["Zelmira Zquorvath"] }); // pr-gate: allow (invented name)
    expect(JSON.stringify(await read())).not.toContain("Zquorvath");
  });
});

describe("pickDecisions", () => {
  const row = (id: number, body: string, matter_id: string | null = null) => ({
    id,
    body,
    matter_id,
    platform: "legistar",
  });
  it("takes at most two per body, one per matter and five in all", () => {
    const rows = [
      row(1, "A"),
      row(2, "A"),
      row(3, "A"),
      row(4, "B", "m"),
      row(5, "C", "m"),
      row(6, "C"),
      row(7, "D"),
      row(8, "E"),
    ];
    expect(pickDecisions(rows).map((r) => r.id)).toEqual([1, 2, 4, 6, 7]);
  });
});

it("every check label has its words", () => {
  expect(Object.keys(AGENDA_CHECK_WORDS)).toEqual(Object.keys(AGENDA_CHECKS));
});
