import { describe, it, expect, vi, afterEach } from "vitest";
import { app } from "../index.js";
import { sha256Hex, MIN_KEY_LENGTH } from "../middleware/admin-auth.js";

const KEY = "proxy-injected-test-key-".padEnd(MIN_KEY_LENGTH + 8, "z");

function env(vars: { ADMIN_KEY_SHA256?: string } = {}) {
  const db = {
    prepare: () => ({ bind: () => ({ all: () => Promise.resolve({ results: [] }) }) }),
  } as unknown as D1Database;
  return { GAPMAP_DB: db, SOURCES: {} as R2Bucket, ...vars };
}

const withAuth = (header?: string) => ({
  headers: header === undefined ? {} : { Authorization: header },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /v1/key-hash", () => {
  it("returns the SHA-256 of the presented bearer, matching the auth check's hash", async () => {
    const res = await app.request("/v1/key-hash", withAuth(`Bearer ${KEY}`), env());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({ sha256: await sha256Hex(KEY), length_ok: true });
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  it("is open even when admin keys are configured, and its hash unlocks /admin", async () => {
    const other = await sha256Hex("o".repeat(MIN_KEY_LENGTH));
    const res = await app.request(
      "/v1/key-hash",
      withAuth(`Bearer ${KEY}`),
      env({ ADMIN_KEY_SHA256: other }),
    );
    expect(res.status).toBe(200);
    const { sha256 } = await res.json<{ sha256: string }>();
    const enrolled = env({ ADMIN_KEY_SHA256: `${other},${sha256}` });
    const admin = await app.request("/admin/sources", withAuth(`Bearer ${KEY}`), enrolled);
    expect(admin.status).toBe(200);
  });

  it("flags a key shorter than the auth minimum", async () => {
    const res = await app.request("/v1/key-hash", withAuth("Bearer short"), env());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sha256: await sha256Hex("short"), length_ok: false });
  });

  it("returns 400 without a bearer token", async () => {
    for (const header of [undefined, "", "Bearer ", "Basic abc", `bearer ${KEY}`]) {
      const res = await app.request("/v1/key-hash", withAuth(header), env());
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).not.toContain(KEY);
    }
  });

  it("never logs the token", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    await app.request("/v1/key-hash", withAuth(`Bearer ${KEY}`), env());
    await app.request("/v1/key-hash", withAuth(`bearer ${KEY}`), env());
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).toContain("key-hash requested");
    expect(logged).not.toContain(KEY);
    expect(logged).not.toContain(await sha256Hex(KEY));
  });
});
