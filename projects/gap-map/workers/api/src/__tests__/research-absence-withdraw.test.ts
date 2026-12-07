import { describe, it, expect } from "vitest";
import { ABSENCE_WITHDRAW_FLOW, MAX_ABSENCE_WITHDRAW } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };
const PATH = "/admin/websites/research-absences/withdraw";
const BY = "https://claude.ai/code/session_redacted03";

/** A D1 stand-in holding one research "none" (government 1); records every statement. */
function env() {
  const sql: { text: string; binds: unknown[] }[] = [];
  const batches: { text: string; binds: unknown[] }[][] = [];
  const results = (text: string) => {
    if (text.includes("FROM website_absences"))
      return [
        {
          id: 41,
          government_id: "1",
          source: "ai",
          source_ref: "snapshot:9",
          found_at: "2026-11-01T00:00:00.000Z",
          note: "searched",
        },
      ];
    if (text.includes("AS status FROM governments")) return [{ id: "1", status: "none_found" }];
    return [];
  };
  const stmt = (text: string) => ({
    bind: (...binds: unknown[]) => {
      const s = { text, binds };
      sql.push(s);
      return {
        ...s,
        all: () => Promise.resolve({ results: results(text) }),
        run: () => Promise.resolve({ meta: { changes: 0 } }),
      };
    },
  });
  const db = {
    prepare: stmt,
    batch: (list: { text: string; binds: unknown[] }[]) => {
      batches.push(list.map(({ text, binds }) => ({ text, binds })));
      return Promise.resolve(list.map(() => ({ results: [], meta: { changes: 1 } })));
    },
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql, batches };
}

const post = (body: unknown, headers: Record<string, string> = AUTH) => ({
  method: "POST",
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
});

describe("POST /admin/websites/research-absences/withdraw", () => {
  it("withdraws the research none, logs who and why, and re-derives the status", async () => {
    const { env: e, batches } = env();
    const res = await app.request(
      PATH,
      post({ government_ids: ["1", "2"], reason: "wrong_none", by: BY }),
      e,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      withdrawn: 1,
      skipped: ["2"],
      statusChanged: 1,
      statuses: { "1": "none_found" },
    });
    // One batch: the guarded log row, the guarded rename, then the re-derived status.
    expect(batches).toHaveLength(1);
    const writes = batches[0]!;
    expect(writes).toHaveLength(3);
    expect(writes[0]!.text).toContain("INSERT INTO flow_runs");
    expect(writes[0]!.text).toContain("WHERE EXISTS (SELECT 1 FROM website_absences");
    expect(writes[0]!.binds.slice(0, 4)).toEqual([ABSENCE_WITHDRAW_FLOW, "1", BY, "wrong_none"]);
    expect(writes[1]!.text).toContain("UPDATE website_absences");
    expect(writes[1]!.binds).toEqual([
      "withdrawn_research:",
      expect.stringContaining(`by ${BY}: wrong_none]`),
      41,
      "research",
    ]);
    expect(writes[2]!.text).toContain("INSERT INTO government_websites (government_id, status");
    // Never a website: nothing in the request writes website_url.
    expect(writes.some((w) => w.text.includes("website_url"))).toBe(false);
  });

  it.each([
    ["bad JSON", "{"],
    ["no ids", { reason: "wrong_none", by: BY }],
    [
      "too many ids",
      {
        government_ids: Array.from({ length: MAX_ABSENCE_WITHDRAW + 1 }, (_, i) => `${i}`),
        reason: "x",
        by: BY,
      },
    ],
    ["a prose reason", { government_ids: ["1"], reason: "Was wrong!", by: BY }],
    ["no by", { government_ids: ["1"], reason: "wrong_none" }],
  ])("rejects %s", async (_, body) => {
    const { env: e, batches } = env();
    const res = await app.request(PATH, post(body), e);
    expect(res.status).toBe(400);
    expect(batches).toHaveLength(0);
  });

  it("requires the admin key", async () => {
    const { env: e, batches } = env();
    const res = await app.request(
      PATH,
      post(
        { government_ids: ["1"], reason: "wrong_none", by: BY },
        { "Content-Type": "application/json" },
      ),
      e,
    );
    expect(res.status).toBe(401);
    expect(batches).toHaveLength(0);
  });
});
