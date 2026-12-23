import { describe, expect, it } from "vitest";
import { NAME_SCREEN_VERSION, TITLE_UNDER_REVIEW, publicTitleSql } from "../name-screen.js";
import { CASE_TITLE_WITHHELD } from "../case-screen.js";
import { isTitleHidden } from "../public-title.js";
import {
  NameScreenInputError,
  clearMeetingScreens,
  nameScreenStatus,
  rescreenMeetings,
  screenAgendaTitles,
} from "../name-screen-run.js";
import { migratedD1 } from "./sqlite-d1.js";

async function seeded() {
  const { db, sqlite } = await migratedD1();
  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
    VALUES (1, 's', 'u', 'k', 'h', 1, 'x')`);
  const item = (id: number, gov: string, title: string) =>
    sqlite.exec(`INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id,
      title, snapshot_id, first_seen_at, updated_at)
      VALUES (${id}, 1, '${gov}', 'legistar', 'v${id}', '${title}', 1, 'x', 'x')`);
  item(1, "g1", "Appeal of Gerald Voss");
  item(2, "g1", "Approve the minutes");
  item(3, "g1", "Proclamation honoring Hollis Brantley");
  item(4, "g2", "Proclamation honoring Hollis Brantley");
  sqlite.exec(`INSERT INTO officials (id, government_id, display_name, name_key, status, created_at,
    updated_at) VALUES (1, 'g1', 'Hollis Brantley', 'hollis brantley', 'observed', 'x', 'x')`);
  const titles = (alias = "i") =>
    (
      sqlite
        .prepare(`SELECT i.id, ${publicTitleSql(alias)} t FROM agenda_items i ORDER BY i.id`)
        .all() as { id: number; t: string }[]
    ).map((r) => r.t);
  return { db, sqlite, titles };
}

describe("screenAgendaTitles", () => {
  it("fails closed until screened, then publishes masked titles", async () => {
    const { db, titles } = await seeded();
    expect(titles()).toEqual(Array(4).fill(TITLE_UNDER_REVIEW));
    const run = await screenAgendaTitles(db);
    expect(run).toMatchObject({ screened: 4, flagged: 2, skipped: 0, nextAfterId: null });
    // g1's official is public; the same name at g2 (no such official) is masked.
    expect(titles()).toEqual([
      "[case title withheld]",
      "Approve the minutes",
      "Proclamation honoring Hollis Brantley",
      "Proclamation honoring [name withheld]",
    ]);
  });

  it("is idempotent and resumable", async () => {
    const { db } = await seeded();
    const a = await screenAgendaTitles(db, { limit: 3 });
    expect(a.screened).toBe(3);
    expect(a.nextAfterId).toBe(3);
    const b = await screenAgendaTitles(db, { afterId: a.nextAfterId ?? 0, limit: 3 });
    expect(b.screened).toBe(1);
    expect(b.nextAfterId).toBeNull();
    expect((await screenAgendaTitles(db)).screened).toBe(0);
    expect(await nameScreenStatus(db)).toMatchObject({
      version: NAME_SCREEN_VERSION,
      items: 4,
      current: 4,
      pending: 0,
      masked: 2,
    });
  });

  it("a dry run writes nothing", async () => {
    const { db, titles } = await seeded();
    const run = await screenAgendaTitles(db, { dryRun: true });
    expect(run.flagged).toBe(2);
    expect(titles()).toEqual(Array(4).fill(TITLE_UNDER_REVIEW));
  });

  it("a changed title clears its screen (the loader re-read case) and never shows raw", async () => {
    const { db, sqlite, titles } = await seeded();
    await screenAgendaTitles(db);
    sqlite.exec("UPDATE agenda_items SET title = 'Claim of Marlene Tiptree' WHERE id = 2");
    expect(titles()[1]).toBe(TITLE_UNDER_REVIEW);
    // Re-writing the same title does not clear a screen.
    sqlite.exec("UPDATE agenda_items SET title = title WHERE id = 1");
    expect(titles()[0]).toBe("[case title withheld]");
    await screenAgendaTitles(db);
    expect(titles()[1]).toBe("[case title withheld]");
  });

  it("keeps the original title in agenda_items.title", async () => {
    const { db, sqlite } = await seeded();
    await screenAgendaTitles(db);
    const r = sqlite.prepare("SELECT title FROM agenda_items WHERE id = 1").get();
    expect(r?.["title"]).toBe("Appeal of Gerald Voss");
  });

  it.each([{ afterId: -1 }, { limit: 0 }, { limit: 501 }, { limit: 1.5 }])(
    "refuses %j",
    async (o) => {
      const { db } = await seeded();
      await expect(screenAgendaTitles(db, o)).rejects.toBeInstanceOf(NameScreenInputError);
    },
  );
});

describe("the case rule on stored rows (invented names only)", () => {
  /** Two meetings: 1 a council, 2 a code board. Items 1 and 5 sit on them in turn. */
  async function withMeetings() {
    const s = await seeded();
    s.sqlite.exec(`INSERT INTO meetings (id, meeting_source_id, government_id, platform,
        vendor_event_id, body, title, meeting_date, snapshot_id, first_seen_at, updated_at) VALUES
        (1, 1, 'g1', 'legistar', 'e1', 'City Council', NULL, '2026-10-01', 1, 'x', 'x'),
        (2, 1, 'g1', 'legistar', 'e2', 'Code Enforcement Board', NULL, '2026-10-01', 1, 'x', 'x')`);
    const add = (id: number, meeting: number, title: string, section: string | null = null) =>
      void s.sqlite
        .prepare(
          `INSERT INTO agenda_items (id, meeting_id, government_id, platform, vendor_item_id,
             title, section, snapshot_id, first_seen_at, updated_at)
           VALUES (?, ?, 'g1', 'legistar', ?, ?, ?, 1, 'x', 'x')`,
        )
        .all(id, meeting, `v${id}`, title, section);
    const title = (id: number) => {
      const r = s.sqlite
        .prepare(`SELECT ${publicTitleSql("i")} t FROM agenda_items i WHERE id = ?`)
        .get(id) as { t: string };
      return r.t;
    };
    return { ...s, add, title };
  }

  it("withholds by body and by section, and counts by class", async () => {
    const { db, add, title } = await withMeetings();
    add(10, 2, "Quillon Frayne, 12 Elm St");
    add(11, 2, "Approval of Minutes.");
    add(12, 1, "Quillon Frayne, 12 Elm St", "Code Violations");
    add(13, 1, "Approve the paving contract", "New Business");
    const run = await screenAgendaTitles(db);
    expect(run.withheld).toEqual({ case: 2, private: 0, applicant: 1 });
    expect([10, 11, 12, 13].map(title)).toEqual([
      CASE_TITLE_WITHHELD,
      "Approval of Minutes.",
      CASE_TITLE_WITHHELD,
      "Approve the paving contract",
    ]);
  });

  it("holds before the backfill: a names-v2 row of a case body never shows its old title", async () => {
    const { db, sqlite, add, title } = await withMeetings();
    add(10, 2, "Quillon Frayne, 12 Elm St");
    add(11, 1, "Approve the paving contract");
    add(12, 2, "Adjournment");
    sqlite.exec("UPDATE agenda_items SET name_screen = 'names-v2'");
    expect(title(10)).toBe(CASE_TITLE_WITHHELD);
    expect(title(11)).toBe("Approve the paving contract"); // the site does not go blank
    expect(title(12)).toBe("Adjournment");
    expect((await nameScreenStatus(db)).pending).toBe(7); // and the export still waits
    sqlite.exec("UPDATE agenda_items SET name_screen = 'names-v1'");
    expect(title(11)).toBe(TITLE_UNDER_REVIEW);
  });

  it("a renamed meeting's items are screened again, both ways", async () => {
    const { db, sqlite, add, title } = await withMeetings();
    add(10, 1, "Quillon Frayne, 12 Elm St");
    await screenAgendaTitles(db);
    expect(title(10)).toBe("Quillon Frayne, 12 Elm St");
    sqlite.exec("UPDATE meetings SET body = 'Special Magistrate' WHERE id = 1");
    expect(title(10)).toBe(CASE_TITLE_WITHHELD); // at once, by the read
    expect(await rescreenMeetings(db, [1])).toBe(5);
    expect(sqlite.prepare("SELECT title_public t FROM agenda_items WHERE id = 10").get()).toEqual({
      t: CASE_TITLE_WITHHELD,
    });
    sqlite.exec("UPDATE meetings SET body = 'Park Board' WHERE id = 1");
    await rescreenMeetings(db, [1]);
    expect(title(2)).toBe("Approve the minutes");
    expect(await rescreenMeetings(db, [])).toBe(0);
  });

  it("a cleared meeting counts as pending until it is screened again", async () => {
    const { db, add, title } = await withMeetings();
    add(10, 1, "Approve the paving contract");
    await screenAgendaTitles(db);
    await clearMeetingScreens(db, [1]);
    expect(title(10)).toBe(TITLE_UNDER_REVIEW);
    expect((await nameScreenStatus(db)).pending).toBeGreaterThan(0);
    await screenAgendaTitles(db);
    expect((await nameScreenStatus(db)).pending).toBe(0);
  });

  it("a row whose section changed mid-pass keeps its cleared screen", async () => {
    const { db, sqlite, add, title } = await withMeetings();
    add(10, 1, "Quillon Frayne, 12 Elm St", "New Business");
    const batch = db.batch.bind(db);
    db.batch = (s: D1PreparedStatement[]) => {
      sqlite.exec("UPDATE agenda_items SET section = 'Code Violations' WHERE id = 10");
      return batch(s);
    };
    expect((await screenAgendaTitles(db)).skipped).toBe(1);
    expect(title(10)).toBe(TITLE_UNDER_REVIEW);
  });
});

it("a title withheld by hand as possibly private hides the item's other text too", () => {
  expect(isTitleHidden("[title withheld: may name a private person]")).toBe(true);
  expect(isTitleHidden(CASE_TITLE_WITHHELD)).toBe(true);
  expect(isTitleHidden("Approve the minutes")).toBe(false);
});
