import { describe, expect, it } from "vitest";
import { MAX_CHECK_SAMPLE } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };

/** A D1 stand-in that records each statement and its binds and answers with `rows`. */
function env(rows: Record<string, unknown>[] = []) {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...binds: unknown[]) => ({
        all: () => {
          calls.push({ sql, binds });
          return Promise.resolve({ results: rows });
        },
      }),
    }),
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, calls };
}

describe("GET /admin/check-sample", () => {
  it("needs the admin key", async () => {
    const res = await app.request("/admin/check-sample?type=websites&seed=1&n=1", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("draws with one read-only statement and returns the rows with the key", async () => {
    const { env: e, calls } = env([{ row_id: 7, government_id: "1", url: "https://x.gov/" }]);
    const res = await app.request(
      "/admin/check-sample?type=essentials&seed=20261220&n=80&category=meetings",
      { headers: AUTH },
      e,
    );
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      type: "essentials",
      seed: 20261220,
      n: 80,
      category: "meetings",
      key: "key ((location id + 20261220) * 2654435761) mod 4294967291",
      rows: [{ row_id: 7 }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.binds).toEqual(["meetings", 80]);
    expect(calls[0]!.sql.trim()).toMatch(/^WITH\b/);
    expect(calls[0]!.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE)\b/i);
  });

  it("passes a meetings draw's platform and since as binds", async () => {
    const { env: e, calls } = env([{ row_id: 7 }]);
    const res = await app.request(
      "/admin/check-sample?type=meetings&seed=20261222&n=30&platform=civicclerk&since=2026-12-21T08:00:00Z",
      { headers: AUTH },
      e,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ since: "2026-12-21T08:00:00Z" });
    expect(calls[0]!.binds).toEqual(["civicclerk", "2026-12-21T08:00:00Z", 30]);
  });

  it("refuses a bad type, seed, size, category or platform without touching D1", async () => {
    for (const qs of [
      "type=everything&seed=1&n=1",
      "type=websites&seed=abc&n=1",
      "type=websites&seed=0&n=1",
      `type=websites&seed=1&n=${MAX_CHECK_SAMPLE + 1}`,
      "type=websites&seed=1&n=1.5",
      "type=essentials&seed=1&n=1&category=parks",
      "type=agenda_items&seed=1&n=1",
      "type=websites&seed=1&n=1&platform=legistar",
      "type=meetings&seed=1&n=1&platform=legistar",
      "type=meeting_sources&seed=1&n=1&platform=legistar&since=today",
    ]) {
      const { env: e, calls } = env();
      const res = await app.request(`/admin/check-sample?${qs}`, { headers: AUTH }, e);
      expect(res.status, qs).toBe(400);
      expect(calls, qs).toHaveLength(0);
    }
  });
});
