import { describe, expect, it, vi } from "vitest";
import { NAME_SCREEN_VERSION, TITLE_UNDER_REVIEW, publicTitleSql } from "../name-screen.js";
import { NameScreenInputError, nameScreenStatus, screenAgendaTitles } from "../name-screen-run.js";
import { migratedD1 } from "./sqlite-d1.js";

// These rules are for the "names" setting, whichever one ships (screen-mode.ts).
vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "names" }));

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
      "Appeal of [name withheld]",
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
    expect(titles()[0]).toBe("Appeal of [name withheld]");
    await screenAgendaTitles(db);
    expect(titles()[1]).toBe("Claim of [name withheld]");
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

it("a row still at names-v3 shows what that screen left until its own pass, and counts as pending", async () => {
  const { db, sqlite, titles } = await seeded();
  sqlite.exec(
    "UPDATE agenda_items SET name_screen = 'names-v3', title_public = '[case title withheld]' WHERE id = 1",
  );
  expect(titles()[0]).toBe("[case title withheld]");
  expect((await nameScreenStatus(db)).pending).toBe(4);
  await screenAgendaTitles(db);
  expect(titles()[0]).toBe("Appeal of [name withheld]");
  expect((await nameScreenStatus(db)).pending).toBe(0);
});
