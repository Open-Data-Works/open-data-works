// The "full" setting: every public surface shows the government's own words, unchanged.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addTakedown,
  agendaItemReceipt,
  liftTakedown,
  listPageExtractions,
  listTakedowns,
  meetingReceipt,
  PAGE_EXTRACTOR_VERSION,
  nameScreenStatus,
  publicText,
  screenAgendaTitles,
  screenItemTitle,
  screenMeetingName,
  screenPublicText,
  shapeMeetingPageRows,
  TAKEDOWN_MASK,
  takedownsToCheck,
  voteReceipt,
} from "../index.js";
import { readRemovals } from "../nightly-fingerprint.js";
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
      own_website: 0,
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

describe("names removed from the rows of a government's own website", () => {
  let db: Db;
  const word = `Zelmira ${NAME}`;
  const run = (sql: string, ...p: unknown[]) =>
    db
      .prepare(sql)
      .bind(...p)
      .run();
  /** One read of a meetings page: a new snapshot, with new rows. */
  const read = async (snapshot: number, page: string, texts: [body: string, title: string][]) => {
    await run(
      `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at, row_count)
       VALUES (?1, 'page', ?2, ?3, ?3, 1, '2026-12-01', 1)`,
      snapshot,
      page,
      `s${snapshot}`,
    );
    for (const [n, [body, title]] of texts.entries())
      await run(
        `INSERT INTO page_meeting_extractions (government_id, essential_location_id, page_url,
           snapshot_id, extractor_version, meeting_date, body, title, agenda_url, date_source,
           created_at)
         VALUES ('1', 101, ?1, ?2, ?3, '2026-10-13', ?4, ?5, ?6, 'link_text', 'x')`,
        page,
        snapshot,
        PAGE_EXTRACTOR_VERSION,
        body,
        title,
        `https://one.example/${snapshot}-${n}.pdf`,
      );
  };
  /** The board and link text of every row, as the public file has them. */
  const shown = async () => {
    const items = await listPageExtractions(db, { state: "TX" });
    const rows = shapeMeetingPageRows(
      items.map((r) => ({
        ...r,
        publish: {
          agendaUrl: r.agenda_url,
          minutesUrl: null,
          videoUrl: null,
          reading: "document_read" as const,
          linksCheckedOn: "2026-12-01",
        },
      })),
      "TX",
    );
    return rows.map((r) => [r["body"], r["page_title"]]);
  };
  beforeEach(async () => {
    db = await publicTextDb();
    await read(20, "https://one.example/meetings", [
      ["Zoning Board", `Variance for ${word}`],
      ["City Council", "October 13, 2026"],
    ]);
  });

  it("replaces the name in every row, and says where else it is", async () => {
    const { id } = (await db
      .prepare("SELECT MIN(id) id FROM page_meeting_extractions")
      .first<{ id: number }>())!;
    expect(await addTakedown(db, { extractionId: id, words: [word.toLowerCase()] })).toEqual({
      government_id: "1",
      words: 1,
      places: 1,
      other_meetings: [2, 1], // the platform meetings are separate requests
      own_website: 0,
    });
    expect(await shown()).toEqual([
      ["Zoning Board", `Variance for ${TAKEDOWN_MASK}`],
      ["City Council", "October 13, 2026"],
    ]);
    // Meeting 1 has the same number as the government, and is not touched.
    expect((await meetingReceipt(db, 1))!.meeting.title).toContain(NAME);
  });

  it("holds after the page is read again, at a new address and in capitals", async () => {
    await addTakedown(db, { governmentId: "1", words: [word] });
    await read(21, "https://one.example/new/agendas", [
      [`Hearing of ${word}`, `VARIANCE FOR ${word.toUpperCase()}, REVISED`],
    ]);
    expect(await shown()).toEqual([
      [`Hearing of ${TAKEDOWN_MASK}`, `VARIANCE FOR ${TAKEDOWN_MASK}, REVISED`],
    ]);
    await read(22, "https://one.example/new/agendas", [["Council", word.toLowerCase()]]);
    expect(await shown()).toEqual([["Council", TAKEDOWN_MASK]]);
    expect(await takedownsToCheck(db)).toEqual([]);
  });

  it("holds for another quote, dash or spacing, and a name cut at the end of a long text", async () => {
    await read(21, "https://one.example/a", [["Council", "Permit for Ann O'Vex-Lee"]]); // pr-gate: allow (invented name)
    await addTakedown(db, { governmentId: "1", words: ["ann o'vex-lee"] }); // pr-gate: allow (invented name)
    const long = `Notice ${"a".repeat(285)}`;
    await read(22, "https://one.example/a", [
      ["Council", "Permit for Ann  O’Vex–Lee, 12 Elm Street"], // pr-gate: allow (invented name)
      ["Council", `${long} Ann O'V`],
    ]);
    expect((await shown()).map((r) => r[1])).toEqual([
      `Permit for ${TAKEDOWN_MASK}, 12 Elm Street`,
      `${long} ${TAKEDOWN_MASK}`,
    ]);
  });

  it("takes whole names only, and any number of them", async () => {
    const names = Array.from({ length: 30 }, (_, i) => `Quill Frayne${i}x`);
    await read(21, "https://one.example/a", [
      ["Council", "Variance for Ann Vexley"], // pr-gate: allow (invented name)
      ["Council", "Variance for Ann Vex"], // pr-gate: allow (invented name)
      ...names.map((n): [string, string] => ["Council", `Appeal of ${n}`]),
    ]);
    await addTakedown(db, { governmentId: "1", words: ["Ann Vex"] }); // pr-gate: allow (invented name)
    for (const n of names) await addTakedown(db, { governmentId: "1", words: [n] });
    const texts = (await shown()).map((r) => r[1]);
    expect(texts.slice(0, 2)).toEqual(["Variance for Ann Vexley", `Variance for ${TAKEDOWN_MASK}`]); // pr-gate: allow (invented name)
    expect(new Set(texts.slice(2))).toEqual(new Set([`Appeal of ${TAKEDOWN_MASK}`]));
  });

  it("holds however the page writes the name the next time", async () => {
    // Asked for once, as the first row has it; pr-gate: allow (invented names below)
    await read(21, "https://one.example/a", [
      ["Council", "Permit for Zoé O'Vex Muñoz"], // pr-gate: allow (invented name)
      ["Council", "Permit for İpek Vexar"], // pr-gate: allow (invented name)
    ]);
    await addTakedown(db, { governmentId: "1", words: ["Zoé O'Vex Muñoz", "İpek Vexar"] }); // pr-gate: allow (invented name)
    const at = (name: string) => `Permit for ${name}`;
    const forms = [
      "Zo&eacute; O&rsquo;Vex Mu&ntilde;oz", // pr-gate: allow (invented name)
      "ZOE O’VEX MUNOZ", // pr-gate: allow (invented name)
      "Zo\u200bé O'Vex\u00ad Mun\u0303oz", // pr-gate: allow (invented name)
      ...[
        "O&amp;#8217;Vex",
        "O&amp;#39;Vex",
        "O&#8242;Vex",
        "O´Vex",
        "O&acute;Vex",
        "O\u034f'\u202aVex\u202c",
      ].map((n) => `Zoé ${n} Muñoz`),
      "ipek vexar",
      "İPEK VEXAR", // pr-gate: allow (invented name)
    ];
    await read(22, "https://one.example/a", [
      ...forms.map((f): [string, string] => ["Council", at(f)]),
      ["Council", "Caf&eacute; permit"],
    ]);
    expect((await shown()).map((r) => r[1])).toEqual([
      ...forms.map(() => at(TAKEDOWN_MASK)),
      "Café permit",
    ]);
  });

  it("takes out a name cut after a space, inside an accent or inside an HTML code", async () => {
    const name = "Zoé O'Vex Muñoz"; // pr-gate: allow (invented name)
    await read(21, "https://one.example/a", [["Council", name]]);
    await addTakedown(db, { governmentId: "1", words: [name] });
    const cuts = ["Zoé O'Vex ", "Zoé O'Vex Mun", "Zoé O&rsq"]; // pr-gate: allow (invented name)
    await read(
      22,
      "https://one.example/a",
      cuts.map((c): [string, string] => ["Council", `N${"o".repeat(298 - c.length)} ${c}`]),
    );
    for (const [i, [, title]] of (await shown()).entries())
      expect(title).toBe(`N${"o".repeat(298 - cuts[i]!.length)} ${TAKEDOWN_MASK}`);
  });

  it("keeps both names when two requests come at the same moment", async () => {
    const names = ["Ann Vexar", "Bo Frayne"]; // pr-gate: allow (invented names)
    await read(
      21,
      "https://one.example/a",
      names.map((n): [string, string] => ["Council", n]),
    );
    const ask = (n: string) => addTakedown(db, { governmentId: "1", words: [n] });
    const done = await Promise.allSettled(names.map(ask));
    // Whoever came second is told to ask again; no name is lost without a word.
    for (const [i, d] of done.entries()) if (d.status === "rejected") await ask(names[i]!);
    expect((await shown()).map((r) => r[1])).toEqual([TAKEDOWN_MASK, TAKEDOWN_MASK]);
  });

  it("refuses a word with nothing to see in it", async () => {
    await read(21, "https://one.example/a", [["Council", "Ann Vexar"]]); // pr-gate: allow (invented name)
    for (const w of ["\u200b\u200b", "&shy;&shy;", "\u0301\u0301"])
      await expect(addTakedown(db, { governmentId: "1", words: [w] })).rejects.toThrow(
        "no letter or digit",
      );
  });

  it("takes two names that share a word out together", async () => {
    await read(21, "https://one.example/a", [["Council", "Ann Vex Frayne"]]); // pr-gate: allow (invented name)
    await addTakedown(db, { governmentId: "1", words: ["Ann Vex", "Vex Frayne"] }); // pr-gate: allow (invented name)
    expect((await shown())[0]![1]).toBe(TAKEDOWN_MASK);
  });

  it("is seen by the check made right before a build is published", async () => {
    const before = await readRemovals(db);
    expect(Object.keys(before)).toEqual(["takedowns", "site_takedowns", "officials_retired"]);
    await addTakedown(db, { governmentId: "1", words: [word] });
    const after = await readRemovals(db);
    expect(after["takedowns"]).toEqual(before["takedowns"]);
    expect(after["site_takedowns"]!.rows).toBe(1);
  });

  it("does not raise a name whose meeting left the page", async () => {
    await addTakedown(db, { governmentId: "1", words: [word] });
    await run("DELETE FROM page_meeting_extractions WHERE title LIKE 'Variance%'");
    expect(await listTakedowns(db)).toMatchObject([{ government_id: "1", places: 0 }]);
    expect(await takedownsToCheck(db)).toEqual([]);
  });

  it("a removal from a platform meeting says the own website still shows the name", async () => {
    const first = await addTakedown(db, { meetingId: 1, words: [word] });
    expect(first.own_website).toBe(1);
    await addTakedown(db, { governmentId: "1", words: [word] });
    expect((await addTakedown(db, { meetingId: 1, words: [word] })).own_website).toBe(0);
  });

  it("lifts it alone, and refuses what it cannot place", async () => {
    await addTakedown(db, { meetingId: 1, words: [word] });
    await addTakedown(db, { governmentId: "1", words: [word] });
    expect(await liftTakedown(db, { governmentId: "1" })).toEqual({
      government_id: "1",
      lifted: 1,
    });
    expect((await shown())[0]![1]).toContain(NAME);
    expect(await listTakedowns(db)).toMatchObject([{ meeting_id: 1 }]);
    const add = (o: object) =>
      addTakedown(db, { words: [word], ...o }).catch((e: Error) => e.message);
    expect(await add({ governmentId: 1 })).toMatch(/text of digits/);
    expect(await add({ governmentId: "2" })).toMatch(/no rows from the own website/);
    expect(await add({ extractionId: 999 })).toBe("no own-website row 999");
    expect(await add({ extractionId: 1, meetingId: 1 })).toMatch(/one of them/);
  });
});
