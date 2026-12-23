// The "full" setting: every public surface shows the government's own words, unchanged.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addTakedown,
  agendaItemReceipt,
  liftTakedown,
  listTakedowns,
  meetingReceipt,
  nameScreenStatus,
  publicText,
  screenAgendaTitles,
  screenItemTitle,
  screenMeetingName,
  screenPublicText,
  TAKEDOWN_MASK,
  voteReceipt,
} from "../index.js";
import { HIDDEN, NAME, PUBLIC_READS, publicTextDb, type Db } from "./public-reads.js";

vi.mock("../screen-mode.js", () => ({ SCREEN_MODE: "full" }));

const TITLE = "Appeal of Jane Roe, 12 Elm Street, 555-010-0199"; // pr-gate: allow (invented name)

describe("full: nothing is masked", () => {
  let db: Db;
  beforeAll(async () => {
    db = await publicTextDb();
  });

  it("the text helpers return what they are given", () => {
    expect(screenItemTitle(TITLE).titlePublic).toBeNull();
    for (const f of [screenPublicText, screenMeetingName, publicText]) expect(f(TITLE)).toBe(TITLE);
  });

  it.each(Object.entries(PUBLIC_READS))("%s", async (name, read) => {
    const text = JSON.stringify(await read.run(db));
    expect(text).not.toMatch(/withheld\]|under review/);
    // A fact has its own, stricter check on titles that name people; every other read shows them.
    if (name !== "facts") expect(text).toContain(NAME);
  });

  it("receipts carry the original words of every field", async () => {
    const one = (await agendaItemReceipt(db, 1))!.item;
    expect(one.title).toContain(HIDDEN); // never screened, and still shown
    const two = (await agendaItemReceipt(db, 2))!.item;
    for (const f of [two.title, two.section, two.action, two.matterFile]) expect(f).toContain(NAME);
    expect((await voteReceipt(db, 1))!.vote.motion).toContain(NAME);
    expect((await meetingReceipt(db, 1))!.documents.map((d) => d.label).join()).toContain(NAME);
  });

  it("the export has no screen to wait for, and a pass writes nothing", async () => {
    expect(await nameScreenStatus(db)).toMatchObject({ items: 3, pending: 0, masked: 0 });
    expect(await screenAgendaTitles(db)).toMatchObject({ screened: 0, nextAfterId: null });
  });
});

describe("the takedown list", () => {
  let db: Db;
  const word = `Zelmira ${NAME}`;
  const run = (sql: string, ...p: unknown[]) =>
    db
      .prepare(sql)
      .bind(...p)
      .run();
  const title = async (id: number) => (await agendaItemReceipt(db, id))!.item.title;
  beforeEach(async () => {
    db = await publicTextDb();
  });

  it("removes a name from every public read of the meeting, and nothing else", async () => {
    // Any item of the meeting stands for it, in any case; meeting 2 is given by its own id.
    expect(await addTakedown(db, { itemId: 2, words: [word.toUpperCase()] })).toEqual({
      meeting_id: 1,
      words: 2, // as spelled, and in capitals
      other_meetings: [2],
      // name, title, one document; five texts of each item but one title; one motion; three files
      places: 3 + 4 * 3 + 1 + 1 + 3,
    });
    await addTakedown(db, { meetingId: 2, words: [NAME, word] });
    for (const [name, read] of Object.entries(PUBLIC_READS)) {
      const text = JSON.stringify(await read.run(db));
      expect(text, name).toContain(read.shows);
      expect(text, name).not.toMatch(new RegExp(`Zelmira|${NAME}`, "i"));
    }
    const { item } = (await agendaItemReceipt(db, 2))!;
    expect(item.title).toBe(`Settle the claim of ${TAKEDOWN_MASK}`);
    expect(item.action).toBe(`Granted the appeal of ${TAKEDOWN_MASK}`);
    const list = await listTakedowns(db);
    expect(list.map((t) => [t.meeting_id, t.words, t.places])).toEqual([
      [2, 4, 2],
      [1, 2, 20],
    ]);
    expect(JSON.stringify(list)).not.toContain(NAME);
  });

  it("runs on a test database that has D1's limit on joined SELECTs", async () => {
    const joined = (n: number) => Array.from({ length: n }, () => "SELECT 1").join(" UNION ALL ");
    await expect(db.prepare(joined(5)).all()).resolves.toBeTruthy();
    expect(() => db.prepare(joined(6)).all()).toThrow(/too many terms/);
  });

  it("holds when a revised agenda moves the name to another item", async () => {
    await addTakedown(db, { itemId: 2, words: [word] });
    await run("UPDATE agenda_items SET title = 'Adjourn' WHERE id = 2");
    await run("UPDATE agenda_items SET title = ?1 WHERE id = 3", `Amended: claim of ${word}`);
    expect(await title(3)).toBe(`Amended: claim of ${TAKEDOWN_MASK}`);
  });

  it("adds to earlier names of the meeting, and lifts them all", async () => {
    await run("UPDATE agenda_items SET title = 'Roe v. Doe, ROE appealing' WHERE id = 3"); // pr-gate: allow (invented name)
    await addTakedown(db, { itemId: 2, words: [word] });
    expect(await addTakedown(db, { itemId: 3, words: ["roe"] })).toMatchObject({ words: 4 });
    expect(await title(3)).toBe(`${TAKEDOWN_MASK} v. Doe, ${TAKEDOWN_MASK} appealing`);
    expect(await title(2)).not.toContain(NAME);
    expect(await liftTakedown(db, { itemId: 3 })).toEqual({ meeting_id: 1, lifted: 1 });
    expect(await title(2)).toContain(NAME);
    expect(await listTakedowns(db)).toEqual([]);
  });

  it("covers a name the government adds later in capitals or with a curly apostrophe", async () => {
    const title = "Permit for Una O'Vex"; // pr-gate: allow (invented name)
    await run("UPDATE agenda_items SET title = ?1, action = ?2 WHERE id = 3", title, "Una O’Vex"); // pr-gate: allow (invented name)
    await addTakedown(db, { itemId: 3, words: ["una o'vex"] });
    await run(`UPDATE agenda_items SET section = 'GRANTED TO UNA O’VEX' WHERE id = 3`); // pr-gate: allow (invented name)
    const { item } = (await agendaItemReceipt(db, 3))!;
    expect([item.title, item.action, item.section].join()).not.toMatch(/vex/i);
    expect(await listTakedowns(db)).toMatchObject([{ missed: 0 }]);
    await run(`UPDATE agenda_items SET section = 'una o’vex' WHERE id = 3`);
    expect(await listTakedowns(db)).toMatchObject([{ missed: 1 }]);
  });

  it("names the government's other meetings that hold the name, and rewrites nothing twice", async () => {
    const first = await addTakedown(db, { meetingId: 1, words: [word] });
    expect(first.other_meetings).toEqual([2]);
    await run("UPDATE flow_runs SET ran_at = '2026-01-01' WHERE flow = 'takedown'");
    await addTakedown(db, { meetingId: 1, words: [word] });
    expect(await listTakedowns(db)).toMatchObject([{ since: "2026-01-01" }]);
  });

  it("says when the government's record no longer has the words", async () => {
    await run("UPDATE agenda_items SET title = 'Appeal of Q. Frayne' WHERE id = 3"); // pr-gate: allow (invented name)
    await addTakedown(db, { itemId: 3, words: ["Q. Frayne"] }); // pr-gate: allow (invented name)
    await run("UPDATE agenda_items SET title = 'Appeal of Quillon Frayne' WHERE id = 3"); // pr-gate: allow (invented name)
    expect(await listTakedowns(db)).toMatchObject([{ places: 0 }]);
  });

  it("refuses a bad request, never repeating the word, and changes nothing", async () => {
    await addTakedown(db, { itemId: 2, words: [word] });
    const add = (o: object) =>
      addTakedown(db, { meetingId: 1, words: [word], ...o }).then(
        () => "added",
        (e: Error) => e.message,
      );
    expect(await add({ words: [word, "Zelmyra"] })).toBe("word 2 is not in the text of meeting 1");
    expect(await add({ words: ["Zelm"] })).toMatch(/word 1 is also part of a longer word/);
    expect(await add({ words: ["Removed"] })).toMatch(/part of the text that replaces/);
    expect(await add({ meetingId: 99 })).toBe("no meeting 99");
    expect(await add({ meetingId: undefined, itemId: 99 })).toBe("no agenda item 99");
    expect(await add({ itemId: 1 })).toMatch(/one of them/);
    expect(await add({ meetingId: "1" })).toMatch(/positive integer/);
    for (const words of [[], ["a"], "x"]) expect(await add({ words })).toMatch(/must be a list/);
    const many = Array.from({ length: 20 }, (_, i) => `Person${i}x`);
    await run("UPDATE agenda_items SET title = ?1 WHERE id = 1", many.join(" "));
    expect(await add({ words: many })).toMatch(/spellings to remove; 20 is the most/);
    expect(await listTakedowns(db)).toMatchObject([{ meeting_id: 1, words: 2 }]);
  });
});
