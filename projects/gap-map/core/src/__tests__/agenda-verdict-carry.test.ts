// A cross-check verdict over a reshape (agenda-verdict-carry.ts), on the real migrations.
import { describe, expect, it } from "vitest";
import {
  AGENDA_CROSSCHECK_FLOW,
  agendaCheckSql,
  listCrosscheckMeetings,
  treeKeySql,
} from "../agenda-crosscheck.js";
import { carryVerdict, currentVerdict } from "../agenda-verdict-carry.js";
import { parseCivicClerkAgenda, reshapeAgendaItems } from "../agenda-items.js";
import { passGate, reshapeGateOf } from "../reshape-gate.js";
import { agendaItemReceipt } from "../trust.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const CHECKED = "2026-12-20T10:00:00.000Z";
const NOW = new Date("2026-12-24T07:00:00.000Z");
const URL_ = "https://example.org/agenda.pdf";

const row = (id: number, number: string, name: string, over: object = {}) => ({
  id,
  sortOrder: id,
  agendaObjectItemOutlineNumber: number,
  agendaObjectItemNumber: "",
  agendaObjectItemName: name,
  isSection: 0,
  childItems: [],
  ...over,
});
/** Two sections of two items each. */
const ANSWER = JSON.stringify({
  items: [
    row(1, "1.", "Reports", {
      isSection: 1,
      childItems: [
        row(2, "A.", "Budget report", {
          attachmentsList: [{ id: 9, fileName: "Report", isPublished: true }],
        }),
        row(3, "B.", "Street report"),
      ],
    }),
    row(4, "2.", "New Business", {
      isSection: 1,
      childItems: [row(5, "A.", "Paving contract"), row(6, "B.", "Park lease")],
    }),
  ],
});

/** Meeting 1 with today's parse of ANSWER stored, but its last item first, and a verdict on it. */
async function checked(
  over: { status?: string; detail?: object; before?: (run: Run) => void } = {},
) {
  const { db, sqlite } = await migratedD1();
  const run: Run = (sql, ...p) => sqlite.prepare(sql).all(...(p as string[])) as never;
  seedGovernments(sqlite, [{ id: "1", name: "Town of Example", state: "CO", status: "found" }]);
  run(`INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
       VALUES (11, '1', 'https://example.org/', 'manual', '2026-10-01', 'accepted')`);
  run(`INSERT INTO meeting_sources (id, government_id, website_candidate_id, platform, tenant,
                                    portal_url, status, created_at)
       VALUES (1, '1', 11, 'civicclerk', 'example', 'https://example.org/p', 'active', 'x')`);
  for (const [id, key] of [
    [101, "answer"],
    [102, "other"],
  ] as const)
    run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (?, 'agenda_items_civicclerk', 'https://example.org/a', ?, ?, 10, '2026-12-01')`,
      id,
      key,
      `sha${id}`,
    );
  run(
    `INSERT INTO meetings (id, meeting_source_id, government_id, platform, vendor_event_id,
                           meeting_date, agenda_url, snapshot_id, first_seen_at, updated_at)
     VALUES (1, 1, '1', 'civicclerk', '9', '2026-10-01', ?, 101, 'x', 'x')`,
    URL_,
  );
  run(`INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       VALUES ('agenda_items_load', 'meeting:1', 'loaded', 'items', '{"snapshotId":101}', '2026-12-01')`);
  const items = parseCivicClerkAgenda(ANSWER).items;
  items.forEach((it, i) =>
    run(
      `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, item_number,
                                 sequence, section, title, snapshot_id, first_seen_at, updated_at)
       VALUES (1, '1', 'civicclerk', ?, ?, ?, ?, ?, 101, '2026-12-01', '2026-12-01')`,
      it.vendorItemId,
      it.itemNumber,
      (i + 1) % items.length, // another order than the agenda's
      it.section,
      it.title,
    ),
  );
  over.before?.(run);
  const key = run<{ k: string }>(`SELECT ${treeKeySql("1")} k`)[0]!.k;
  run(
    `INSERT INTO flow_runs (id, flow, subject_id, status, method, detail, ran_at)
     VALUES (500, ?, 'meeting:1', ?, 'pdf', ?, ?)`,
    AGENDA_CROSSCHECK_FLOW,
    over.status ?? "match",
    JSON.stringify({
      snapshotId: 102,
      url: URL_,
      treeKey: key,
      treeSnapshotId: 101,
      missing: [],
      missingCount: 0,
      ...over.detail,
    }),
    CHECKED,
  );
  // Statements that fail once, as D1 does when it is overloaded.
  const fail: RegExp[] = [];
  const flaky = {
    ...db,
    prepare: (sql: string) => {
      const i = fail.findIndex((re) => re.test(sql));
      if (i >= 0) {
        fail.splice(i, 1);
        throw new Error("D1 DB is overloaded");
      }
      return db.prepare(sql);
    },
    batch: db.batch.bind(db),
  } as D1Database;
  const objects = new Map([["answer", ANSWER]]);
  const r2 = {
    get: (k: string) => {
      const d = objects.get(k);
      return Promise.resolve(d === undefined ? null : { text: () => Promise.resolve(d) });
    },
  } as unknown as R2Bucket;
  const opts = { afterId: 0, limit: 25, platform: "civicclerk" as const };
  const dry = () => reshapeAgendaItems(db, r2, { ...opts, dryRun: true });
  const apply = async (now = NOW) => {
    const mode = { platform: "civicclerk", keepDropped: false };
    const g = reshapeGateOf({
      ...mode,
      complete: true,
      seed: 1,
      rows: (await dry()).sectionChanges,
    });
    const gate = passGate(
      "g",
      { ...g, sample: g.sample.map((x) => ({ ...x, verdict: "right" })) },
      mode,
    );
    if ("problem" in gate) throw new Error(gate.problem);
    return reshapeAgendaItems(flaky, r2, { ...opts, dryRun: false, gate }, now);
  };
  const labels = () =>
    run<{ n: string; c: string }>(
      `SELECT i.vendor_item_id n, ${agendaCheckSql("i")} c FROM agenda_items i
       WHERE i.superseded_at IS NULL ORDER BY i.sequence`,
    );
  const verdicts = () =>
    run<{ id: number; status: string; method: string; ran_at: string; detail: string }>(
      `SELECT id, status, method, ran_at, detail FROM flow_runs WHERE flow = ? ORDER BY id`,
      AGENDA_CROSSCHECK_FLOW,
    ).map((v) => ({ ...v, detail: JSON.parse(v.detail) as Record<string, unknown> }));
  return { db, run, dry, apply, labels, verdicts, fail };
}
type Run = <T = unknown>(sql: string, ...p: unknown[]) => T[];

const only = (fate: string) => ({
  carried: 0,
  items: 0,
  heading: 0,
  answer: 0,
  none: 0,
  [fate]: 1,
});
const pending = async (db: D1Database) =>
  (
    await listCrosscheckMeetings(
      db,
      { afterId: 0, limit: 10, pendingOnly: true, tenant: null },
      NOW,
    )
  ).length;

describe("a verdict over a reshape", () => {
  it("is carried when only the order moved, named and dated as the original check", async () => {
    const t = await checked();
    expect((await t.dry()).verdicts).toEqual(only("carried"));
    expect(t.verdicts()).toHaveLength(1); // a dry run records nothing
    expect((await t.apply()).verdicts).toEqual(only("carried"));

    expect(t.labels()).toEqual(["2", "3", "5", "6"].map((n) => ({ n, c: "matched" })));
    expect(await pending(t.db)).toBe(0);
    const [original, carried] = t.verdicts();
    expect(original).toMatchObject({ id: 500, method: "pdf", ran_at: CHECKED });
    expect(carried).toMatchObject({
      status: "match",
      method: "carried",
      ran_at: NOW.toISOString(),
      detail: { snapshotId: 102, url: URL_, carriedFrom: { runId: 500, checkedAt: CHECKED } },
    });
    // The public receipt dates it by the check that read the PDF.
    const item = t.run<{ id: number }>(`SELECT id FROM agenda_items LIMIT 1`)[0]!.id;
    expect((await agendaItemReceipt(t.db, item))!.crosscheck).toEqual({
      verdict: "match",
      ranAt: CHECKED,
    });
    // Nothing is left to do, so nothing is carried again.
    expect(await t.apply()).toMatchObject({ meetingsChanged: 0 });
    expect(t.verdicts()).toHaveLength(2);
  });

  it("names the original check when it is carried twice", async () => {
    const t = await checked();
    await t.apply();
    t.run(`UPDATE agenda_items SET sequence = 99 WHERE vendor_item_id = '2'`);
    await t.apply(new Date("2026-12-25T07:00:00.000Z"));
    expect(t.verdicts()).toHaveLength(3);
    expect(t.verdicts()[2]!.detail["carriedFrom"]).toEqual({ runId: 500, checkedAt: CHECKED });
  });

  it("keeps a mismatch's misses, item by item", async () => {
    const t = await checked({
      status: "mismatch",
      detail: {
        missing: [{ number: "2.A", title: "Paving contract", reason: "title" }],
        missingCount: 1,
      },
    });
    const before = t.labels().sort((a, b) => (a.n < b.n ? -1 : 1));
    expect(before.map((x) => x.c)).toEqual(["matched", "matched", "not_matched", "matched"]);
    await t.apply();
    expect(t.labels()).toEqual(before);
  });

  it("is carried when an outer section's name was joined in front, not under another heading", async () => {
    const nested = await checked({
      before: (run) =>
        run(`UPDATE agenda_items SET section = 'New Business: Reports'
                            WHERE vendor_item_id = '2'`),
    });
    expect((await nested.apply()).verdicts).toEqual(only("carried"));
    const moved = await checked({
      before: (run) =>
        run(`UPDATE agenda_items SET section = 'New Business'
                            WHERE vendor_item_id = '2'`),
    });
    expect((await moved.dry()).verdicts).toEqual(only("heading"));
    expect((await moved.apply()).verdicts).toEqual(only("heading"));
    expect(new Set(moved.labels().map((x) => x.c))).toEqual(new Set(["not_checked"]));
    expect(await pending(moved.db)).toBe(1);
  });

  it.each<[string, string, Parameters<typeof checked>[0]]>([
    [
      "a number differs",
      "items",
      { before: (run) => run(`UPDATE agenda_items SET item_number = '9' WHERE id = 1`) },
    ],
    [
      "a title differs",
      "items",
      { before: (run) => run(`UPDATE agenda_items SET title = 'Old' WHERE id = 1`) },
    ],
    [
      "an item is listed",
      "items",
      { before: (run) => run(`DELETE FROM agenda_items WHERE vendor_item_id = '3'`) },
    ],
    [
      "an item is dropped",
      "items",
      {
        before: (run) =>
          run(`INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id,
                 title, snapshot_id, first_seen_at, updated_at)
               VALUES (1, '1', 'civicclerk', '4', 'New Business', 101, 'x', '2026-12-01')`),
      },
    ],
    ["the check names no raw answer", "answer", { detail: { treeSnapshotId: null } }],
    ["the check read another raw answer", "answer", { detail: { treeSnapshotId: 102 } }],
    ["the check was for an older tree", "none", { detail: { treeKey: "4:0:old" } }],
    ["the agenda link changed since", "none", { detail: { url: "https://example.org/old.pdf" } }],
  ])("is not carried when %s: the meeting is not_checked", async (_, fate, over) => {
    const t = await checked(over);
    expect((await t.dry()).verdicts).toEqual(only(fate));
    expect((await t.apply()).verdicts).toEqual(only(fate));
    expect(t.verdicts()).toHaveLength(1);
    expect(new Set(t.labels().map((x) => x.c))).toEqual(new Set(["not_checked"]));
    expect(await pending(t.db)).toBe(1);
  });

  it.each<[string, RegExp]>([
    ["before an item was written", /INSERT INTO agenda_items/],
    [
      "after the items were written",
      /INSERT INTO flow_runs\s+\(flow, subject_id, status, method, f/,
    ],
  ])("survives a write that fails %s, once the page is repeated", async (_, statement) => {
    const t = await checked();
    t.fail.push(statement);
    await expect(t.apply()).rejects.toThrow("overloaded");
    await t.apply(new Date("2026-12-24T07:05:00.000Z"));
    expect(t.fail).toEqual([]);
    expect(new Set(t.labels().map((x) => x.c))).toEqual(new Set(["matched"]));
    expect(t.verdicts().at(-1)!.detail["carriedFrom"]).toEqual({ runId: 500, checkedAt: CHECKED });
  });

  it("does not find a failed carry again once an item differs", async () => {
    const t = await checked();
    t.fail.push(/INSERT INTO agenda_items/);
    await expect(t.apply()).rejects.toThrow("overloaded");
    t.run(`UPDATE agenda_items SET title = 'Changed' WHERE vendor_item_id = '2'`);
    const later = new Date("2026-12-24T07:05:00.000Z");
    expect((await t.apply(later)).verdicts).toEqual(only("none"));
    expect(new Set(t.labels().map((x) => x.c))).toEqual(new Set(["not_checked"]));
  });

  it("never goes over a newer verdict", async () => {
    const t = await checked();
    const v = (await currentVerdict(t.db, 1, [], null))!;
    t.run(`INSERT INTO flow_runs (id, flow, subject_id, status, method, detail, ran_at)
           VALUES (501, 'agenda_crosscheck', 'meeting:1', 'template', 'pdf', '{}', 'x')`);
    expect(await carryVerdict(t.db, 1, v, "h", NOW.toISOString())).toBe(false);
    expect(t.verdicts()).toHaveLength(2);
  });

  it("leaves the verdict as it is when only a file is new", async () => {
    const t = await checked({
      before: (run) => run(`UPDATE agenda_items SET sequence = CAST(vendor_item_id AS INTEGER)`),
    });
    await t.apply();
    const n = t.verdicts().length;
    t.run(`DELETE FROM agenda_item_attachments`);
    expect(await t.apply()).toMatchObject({ meetingsChanged: 1, verdicts: only("carried") });
    expect(t.verdicts()).toHaveLength(n);
    expect(new Set(t.labels().map((x) => x.c))).toEqual(new Set(["matched"]));
  });

  it("says why each dropped row is no item", async () => {
    const t = await checked({
      before: (run) => {
        for (const [id, title] of [
          ["4", "New Business"],
          ["6:b", "A line"],
          ["77", "Gone"],
        ])
          run(
            `INSERT INTO agenda_items (meeting_id, government_id, platform, vendor_item_id, title,
                                       snapshot_id, first_seen_at, updated_at)
             VALUES (1, '1', 'civicclerk', ?, ?, 101, 'x', 'x')`,
            id,
            title,
          );
      },
    });
    const dropped = (await t.dry()).sectionChanges.filter((c) => c.kind === "dropped");
    expect(dropped.map((c) => [c.vendorItemId, c.reason, c.title])).toEqual([
      ["4", "heading", "New Business"],
      ["6:b", "folded_line", "A line"],
      ["77", "not_in_answer", "Gone"],
    ]);
  });
});
