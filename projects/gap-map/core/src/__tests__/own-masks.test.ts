// While text shows as published, an export page that holds a mask of ours is refused, unless the
// government printed those words itself.
import { describe, expect, it, vi } from "vitest";
import { defaultReads } from "../nightly-job.js";
import { V1_MEETING_PAGES, v1ExportPage, type V1SqlTableName } from "../release-v1.js";
import { NAME_MASK } from "../name-screen.js";
import type * as NameScreen from "../name-screen.js";
import { TAKEDOWN_MASK } from "../takedowns.js";
import { seeded } from "./export-seed.js";

const screen = vi.hoisted(() => ({ on: false }));
vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "full" }));
// A mistake to catch: something still masks the text.
vi.mock("../name-screen.js", async (original) => {
  const real = await original<typeof NameScreen>();
  const mask = (text: string | null) => (screen.on && text ? `${text} ${real.NAME_MASK}` : text);
  return { ...real, screenPublicText: mask, screenMeetingName: mask };
});

const TABLES: [V1SqlTableName, string, string][] = [
  ["meetings", "title", "meeting_id"],
  ["agenda_items", "action", "item_id"],
  ["agenda_item_votes", "motion", "vote_id"],
  ["meeting_documents", "label", "document_id"],
  ["agenda_item_attachments", "label", "attachment_id"],
];

describe("our own masks in the public files", () => {
  it.each(TABLES)(
    "refuses a page of %s with one, naming rows and not text",
    async (table, _, id) => {
      const db = await seeded();
      screen.on = false;
      expect((await v1ExportPage(db, table, 0, 1000)).rows.length).toBeGreaterThan(0);
      screen.on = true;
      const refused = v1ExportPage(db, table, 0, 1000);
      await expect(refused).rejects.toThrow(
        new RegExp(`^${table}: \\d+ rows hold a mask of ours .*\\(${id} [\\d, ]+\\)$`),
      );
    },
  );

  it.each(TABLES)("lets through the words a government printed in %s", async (table, column) => {
    const db = await seeded();
    screen.on = false;
    await db.prepare(`UPDATE ${table} SET ${column} = ?`).bind(`Claim of ${NAME_MASK}`).run();
    const { rows } = await v1ExportPage(db, table, 0, 1000);
    expect(rows.every((r) => r[column] === `Claim of ${NAME_MASK}`)).toBe(true);
    // The same words in another column of the row do not excuse a mask of ours.
    if (table !== "meetings") return;
    screen.on = true;
    await expect(v1ExportPage(db, table, 0, 1000)).rejects.toThrow("a mask of ours");
  });

  it("does the same for own-website meetings, in the read the nightly job uses", async () => {
    const db = await seeded();
    const page = () => defaultReads.page(db, V1_MEETING_PAGES, { state: "TX", after: 0 });
    screen.on = false;
    expect((await page()).rows.length).toBeGreaterThan(0);
    screen.on = true;
    await expect(page()).rejects.toThrow(
      /^meeting_pages: \d+ rows hold a mask of ours .*\(extraction_id [\d, ]+\)$/,
    );
    screen.on = false;
    await db
      .prepare("UPDATE page_meeting_extractions SET title = ?")
      .bind(`Agenda, claim of ${NAME_MASK}`)
      .run();
    expect((await page()).rows.map((r) => r["page_title"])).toContain(
      `Agenda, claim of ${NAME_MASK}`,
    );
  });

  it("lets through a name removed on request", async () => {
    const db = await seeded();
    screen.on = false;
    await db.prepare("UPDATE agenda_items SET title = ?").bind(`Appeal of ${TAKEDOWN_MASK}`).run();
    expect((await v1ExportPage(db, "agenda_items", 0, 1000)).rows.length).toBeGreaterThan(0);
  });
});
