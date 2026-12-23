import { describe, it, expect } from "vitest";
import { app } from "../index.js";

function env(ok: boolean) {
  return {
    SOURCES: {} as R2Bucket,
    GAPMAP_DB: {
      prepare: () => ({
        run: () => (ok ? Promise.resolve({}) : Promise.reject(new Error("d1 down"))),
      }),
    } as unknown as D1Database,
  };
}

describe("api shell", () => {
  it("reports healthy when D1 answers", async () => {
    const res = await app.request("/health", {}, env(true));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", checks: { d1: { ok: true } } });
  });

  it("says when a stored file is not there, without turning red or giving its key", async () => {
    const SOURCES = { head: () => Promise.resolve(null) } as unknown as R2Bucket;
    const res = await app.request("/health", {}, { ...env(true), SOURCES });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ stored_files: { wastewater: "missing" } });
    expect(text).not.toMatch(/sources\/|[0-9a-f]{12}/);
  });

  it("reports degraded with 503 when D1 fails", async () => {
    const res = await app.request("/health", {}, env(false));
    expect(res.status).toBe(503);
  });

  it("returns JSON 404 for unknown routes", async () => {
    const res = await app.request("/v1/ledger", {}, env(true));
    expect(res.status).toBe(404);
  });
});
