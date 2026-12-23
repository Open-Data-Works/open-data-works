import { beforeEach, describe, expect, it } from "vitest";
import {
  AGENDA_CHECKS,
  AGENDA_CHECK_WORDS,
  TOWN_AGENDA_ITEMS,
  TOWN_AGENDA_MEETINGS,
  addTakedown,
  governmentAgenda,
  tagAgendaItem,
} from "../index.js";
import { isGoverningBody } from "../governing-name.js";
import { foldMinutesRows, isBareHeading, isRoutineTitle, pickDecisions } from "../town-agenda.js";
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
  run("UPDATE governments SET gov_type = 'municipal'");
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
      items_with_result: 1,
      items_as_of: "2026-11-20",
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
    expect(a.decisions.map((d) => [d.id, d.results])).toEqual([
      [4, [{ outcome: "passed", basis: "motion", action: "Motion to deny" }]],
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
    expect(a.decisions[0]!.same_matter.map((x) => [x.id, x.body, x.results[0]!.action])).toEqual([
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

describe("governmentAgenda, results as the record gives them", () => {
  it("marks a result read from the action's words, so the page never calls it a motion's", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { outcome: "failed", outcome_raw: "action: Denied", action: "Denied" });
    item(2, 1, { action: "Received and filed" });
    const [m] = (await read()).meetings;
    expect(m!.items.map((x) => x.results)).toEqual([
      [{ outcome: "failed", basis: "action", action: "Denied" }],
      [{ outcome: null, basis: null, action: "Received and filed" }],
    ]);
  });

  it("joins a matter's minutes rows to its agenda row: one item, every distinct result", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { sequence: 1, matter_id: "7", item_number: "H.1" });
    item(2, 1, { sequence: 2, matter_id: "8" });
    item(3, 1, { matter_id: "7", outcome: "passed", action: "amended" });
    item(4, 1, { matter_id: "7", outcome: "passed", action: "adopted" });
    item(5, 1, { matter_id: "7", outcome: "passed", action: "adopted" });
    const a = await read();
    expect(a.meetings[0]).toMatchObject({ items_total: 2, items_with_result: 1 });
    expect(a.meetings[0]!.items.map((x) => [x.id, x.results.map((y) => y.action)])).toEqual([
      [1, ["amended", "adopted"]],
      [2, []],
    ]);
    // The decision is the same item, and is not "another meeting" of itself.
    expect(a.decisions).toHaveLength(1);
    expect(a.decisions[0]).toMatchObject({ id: 1, number: "H.1", same_matter_total: 0 });
  });

  it("says a matter's later meeting is still ahead, and counts the ones not listed", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { matter_id: "7", outcome: "passed", action: "first reading" });
    meeting(2, "2026-12-08");
    item(2, 2, { matter_id: "7" });
    for (let i = 3; i <= 14; i++) {
      meeting(i, `2025-01-${10 + i}`);
      item(i, i, { matter_id: "7" });
    }
    const [d] = (await read()).decisions;
    expect(d!.same_matter[0]).toMatchObject({ id: 2, upcoming: true, results: [] });
    expect(d!.same_matter).toHaveLength(10);
    expect(d!.same_matter_total).toBe(13);
  });

  it("never folds the same matter id of another of the town's own sites", async () => {
    run(`INSERT INTO meeting_sources (id, government_id, website_candidate_id, essential_location_id,
           platform, tenant, portal_url, status, created_at)
         VALUES (2, '1', 11, 101, 'legistar', 'port', 'https://p.example/', 'active', 'x')`);
    meeting(1, "2026-11-01");
    meeting(2, "2026-11-02", "Port Board");
    run("UPDATE meetings SET meeting_source_id = 2 WHERE id = 2");
    item(1, 1, { matter_id: "7", outcome: "passed" });
    item(2, 2, { matter_id: "7", outcome: "passed" });
    const a = await read();
    expect(a.decisions.map((d) => [d.id, d.same_matter_total])).toEqual([
      [2, 0],
      [1, 0],
    ]);
  });
});

describe("governmentAgenda, which vote is the latest", () => {
  it("finds a matter's newest vote past the items read from its meeting", async () => {
    meeting(1, "2026-10-01", "Finance Committee");
    item(1, 1, { matter_id: "900", outcome: "passed", action: "recommended" });
    meeting(2, "2026-11-01");
    for (let i = 1; i <= 30; i++)
      item(100 + i, 2, { sequence: i, matter_id: `m${i}`, outcome: "passed" });
    item(200, 2, { sequence: 31, matter_id: "900", outcome: "failed" });
    const a = await read();
    expect(a.decisions.map((d) => d.id)).not.toContain(1);
  });

  it("orders two meetings of one day by their time", async () => {
    meeting(1, "2026-11-01", "City Council");
    meeting(2, "2026-11-01", "Finance Committee");
    run("UPDATE meetings SET meeting_time = CASE id WHEN 1 THEN '19:00' ELSE '09:00' END");
    item(1, 1, { matter_id: "900", outcome: "passed" });
    item(2, 2, { matter_id: "900", outcome: "passed" });
    expect((await read()).decisions.map((d) => d.id)).toEqual([1]);
  });

  it("gives a result we worked out from the votes as unclear, and never as a decision", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { outcome: "passed", outcome_raw: "passFail=-1", action: "Approve" });
    const a = await read();
    expect(a.decisions).toEqual([]);
    expect(a.meetings[0]!.items[0]!.results).toEqual([
      { outcome: "other", basis: "motion", action: "Approve" },
    ]);
  });

  it("gives an action once when only one of a matter's rows has the motion's result", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, {
      sequence: 1,
      matter_id: "7",
      action: "Denied",
      outcome: "failed",
      outcome_raw: "action: Denied",
    });
    item(2, 1, { matter_id: "7", action: "Denied", outcome: "passed" });
    expect((await read()).meetings[0]!.items.map((x) => x.results)).toEqual([
      [{ outcome: "passed", basis: "motion", action: "Denied" }],
    ]);
  });
});

describe("governmentAgenda, what counts as a decision", () => {
  const decided = async (v: Record<string, unknown>) => {
    meeting(1, "2026-11-01");
    item(1, 1, v);
    const a = await read();
    return [a.decisions.length, a.meetings[0]!.items[0]!.results[0]!.outcome];
  };

  it.each<[string, string, string, number, string]>([
    ["passed", "", "Referred to Finance Committee", 0, "passed"],
    ["passed", "", "Motion to table", 0, "passed"],
    ["passed", "", "Failed", 0, "other"],
    ["failed", "", "Denied", 0, "other"],
    ["passed", "", "Motion to deny", 1, "passed"],
    ["failed", "action: Denied", "Denied", 1, "failed"],
  ])("%s (%s) with %s", async (outcome, outcome_raw, action, n, shown) => {
    expect(await decided({ outcome, outcome_raw, action })).toEqual([n, shown]);
  });

  it("does not let an older vote stand for one put off or left unclear later", async () => {
    meeting(1, "2026-10-01", "Finance Committee");
    meeting(2, "2026-11-01");
    for (const [i, action, outcome] of [
      [1, "Referred", "passed"],
      [2, "Adopted", "other"],
    ] as const) {
      item(i, 1, { matter_id: `m${i}`, outcome: "passed", action: "Recommended for approval" });
      item(10 + i, 2, { matter_id: `m${i}`, outcome, action });
    }
    expect((await read()).decisions).toEqual([]);
  });

  it("does not let an older vote stand for a later withdrawal with no result of its own", async () => {
    meeting(1, "2026-10-01");
    meeting(2, "2026-11-01");
    item(1, 1, { matter_id: "5", outcome: "passed", action: "Adopted" });
    item(2, 2, { matter_id: "5", action: "Withdrawn" });
    expect((await read()).decisions).toEqual([]);
  });

  it("finds a decision after more referrals than it reads per meeting", async () => {
    meeting(1, "2026-11-01");
    for (let i = 1; i <= 25; i++)
      item(i, 1, { sequence: i, outcome: "passed", action: "Referred to Finance Committee" });
    item(26, 1, { sequence: 26, title: "Ordinance 9", outcome: "passed", action: "Adopted" });
    expect((await read()).decisions.map((d) => d.title)).toEqual(["Ordinance 9"]);
  });

  it("gives the start time of a decision and of the same matter's other meetings", async () => {
    meeting(1, "2026-10-01");
    meeting(2, "2026-11-01");
    run("UPDATE meetings SET meeting_time = '19:00'");
    for (const m of [1, 2]) item(m, m, { matter_id: "5", outcome: "passed", action: "Adopted" });
    const [d] = (await read()).decisions;
    expect([d!.time, d!.same_matter[0]!.time]).toEqual(["19:00", "19:00"]);
  });

  it("keeps an item decided after a vote on its amendment at the same meeting", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { sequence: 1, matter_id: "7", outcome: "passed", action: "Amended" });
    item(2, 1, { matter_id: "7", outcome: "passed", action: "Adopted" });
    expect((await read()).decisions.map((d) => d.results.map((r) => r.action))).toEqual([
      ["Amended", "Adopted"],
    ]);
  });

  it("keeps business our tagger calls procedural for one word, and leaves out what it is right on", async () => {
    meeting(1, "2026-11-01");
    const titles = [
      "Ordinance 14 setting rules for public comment",
      "Approve a contract to record meeting minutes for 2027",
      "Approve limiting public comment to three minutes",
      "Motion to spread on the Minutes the Data Systems contract",
      "Waterways Grant Agreement - Roll Call Vote",
      "Regular Finance and Budget Committee Minutes",
      "Closed session to discuss the purchase of real estate",
      "2027 Meeting Schedule",
      "A Resolution of the City Commission approving the special City Commission meeting minutes of June 3, 2026",
      "Resolution relating to the June 4, 2026, meeting minutes",
      "Resolution approving the 2027 City Plan Commission meeting dates.",
      "Resolution Certifying Closed Session",
      "Approval of the Action Letter for the July 16, 2026 Rules Committee meeting minutes",
    ];
    titles.forEach((title, i) => {
      const { itemType } = tagAgendaItem(title, null);
      expect(itemType, title).toBe("procedural");
      item(i + 1, 1, { sequence: i, title, item_type: itemType, outcome: "passed" });
    });
    expect((await read()).decisions.map((d) => d.title)).toEqual(titles.slice(0, 5));
  });
});

describe("isRoutineTitle, for an item tagged procedural", () => {
  it.each([
    "Action to approve the agenda.",
    "Approval of General Agenda (Corrections or Additions)",
    "Approval to amend the agenda to include a donation and travel for the Police Department",
    "Approval of Public Hearing Minutes",
    "Approve the Public Hearing minutes of June 3, 2026",
    "Approve Ordinance Committee meeting minutes",
    "Policy Committee Minutes",
    "Resolution to approve the minutes of the June 3, 2026 meeting",
    "Resolution - Approval of Minutes",
    "Resolution to go into Executive Session",
    "Resolution to enter into Closed Session",
    "Resolution to Convene in Closed Session",
    "Motion to authorize closed session",
    "Resolution to Adjourn",
    "Resolution establishing the 2027 annual meeting schedule",
    "Council to approve the 2027 Council meeting calendar.",
    "Call to Order - Roll Call",
    "Roll Call",
  ])("routine: %s", (title) => {
    expect(isRoutineTitle(title, true)).toBe(true);
  });

  it.each([
    "Rezoning of 12 Main Street - Roll Call Vote",
    "Adopt the 2027 budget (Roll Call Vote)",
    "Approve an agreement for agenda management software",
    "Ordinance amending the policy on public comment",
  ])("real business: %s", (title) => {
    expect(isRoutineTitle(title, true)).toBe(false);
  });

  it("reads a long list of dates quickly", () => {
    const dates = Array.from({ length: 60 }, (_, i) => `January ${(i % 28) + 1}, 2027`).join(", ");
    const start = performance.now();
    isRoutineTitle(`Resolution establishing ${dates} as holidays`, true);
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe("governmentAgenda, which meetings", () => {
  it("lists two sessions of one day, and an empty twin hides neither", async () => {
    meeting(1, "2026-11-01");
    meeting(2, "2026-11-01");
    meeting(3, "2026-11-01");
    item(2, 2);
    item(3, 3);
    expect((await read()).meetings.map((m) => m.items[0]!.id)).toEqual([3, 2]);
  });

  it("lists at most the two soonest meetings ahead, then held ones", async () => {
    for (let i = 1; i <= 6; i++) {
      meeting(i, `2026-12-0${i + 1}`);
      item(i, i);
    }
    meeting(7, "2026-11-01");
    item(7, 7);
    expect((await read()).meetings.map((m) => m.date)).toEqual([
      "2026-12-03",
      "2026-12-02",
      "2026-11-01",
    ]);
  });

  it("a long consent agenda does not crowd out the other bodies' decisions", async () => {
    meeting(1, "2026-11-09");
    for (let i = 1; i <= 320; i++) item(i, 1, { sequence: i, outcome: "passed" });
    for (let i = 2; i <= 4; i++) {
      meeting(i, `2026-11-0${i}`, `Board ${i}`);
      item(1000 + i, i, { outcome: "passed" });
    }
    expect((await read()).decisions.map((d) => d.id)).toEqual([1, 2, 3, 4, 5]);
    // With no governing body we can name, every body has the same share.
    run("UPDATE meetings SET body = 'Port Authority' WHERE id = 1");
    const a = await read();
    expect(a.decisions.map((d) => d.id)).toEqual([1, 2, 1004, 1003, 1002]);
    expect(a.decisions_governing).toBeNull();
  });

  it("keeps places for the council's newest, even behind a month of committee meetings", async () => {
    meeting(1, "2026-10-01", "City Council Special Meeting");
    for (let i = 1; i <= 4; i++) item(i, 1, { sequence: i, outcome: "passed" });
    for (let i = 2; i <= 45; i++) {
      meeting(i, `2026-11-${String(1 + (i % 28)).padStart(2, "0")}`, `Committee ${i % 5}`);
      item(1000 + i, i, { outcome: "passed" });
    }
    const a = await read();
    expect(a.decisions.slice(2).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(a.decisions.slice(0, 2).every((d) => d.body.startsWith("Committee"))).toBe(true);
    expect([a.decisions_governing, a.decisions_per_body]).toEqual([3, 2]);
  });

  /** Newer committee meetings, enough to push meeting ids under 100 out of the newest 30. */
  const committees = () => {
    for (let i = 0; i < 40; i++) {
      meeting(200 + i, `2026-11-${String(1 + (i % 28)).padStart(2, "0")}`, "Parks Committee");
      item(2000 + i, 200 + i, {});
    }
  };

  it("an old council vote gives way to a later meeting between it and the newest 30", async () => {
    committees();
    meeting(1, "2026-10-01");
    item(1, 1, { matter_id: "m1", outcome: "passed", action: "Approved" });
    item(2, 1, { matter_id: "m2", outcome: "passed", action: "Approved" });
    meeting(2, "2026-10-06", "Finance Committee");
    item(3, 2, { matter_id: "m1", outcome: "passed", action: "Referred to Staff" });
    expect((await read()).decisions.map((d) => d.id)).toEqual([2]);
  });

  it("council meetings without results do not use up its places", async () => {
    committees();
    meeting(1, "2026-10-01");
    item(1, 1, { outcome: "passed" });
    for (let i = 2; i <= 12; i++) {
      meeting(i, `2026-10-${String(i).padStart(2, "0")}`, "City Council Work Session");
      item(i, i);
    }
    expect((await read()).decisions.map((d) => d.id)).toEqual([1]);
  });

  it.each([
    "Lay over",
    "Removed from agenda",
    "No action taken",
    "Take no action",
    "Remanded to committee",
    "Recommitted",
    "Carried over",
    "Off calendar",
    "Sent back to staff",
    "Assigned to committee",
    "Accepted to the agenda and assigned",
    "Full cycle deferral",
    "Withdrew",
    "Indefinite postponement",
    "Laid on the table",
  ])("a later put-off with no motion result cancels the older vote: %s", async (action) => {
    meeting(1, "2026-11-10");
    item(1, 1, { matter_id: "m", outcome: "passed", action: "Approved" });
    meeting(2, "2026-11-20");
    item(2, 2, { matter_id: "m", action });
    expect((await read()).decisions).toEqual([]);
  });

  it("leaves a bare heading out of the decisions, and in its meeting", async () => {
    meeting(1, "2026-11-01");
    item(1, 1, { title: "Bills & Claims", outcome: "passed" });
    item(2, 1, { title: "Sign Ordinance 12", outcome: "passed" });
    item(3, 1, { title: "Closing remarks", outcome: "passed", action: "Motion to Adjourn" });
    const a = await read();
    expect(a.decisions.map((d) => d.id)).toEqual([2]);
    expect(a.meetings[0]!.items).toHaveLength(3);
  });

  it("drops a link that holds an email or a token, and keeps the platform's page apart", async () => {
    meeting(1, "2026-11-01");
    item(1, 1);
    run(`UPDATE meetings SET agenda_url = 'https://m.example/a?token=aaaaaaaaaaaaaaaaaaaaaa',
           detail_url = 'https://m.example/meeting/1' WHERE id = 1`);
    expect((await read()).meetings[0]).toMatchObject({
      agenda_url: null,
      page_url: "https://m.example/meeting/1",
    });
  });
});

describe("pickDecisions", () => {
  const row = (id: number, body: string, matter_id: string | null = null, governing = false) => ({
    id,
    body,
    matter_id,
    source_id: 1,
    governing,
  });
  const ids = (rows: ReturnType<typeof row>[]) => pickDecisions(rows).picked.map((r) => r.id);

  it("takes at most two per body, one per matter and five in all", () => {
    expect(
      ids([
        row(1, "A"),
        row(2, "a"), // the same body, spelled otherwise
        row(3, "A"),
        row(4, "B", "m"),
        row(5, "C", "m"),
        row(6, "C"),
        row(7, "D"),
        row(8, "E"),
      ]),
    ).toEqual([1, 2, 4, 6, 7]);
  });

  it("never lets an older vote stand for a newer one the body's share left out", () => {
    expect(
      ids([
        row(1, "Council"),
        row(2, "Council"),
        row(3, "Council", "m"),
        row(4, "Finance", "m"),
        row(5, "Parks"),
      ]),
    ).toEqual([1, 2, 5]);
  });

  it("counts bodies after an older vote on the same matter is left out", () => {
    const rows = [1, 2, 3].map((i) => row(i, "Council", `m${i}`));
    expect(pickDecisions([...rows, row(4, "Finance", "m1")])).toEqual({
      picked: rows,
      perBody: null,
      governing: null,
    });
  });

  it("gives the governing body its three newest, the rest by date, two at most from another", () => {
    const council = (id: number) => row(id, `City Council ${id}`, null, true);
    const rows = [row(1, "A"), row(2, "A"), row(3, "A"), row(4, "B"), row(5, "C")];
    expect(ids([...rows, council(6), council(7), council(8), council(9)])).toEqual([1, 2, 6, 7, 8]);
    expect(ids([...rows, council(6)])).toEqual([1, 2, 4, 5, 6]);
    expect(ids([...rows.slice(0, 3), council(6), council(7), council(8), council(9)])).toEqual([
      1, 2, 6, 7, 8,
    ]);
    expect(ids([council(1), council(2), council(3), council(4), row(5, "A"), council(6)])).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it("has no share when only one body decides", () => {
    expect(ids([1, 2, 3, 4, 5, 6].map((i) => row(i, "Commissioners Court")))).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });
});

it("foldMinutesRows keeps a minutes row that has no agenda row, and every placed row", () => {
  const row = (id: number, matter_id: string | null, sequence: number | null) => ({
    id,
    matter_id,
    sequence,
  });
  const rows = [row(1, "a", 1), row(2, "a", 2), row(3, null, 3), row(4, "a", null)];
  rows.push(row(5, "b", null), row(6, null, null), row(7, "b", null));
  expect(foldMinutesRows(rows).map((g) => g.map((r) => r.id))).toEqual([
    [1, 4],
    [2],
    [3],
    [5, 7],
    [6],
  ]);
});

it("isRoutineTitle knows the acts every meeting has, and nothing with substance", () => {
  for (const t of [
    "ADJOURNMENT",
    "Adjournment (5:35 p.m.)",
    "Motion to adjourn",
    "Approval of the November 2, 2026 P&Z meeting",
    "Approval of the October 5th, 2026 meeting",
    "Approve the November 3, 2026 minutes",
    "Discussion and approval of today’s Agenda",
    "Motion to approve the agenda",
    "Approve the minutes of the previous meeting",
    "Approve the agenda as amended",
    "Approve the November 3, 2026 agenda",
    "Approve the 10/05/2026 regular meeting",
    "Approve the Special Called Meeting - October 5, 2026",
    "Approve consent agenda items A-F",
    "Adjournment to December 8, 2026",
    "Meeting Adjournment",
    "Approve Consent Agenda Items 1-9",
    "Consider approval of the October 5, 2026 regular meeting",
    "Approve Regular Meeting of October 5, 2026",
  ])
    expect(isRoutineTitle(t), t).toBe(true);
  for (const t of [
    "Adjourned hearing from October 5: rezoning of 1 Elm Street",
    "Approval of the 2027 Budget",
    "Approve $5,000 sponsorship of the May 12 League of Cities meeting",
    "Approve street closure on July 4 for the fire department's annual meeting",
    "Approve cancellation of the December 22, 2026 City Council meeting",
    "Approve moving the May 5 Planning Commission meeting",
    "Approve limiting public comment to three minutes",
    "Approve resolution limiting speakers to three (3) minutes",
    "Approve agreement for transcription of Council minutes",
    "Approve a grant for the annual community meeting",
    "Approve a contract to record meeting minutes for 2027",
    "Resolution consenting to the assignment of the agreement",
  ])
    expect(isRoutineTitle(t), t).toBe(false);
});

it("every check label has its words", () => {
  expect(Object.keys(AGENDA_CHECK_WORDS)).toEqual(Object.keys(AGENDA_CHECKS));
});

describe("isBareHeading", () => {
  it.each([
    "Bills & Claims",
    "Other – Consent",
    "Monthly Bills",
    "CONSENT AGENDA:",
    "Treasurer's Report",
    "May 21, 2026",
    "B. New Business",
    "Board / Staff Comments / Adjournment",
  ])("bare: %s", (t) => expect(isBareHeading(t)).toBe(true));
  it.each([
    "Resolution 26-104",
    "Resolution 10-26-12",
    "Resolution #26-11-104",
    "Ordinance No. 12-10-2024",
    "Approve Resolution 9.12.2025",
    "Ordinance on Payroll",
    "Ordinance A",
    "Appointments to City Commission",
    "Claims in the amount of $214,147.13",
    "Election of Chair",
    "Approve Budget",
    "Rezoning",
    "Arbor Day Proclamation",
  ])("says something: %s", (t) => expect(isBareHeading(t)).toBe(false));
});

describe("isGoverningBody", () => {
  it.each([
    ["CITY COUNCIL OF THE CITY OF NAPA", "municipal", "CITY OF NAPA"],
    ["City Council Meeting - Second Tuesday - Work Session", "municipal", "CITY OF ONE"],
    ["City Council - Successor Agency - Housing Authority", "municipal", "CITY OF ONE"],
    ["President and Board of Trustees", "municipal", "VILLAGE OF ONE"],
    ["Board of Mayor and Alderman", "municipal", "TOWN OF ONE"],
    ["City Council Legislative Session", "municipal", "CITY OF ONE"],
    [
      "Special Limestone County Commissioners' Court Meeting 6-1-26",
      "county",
      "COUNTY OF LIMESTONE",
    ],
    ["Commissioner Court Meeting Special Session", "county", "COUNTY OF ONE"],
    ["Board of Sumter County Commissioners", "county", "COUNTY OF SUMTER"],
    ["Regular Meeting of the Board of Supervisors", "county", "COUNTY OF ONE"],
    ["BOCC Regular Meeting", "county", "COUNTY OF COBB"],
    ["Metropolitan King County Council", "county", "COUNTY OF KING"],
    ["City-County Council", "municipal", "CITY OF ONE"],
    ["Commission Meeting", "municipal", "CITY OF ONE"],
    ["Honorable Mayor and City Council", "municipal", "CITY OF ONE"],
    ["City Council, Successor Agency, Housing Authority", "municipal", "CITY OF ONE"],
    ["City Council and Redevelopment Agency", "municipal", "CITY OF ONE"],
    ["City Council - Notice of Potential Quorum", "municipal", "CITY OF ONE"],
    ["Town Council/Board of Trustees", "municipal", "TOWN OF ONE"],
    ["Selectmen's Meeting", "township", "TOWN OF ONE"],
    ["Mayor and Township Committee", "township", "TOWNSHIP OF ONE"],
    ["Town Board", "township", "TOWN OF ONE"],
    ["Select Board", "township", "TOWN OF ONE"],
    ["Township Committee", "township", "TOWNSHIP OF ONE"],
  ])("yes: %s", (body, type, place) => expect(isGoverningBody(body, type, place)).toBe(true));
  it.each([
    ["City Council - Finance Committee", "municipal"],
    ["City Council Rules Committee", "municipal"],
    ["City Council - Finance", "municipal"],
    ["City Council - Public Safety", "municipal"],
    ["Board of Trustees - Police Pension Fund", "municipal"],
    ["Board of Trustees - Library Meeting", "municipal"],
    ["Board of Commissioners: Water & Light", "municipal"],
    ["Board - Zoning Appeals", "township"],
    ["Board: Planning Commission", "township"],
    ["County Board - Health", "county"],
    ["Youth Council", "municipal"],
    ["Board of Fire and Police Commissioners", "municipal"],
    ["Library Board of Trustees", "municipal"],
    ["Planning Commission", "county"],
    ["Board of Supervisors of the Water Resources Agency", "county"],
    ["Executive Board", "township"],
    ["Budget Board Meeting", "township"],
    ["Zoning Board", "township"],
    ["Meeting", "township"],
    ["City Council", "special district"],
  ])("no: %s", (body, type) => expect(isGoverningBody(body, type, "CITY OF ONE")).toBe(false));
});
