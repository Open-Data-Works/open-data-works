import { describe, it, expect } from "vitest";
import { app } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const base = {
  GAPMAP_DB: {} as D1Database,
  SOURCES: {} as R2Bucket,
  ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
};
const post = (body: unknown, env: object) =>
  app.request(
    "/admin/ai-read/agenda-items",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    env,
  );
const lines = [
  { page: 1, text: "AGENDA" },
  { page: 1, text: "1. Call to Order" },
  { page: 1, text: "2. Approve claims" },
];

describe("POST /admin/ai-read/agenda-items", () => {
  it("needs the admin key", async () => {
    const res = await app.request("/admin/ai-read/agenda-items", { method: "POST" }, base);
    expect(res.status).toBe(401);
  });

  it("503s without the AI binding", async () => {
    expect((await post({ lines }, base)).status).toBe(503);
  });

  it("400s a bad body before any AI call", async () => {
    const ai = { run: () => Promise.reject(new Error("must not run")) };
    expect((await post({ lines: [] }, { ...base, AI: ai })).status).toBe(400);
    expect((await post("nope", { ...base, AI: ai })).status).toBe(400);
  });

  it("answers the checked reading with its cost; invented items are dropped", async () => {
    const ai = {
      run: async () => ({
        response: {
          items: [
            {
              number: "1",
              title: "Call to Order",
              title_lines: [1],
              section: "",
              section_line: -1,
            },
            {
              number: "3",
              title: "Closed session",
              title_lines: [2],
              section: "",
              section_line: -1,
            },
          ],
        },
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      }),
    };
    const res = await post(
      { lines, rule_items: [{ number: "1", section: null, title: "Call to Order" }] },
      { ...base, AI: ai },
    );
    expect(res.status).toBe(200);
    const body = await res.json<{ reader: string; costUsd: number; max_call_usd: number }>();
    expect(body).toMatchObject({
      items: [{ number: "1", title: "Call to Order", page: 1, lines: [1], evidence: "agreed" }],
      rejected: { title_not_grounded: 1 },
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    });
    expect(body.reader).toMatch(/^ai:agenda-items\//);
    expect(body.costUsd).toBeGreaterThan(0);
    expect(body.max_call_usd).toBeGreaterThan(body.costUsd);
  });

  it("an empty answer where the rule reader found items is a priced 502 (ai_empty)", async () => {
    const ai = {
      run: async () => ({
        response: '{"items": []}',
        usage: { prompt_tokens: 1000, completion_tokens: 5 },
      }),
    };
    const res = await post(
      { lines, rule_items: [{ number: "1", section: null, title: "Call to Order" }] },
      { ...base, AI: ai },
    );
    expect(res.status).toBe(502);
    const body = await res.json<{ error: string; cost_usd: number | null }>();
    expect(body.error).toMatch(/^ai_empty/);
    expect(body.cost_usd).toBeGreaterThan(0);
  });

  it("502s when the model fails", async () => {
    const ai = { run: () => Promise.reject(new Error("JSON Mode couldn't be met")) };
    expect((await post({ lines }, { ...base, AI: ai })).status).toBe(502);
  });
});

describe("POST /admin/ai-read/name-screen", () => {
  const send = (body: unknown, env: object) =>
    app.request(
      "/admin/ai-read/name-screen",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
  const titles = ["Appeal of Zork Quillfeather, 14 Elm Street", "Approve the budget"]; // pr-gate: allow

  it("needs the admin key and the AI binding", async () => {
    const res = await app.request("/admin/ai-read/name-screen", { method: "POST" }, base);
    expect(res.status).toBe(401);
    expect((await send({ titles }, base)).status).toBe(503);
  });

  it("400s a bad body and 413s an oversized batch before any AI call", async () => {
    const ai = { run: () => Promise.reject(new Error("must not run")) };
    expect((await send({ titles: [] }, { ...base, AI: ai })).status).toBe(400);
    const big = Array.from({ length: 26 }, () => "t");
    expect((await send({ titles: big }, { ...base, AI: ai })).status).toBe(413);
  });

  it("answers grounded names with cost; an invented name is dropped", async () => {
    const ai = {
      run: async () => ({
        response: {
          names: [
            { name: "Zork Quillfeather", line: 0 }, // pr-gate: allow
            { name: "Nobody Atall", line: 1 },
          ],
        },
        usage: { prompt_tokens: 500, completion_tokens: 30 },
      }),
    };
    const res = await send({ titles }, { ...base, AI: ai });
    expect(res.status).toBe(200);
    const body = await res.json<{ costUsd: number; max_call_usd: number }>();
    expect(body).toMatchObject({
      flags: [{ index: 0, name: "Zork Quillfeather", evidence: "agreed" }], // pr-gate: allow
      rejected: { name_not_grounded: 1 },
    });
    expect(body.max_call_usd).toBeGreaterThan(body.costUsd);
  });

  it("cuts a name on the title's government roster (one D1 read) and lists it under cut", async () => {
    const reads: unknown[][] = [];
    const db = {
      prepare: () => ({
        bind: (...a: unknown[]) => {
          reads.push(a);
          return { all: async () => ({ results: [{ g: "gov1", n: "Zork Quillfeather" }] }) }; // pr-gate: allow
        },
      }),
    } as unknown as D1Database;
    const ai = {
      run: async () => ({
        response: { names: [{ name: "Zork Quillfeather", line: 0 }] }, // pr-gate: allow
        usage: { prompt_tokens: 500, completion_tokens: 30 },
      }),
    };
    const env = { ...base, GAPMAP_DB: db, AI: ai };
    const res = await send({ titles, government_ids: ["gov1", "gov1"] }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{ flags: unknown[]; cut: unknown[] }>();
    expect(body.flags).toEqual([]);
    expect(body.cut).toEqual([{ index: 0, name: "Zork Quillfeather", why: "roster" }]); // pr-gate: allow
    expect(reads).toHaveLength(1);
    // An id with no roster rows keeps the flag; without ids no roster is read.
    const other = await send({ titles, government_ids: ["gov2", "gov2"] }, env);
    expect((await other.json<{ flags: unknown[] }>()).flags).toHaveLength(1);
    reads.length = 1;
    const noIds = await send({ titles }, env);
    expect((await noIds.json<{ flags: unknown[] }>()).flags).toHaveLength(1);
    expect(reads).toHaveLength(1);
  });

  it("400s government_ids that do not pair with the titles", async () => {
    const ai = { run: () => Promise.reject(new Error("must not run")) };
    expect((await send({ titles, government_ids: ["g"] }, { ...base, AI: ai })).status).toBe(400);
    expect((await send({ titles, government_ids: ["g", 5] }, { ...base, AI: ai })).status).toBe(
      400,
    );
  });

  it("an empty answer where the rule screen flagged titles is a priced 502 (ai_empty)", async () => {
    const ai = {
      run: async () => ({
        response: '{"names": []}',
        usage: { prompt_tokens: 500, completion_tokens: 5 },
      }),
    };
    const res = await send({ titles: ["Appeal of John Q. Smith, variance"] }, { ...base, AI: ai }); // pr-gate: allow
    expect(res.status).toBe(502);
    const body = await res.json<{ error: string; cost_usd: number | null }>();
    expect(body.error).toMatch(/^ai_empty/);
    expect(body.cost_usd).toBeGreaterThan(0);
  });
});
