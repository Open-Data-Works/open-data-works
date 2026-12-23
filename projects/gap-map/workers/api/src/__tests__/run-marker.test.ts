import { describe, expect, it } from "vitest";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const RUN_ID = "aaaaaaaa-0000-4000-8000-000000000000";

/** A D1 stand-in whose newest marker is another run's: no statement writes, the last one reads it. */
function envHeldByAnother(): Env {
  const row = {
    method: "other.mjs",
    mine: 0,
    ran_at: "2026-12-23T01:02:00Z",
    since: "2026-12-23T01:00:00Z",
  };
  const prepare = (sql: string) => {
    const s = {
      bind: () => s,
      run: () => Promise.resolve({}),
      first: () => Promise.resolve(sql.startsWith("SELECT") ? row : null),
    };
    return s;
  };
  return {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: { prepare } as unknown as D1Database,
    SOURCES: {} as R2Bucket,
  };
}
const post = (path: string, body: unknown, key = TEST_ADMIN_KEY) =>
  app.request(
    path,
    { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(body) },
    envHeldByAnother(),
  );

describe("POST /admin/run-marker", () => {
  it("requires the admin key", async () => {
    expect((await post("/admin/run-marker", {}, "wrong")).status).toBe(401);
    expect((await post("/admin/run-marker/end", {}, "wrong")).status).toBe(401);
  });

  it("names the run that has it", async () => {
    const res = await post("/admin/run-marker", { runId: RUN_ID, script: "a.mjs" });
    expect(await res.json()).toMatchObject({
      held: false,
      holder: { script: "other.mjs", since: "2026-12-23T01:00:00Z" },
    });
  });

  it("refuses a body that is no run, and ends nothing for a run without it", async () => {
    expect((await post("/admin/run-marker", { runId: "x", script: "a" })).status).toBe(400);
    expect((await post("/admin/run-marker/end", null)).status).toBe(400);
    const res = await post("/admin/run-marker/end", { runId: RUN_ID, script: "a.mjs" });
    expect(await res.json()).toEqual({ ended: false });
  });
});
