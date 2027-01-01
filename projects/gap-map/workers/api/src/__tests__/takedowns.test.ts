import { describe, expect, it, vi } from "vitest";
import { app } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };

type Stmt = { sql: string; binds: unknown[] };
/** One meeting (1) whose only item (3) has `title`; writes are kept, nothing else is modelled. */
function env(title: string) {
  const writes: Stmt[] = [];
  const answer = ({ sql, binds }: Stmt) => {
    if (/^\s*(?:INSERT|UPDATE)/.test(sql)) writes.push({ sql, binds });
    if (binds[0] === "takedown_record" && /^\s*SELECT/.test(sql)) return [];
    if (/FROM flow_runs/.test(sql) && /LIMIT 200/.test(sql))
      return [
        { flow: "takedown", subject_id: "4", ran_at: "2026-12-24", detail: '{"words":["Frayne"]}' },
      ];
    if (/FROM page_meeting_extractions/.test(sql))
      return binds[0] === 7
        ? [{ government_id: "5" }]
        : [{ body: null, title: `Notice, ${title}` }];
    if (/SELECT government_id FROM meetings/.test(sql)) return [{ government_id: "5" }];
    if (/UNION/.test(sql)) return [{ id: 9 }];
    if (/FROM meetings/.test(sql)) return [{ body: "Council", title: null }];
    if (/SELECT meeting_id/.test(sql)) return binds[0] === 3 ? [{ meeting_id: 1 }] : [];
    return /outcome_raw/.test(sql) ? [{ title }] : [];
  };
  const stmt = (s: Stmt) => ({
    ...s,
    bind: (...binds: unknown[]) => stmt({ ...s, binds }),
    all: () => Promise.resolve({ results: answer(s) }),
    first: () => Promise.resolve(answer(s)[0] ?? null),
    run: () => Promise.resolve({ results: answer(s), meta: { changes: 1 } }),
  });
  const db = {
    prepare: (sql: string) => stmt({ sql, binds: [] }),
    batch: (list: Stmt[]) =>
      Promise.resolve(list.map((s) => ({ results: answer(s), meta: { changes: 1 } }))),
  } as unknown as D1Database;
  // The time of the latest takedown, for the pages the site keeps; how many D1 writes came first.
  const marks: { key: string; at: string; writesBefore: number }[] = [];
  const EXPORTS = {
    put: (key: string, text: string) => {
      const { at } = JSON.parse(text) as { at: string };
      marks.push({ key, at, writesBefore: writes.length });
      return Promise.resolve(null);
    },
  };
  const e = { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, EXPORTS };
  return { e, writes, marks };
}
const post = (body: unknown, headers: Record<string, string> = AUTH) => ({
  method: "POST",
  headers,
  body: JSON.stringify(body),
});

describe("/admin/takedowns", () => {
  it("needs the admin key", async () => {
    const { e } = env("");
    expect((await app.request("/admin/takedowns", {}, e)).status).toBe(401);
    expect((await app.request("/admin/takedowns", post({}, {}), e)).status).toBe(401);
  });

  it("lists meeting ids, dates and counts only", async () => {
    const res = await app.request("/admin/takedowns", { headers: AUTH }, env("Frayne").e);
    expect(await res.json()).toEqual({
      takedowns: [{ meeting_id: 4, since: "2026-12-24", words: 1, places: 1, missed: 0 }],
      records: [],
    });
  });

  it("adds one, answering counts, and lifts it", async () => {
    const { e, writes } = env("Appeal of Quillon Frayne"); // pr-gate: allow (invented name)
    const words = ["frayne", "Quillon Frayne"]; // pr-gate: allow (invented name)
    const res = await app.request("/admin/takedowns", post({ item_id: 3, words }), e);
    expect(await res.json()).toEqual({
      meeting_id: 1,
      words: 4, // each as spelled and in capitals
      places: 1,
      other_meetings: [9],
      own_website: 1, // the own-website rows show it until they get their own request
    });
    // The longest first, so the surname does not break up the full name.
    const full = "Quillon Frayne"; // pr-gate: allow (invented name)
    const stored = { words: [full, full.toUpperCase(), "Frayne", "FRAYNE"] };
    expect(writes[0]!.binds).toContain(JSON.stringify(stored));
    const lift = await app.request("/admin/takedowns", post({ meeting_id: 1, lift: true }), e);
    expect(await lift.json()).toEqual({ meeting_id: 1, lifted: 1 });
  });

  it("stores the time before every removal, and removes nothing when that fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { e, writes, marks } = env("Appeal of Quillon Frayne"); // pr-gate: allow (invented name)
    const SOURCES = { get: () => Promise.resolve(null) };
    const start = Date.now();
    const asks = [
      { item_id: 3, words: ["Frayne"] },
      { kind: "permit", key: "WI0000001" },
    ];
    for (const [i, ask] of asks.entries()) {
      const before = writes.length;
      const res = await app.request("/admin/takedowns", post(ask), { ...e, SOURCES });
      expect(res.status).toBe(200);
      expect(marks).toHaveLength(i + 1);
      expect(marks[i]).toMatchObject({ key: "takedown-latest.json", writesBefore: before });
      expect(Date.parse(marks[i]!.at)).toBeGreaterThan(start);
    }
    await app.request("/admin/takedowns", post({ meeting_id: 1, lift: true }), e);
    expect(marks).toHaveLength(2);

    const n = writes.length;
    const down = { put: () => Promise.reject(new Error("R2 down")) };
    for (const EXPORTS of [down, undefined])
      for (const ask of asks) {
        const res = await app.request("/admin/takedowns", post(ask), { ...e, SOURCES, EXPORTS });
        expect(res.status).toBe(503);
        expect(await res.text()).not.toContain("Frayne");
      }
    expect(writes).toHaveLength(n);
  });

  it("takes an own-website row by its extraction_id, kept under the government", async () => {
    const { e, writes } = env("Quillon Frayne"); // pr-gate: allow (invented name)
    const body = { extraction_id: 7, words: ["Quillon Frayne"] }; // pr-gate: allow (invented name)
    const res = await app.request("/admin/takedowns", post(body), e);
    expect(await res.json()).toMatchObject({ government_id: "5", places: 1 });
    expect(writes.at(-1)!.binds.slice(0, 2)).toEqual(["takedown_site", "5"]);
  });

  it("answers 400 for a bad request and writes nothing", async () => {
    const { e, writes } = env("Approve the budget");
    const bad = [
      [],
      { item_id: 3 },
      { words: ["budget"] },
      { item_id: 3, words: ["Frayne"] },
      { item_id: 3, words: ["budget"], lift: true },
      { item_id: 3, lift: "yes" },
    ];
    for (const body of bad) {
      const res = await app.request("/admin/takedowns", post(body), e);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("Frayne");
    }
    expect(writes).toEqual([]);
  });

  it("lists and lifts a record by kind and id, never with a name", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { e, writes } = env("");
    const send = async (body: unknown) => {
      const res = await app.request("/admin/takedowns", post(body), {
        ...e,
        SOURCES: { get: () => Promise.resolve(null) },
      });
      return [res.status, await res.json()];
    };
    const permit = { kind: "permit", key: "WI0000001" };
    // The file is not stored here, so the permit cannot be looked up; the request is kept.
    expect(await send(permit)).toEqual([200, { ...permit, added: 1, other_permits: null }]);
    expect(writes.at(-1)!.binds.slice(0, 2)).toEqual(["takedown_record", "permit:WI0000001"]);
    expect(await send({ ...permit, lift: true })).toEqual([200, { ...permit, lifted: 1 }]);
    const n = writes.length;
    for (const bad of [
      { kind: "permit" },
      { key: "WI0000001" },
      { kind: "permit", key: "Frayne" },
      { ...permit, words: ["Frayne"] },
      { ...permit, meeting_id: 1 },
    ]) {
      const [status, body] = await send(bad);
      expect(status).toBe(400);
      expect(JSON.stringify(body)).not.toContain("Frayne");
    }
    expect(writes).toHaveLength(n);
  });
});
