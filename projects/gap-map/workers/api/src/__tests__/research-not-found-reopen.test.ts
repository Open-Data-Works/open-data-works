import { describe, it, expect } from "vitest";
import { ABSENCE_WITHDRAW_FLOW, MAX_NOT_FOUND_REOPEN } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };
const PATH = "/admin/websites/research-not-found/reopen";
const BY = "https://claude.ai/code/session_redacted03";
const EVIDENCE = "https://granvillend.net/ lists the township";
const GOOD = { government_ids: ["1", "2"], reason: "site_found", evidence: EVIDENCE, by: BY };

/** A D1 stand-in: the first government's guarded insert writes a row, the second's does not. */
function env() {
  const batches: { text: string; binds: unknown[] }[][] = [];
  const db = {
    prepare: (text: string) => ({ bind: (...binds: unknown[]) => ({ text, binds }) }),
    batch: (list: { text: string; binds: unknown[] }[]) => {
      batches.push(list);
      return Promise.resolve(
        list.map((_, i) => ({ results: [], meta: { changes: i === 0 ? 1 : 0 } })),
      );
    },
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, batches };
}

const post = (body: unknown, headers: Record<string, string> = AUTH) => ({
  method: "POST",
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
});

describe("POST /admin/websites/research-not-found/reopen", () => {
  it("logs one guarded reopen per government and never writes a website", async () => {
    const { env: e, batches } = env();
    const res = await app.request(PATH, post(GOOD), e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reopened: ["1"], skipped: ["2"] });
    expect(batches).toHaveLength(1);
    const writes = batches[0]!;
    expect(writes).toHaveLength(2);
    expect(writes[0]!.text).toContain("INSERT INTO flow_runs");
    expect(writes[0]!.binds.slice(0, 4)).toEqual([
      ABSENCE_WITHDRAW_FLOW,
      BY,
      "site_found",
      EVIDENCE,
    ]);
    expect(
      writes.some((w) =>
        /(INSERT INTO|UPDATE|DELETE FROM) (government_websites|website_candidates)/.test(w.text),
      ),
    ).toBe(false);
  });

  it.each([
    ["bad JSON", "{"],
    ["no evidence", { ...GOOD, evidence: undefined }],
    ["no reason", { ...GOOD, reason: undefined }],
    ["no by", { ...GOOD, by: undefined }],
    [
      "too many ids",
      {
        ...GOOD,
        government_ids: Array.from({ length: MAX_NOT_FOUND_REOPEN + 1 }, (_, i) => `${i}`),
      },
    ],
  ])("rejects %s", async (_, body) => {
    const { env: e, batches } = env();
    const res = await app.request(PATH, post(body), e);
    expect(res.status).toBe(400);
    expect(batches).toHaveLength(0);
  });

  it("requires the admin key", async () => {
    const { env: e, batches } = env();
    const res = await app.request(PATH, post(GOOD, { "Content-Type": "application/json" }), e);
    expect(res.status).toBe(401);
    expect(batches).toHaveLength(0);
  });
});
