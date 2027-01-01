import { describe, expect, it } from "vitest";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };

/** A D1 whose every query fails with `message`. */
function env(message: string): Env {
  const fail = () => Promise.reject(new Error(message));
  const stmt = { bind: () => stmt, all: fail, first: fail, run: fail, raw: fail };
  return {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: { prepare: () => stmt, batch: fail } as unknown as D1Database,
    SOURCES: {} as R2Bucket,
  };
}

describe("D1 overload", () => {
  it("answers D1's overload error with a 503 db_overloaded and a Retry-After", async () => {
    const res = await app.request(
      "/admin/meetings/stale",
      { headers: AUTH },
      env("D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window."),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("10");
    expect(await res.json()).toEqual({
      error: "the database is busy; try again shortly",
      error_kind: "db_overloaded",
    });
  });

  it("says so while D1 is exported for the backup, on admin and public routes", async () => {
    const e = env("D1_ERROR: Currently processing a long-running export.");
    for (const path of ["/admin/meetings/stale", "/v1/search?q=daphne"]) {
      const res = await app.request(path, { headers: AUTH }, e);
      expect(res.status, path).toBe(503);
      expect(res.headers.get("retry-after")).toBe("60");
      expect(await res.json()).toMatchObject({ error_kind: "db_exporting" });
    }
  });

  it("still answers any other D1 error with a 500", async () => {
    const res = await app.request(
      "/admin/meetings/stale",
      { headers: AUTH },
      env("D1_ERROR: no such table: meetings"),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
  });
});
