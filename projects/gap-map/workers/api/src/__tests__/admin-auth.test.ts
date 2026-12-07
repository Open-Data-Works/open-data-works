import { describe, it, expect } from "vitest";
import { app } from "../index.js";
import { keyHashes, sha256Hex, MIN_KEY_LENGTH } from "../middleware/admin-auth.js";
import { TRUST_PAGES_PUBLIC } from "../routes/trust.js";

const KEY = "k".repeat(MIN_KEY_LENGTH);

function env(vars: { ADMIN_SECRET?: string; ADMIN_KEY_SHA256?: string; TRUST_PAGES?: string }) {
  const db = {
    prepare: () => ({ bind: () => ({ all: () => Promise.resolve({ results: [] }) }) }),
  } as unknown as D1Database;
  return { GAPMAP_DB: db, SOURCES: {} as R2Bucket, ...vars };
}

const get = (token?: string) => ({
  headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
});

describe("admin auth", () => {
  it("accepts a key whose SHA-256 is listed, and refuses others", async () => {
    const e = env({ ADMIN_KEY_SHA256: `ab, ${(await sha256Hex(KEY)).toUpperCase()}` });
    expect((await app.request("/admin/sources", get(KEY), e)).status).toBe(200);
    expect((await app.request("/admin/sources", get(`${KEY}x`), e)).status).toBe(401);
    expect((await app.request("/admin/sources", get(), e)).status).toBe(401);
  });

  it("refuses a listed key shorter than the minimum", async () => {
    const short = "short-key";
    const e = env({ ADMIN_KEY_SHA256: await sha256Hex(short) });
    expect((await app.request("/admin/sources", get(short), e)).status).toBe(401);
  });

  it("refuses the retired legacy ADMIN_SECRET even when the worker still holds it", async () => {
    // The old worker secret leaked on 2026-10-09; the code must no longer read it.
    const legacy = "l".repeat(MIN_KEY_LENGTH);
    const e = env({ ADMIN_SECRET: legacy, ADMIN_KEY_SHA256: await sha256Hex(KEY) });
    expect((await app.request("/admin/sources", get(legacy), e)).status).toBe(401);
    expect((await app.request("/admin/sources", get(KEY), e)).status).toBe(200);
  });

  it("is off only when no hash is listed, whatever legacy secret is set", async () => {
    expect((await app.request("/admin/sources", get(), env({}))).status).toBe(200);
    expect(
      (await app.request("/admin/sources", get(), env({ ADMIN_SECRET: "old-secret" }))).status,
    ).toBe(200);
    expect(
      (await app.request("/admin/sources", get(), env({ ADMIN_KEY_SHA256: "not-a-hash" }))).status,
    ).toBe(200);
  });

  it("is closed, not off, with no hash listed once the trust pages are public", async () => {
    const e = env({ ADMIN_KEY_SHA256: "", TRUST_PAGES: TRUST_PAGES_PUBLIC });
    expect((await app.request("/admin/sources", get(), e)).status).toBe(404);
    expect((await app.request("/admin/sources", get(KEY), e)).status).toBe(404);
    const malformed = env({ ADMIN_KEY_SHA256: "not-a-hash", TRUST_PAGES: TRUST_PAGES_PUBLIC });
    expect((await app.request("/admin/sources", get(), malformed)).status).toBe(404);
  });

  it("parses the hash list, ignoring malformed entries", () => {
    expect(keyHashes({ ADMIN_KEY_SHA256: ` ${"A".repeat(64)} ,xyz,` })).toEqual(["a".repeat(64)]);
  });
});
