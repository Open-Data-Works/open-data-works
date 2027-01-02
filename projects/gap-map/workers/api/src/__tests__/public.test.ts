import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({
  searchGovernments: vi.fn(),
  governmentProfile: vi.fn(),
  governmentMeetings: vi.fn(),
  exportGovernment: vi.fn(),
  publishedTitles: vi.fn(),
}));
vi.mock("@gap-map/core", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  ...core,
}));

import { app, type Env } from "../index.js";
import { resetPublicLimits } from "../middleware/public-limit.js";
import { EXPORT_PER_MINUTE, SEARCH_PER_MINUTE, publicRouteDocs } from "../routes/public.js";
import { SHARED_ANSWER_MS, SHARED_WAIT_MS, resetSharedAnswers } from "../shared-answers.js";

const env = { GAPMAP_DB: {} as D1Database, SOURCES: {} as R2Bucket } satisfies Env;
const get = async (path: string, ip = "1.1.1.1"): Promise<Response> =>
  app.request(path, { headers: { "cf-connecting-ip": ip } }, env);

beforeEach(() => {
  resetSharedAnswers();
  resetPublicLimits();
  vi.resetAllMocks();
});

describe("GET /v1/search", () => {
  it("needs 3+ characters and does not touch the database", async () => {
    for (const q of ["", "ab", "a b", "%%"]) {
      const res = await get(`/v1/search?q=${encodeURIComponent(q)}`);
      expect(res.status).toBe(400);
    }
    expect((await get("/v1/search")).status).toBe(400);
    expect(core.searchGovernments).not.toHaveBeenCalled();
  });

  it("returns results with a short cache", async () => {
    core.searchGovernments.mockResolvedValue([{ id: "1", label: "City of Daphne, Alabama" }]);
    const res = await get("/v1/search?q=daphne");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=60");
    expect(await res.json()).toEqual({
      query: "daphne",
      results: [{ id: "1", label: "City of Daphne, Alabama" }],
    });
  });

  it("caps the echoed query", async () => {
    core.searchGovernments.mockResolvedValue([]);
    const res = await get(`/v1/search?q=${"a".repeat(500)}`);
    expect((await res.json<{ query: string }>()).query).toHaveLength(60);
  });

  it("answers 429 with Retry-After past the limit, per client", async () => {
    core.searchGovernments.mockResolvedValue([]);
    for (let i = 0; i < SEARCH_PER_MINUTE; i++) {
      expect((await get("/v1/search?q=daphne")).status).toBe(200);
    }
    const limited = await get("/v1/search?q=daphne");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await get("/v1/search?q=daphne", "2.2.2.2")).status).toBe(200);
  });

  it("needs no admin key", async () => {
    core.searchGovernments.mockResolvedValue([]);
    expect((await get("/v1/search?q=daphne")).status).toBe(200);
  });
});

describe("GET /v1/governments/:id", () => {
  it("returns the profile", async () => {
    core.governmentProfile.mockResolvedValue({ id: "161097", sections: [] });
    const res = await get("/v1/governments/161097");
    expect(res.status).toBe(200);
    expect(core.governmentProfile).toHaveBeenCalledWith(env.GAPMAP_DB, "161097", expect.any(Date), {
      bridges: expect.objectContaining({ source: "fhwa_nbi" }) as unknown,
      grants: expect.objectContaining({ source: "usaspending_grants" }) as unknown,
      turnout: expect.objectContaining({ source: "eac_eavs" }) as unknown,
      libraries: expect.objectContaining({ source: "imls_pls" }) as unknown,
      hud: expect.objectContaining({ source: "hud_cpd_formula" }) as unknown,
      electric: expect.objectContaining({ source: "eia_861" }) as unknown,
      transit: expect.objectContaining({ source: "fta_ntd" }) as unknown,
      property_tax: expect.objectContaining({ source: "state_property_tax" }) as unknown,
      pensions: expect.objectContaining({ source: "state_pensions" }) as unknown,
      census_pensions: expect.objectContaining({ source: "census_aspp" }) as unknown,
      california_returns: expect.objectContaining({ source: "state_pensions" }) as unknown,
    });
    expect(res.headers.get("cache-control")).toContain("max-age=300");
  });

  it("is 404 for an unknown government and for ids that are not Census ids", async () => {
    core.governmentProfile.mockResolvedValue(null);
    expect((await get("/v1/governments/999999")).status).toBe(404);
    core.governmentProfile.mockClear();
    for (const id of ["a'b", "x".repeat(40), "1%201"]) {
      expect((await get(`/v1/governments/${encodeURIComponent(id)}`)).status).toBe(404);
    }
    expect(core.governmentProfile).not.toHaveBeenCalled();
  });
});

describe("GET /v1/governments/:id/meetings", () => {
  it("returns the meetings page, 404 for an unknown or malformed id", async () => {
    core.governmentMeetings.mockResolvedValue({ id: "1", total: 3, bodies: [] });
    const res = await get("/v1/governments/1/meetings");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=300");
    expect(await res.json()).toEqual({ id: "1", total: 3, bodies: [] });
    core.governmentMeetings.mockResolvedValue(null);
    expect((await get("/v1/governments/2/meetings")).status).toBe(404);
    expect((await get("/v1/governments/a-b/meetings")).status).toBe(404);
    expect(core.governmentMeetings).toHaveBeenCalledTimes(2);
  });
});

describe("GET /v1/governments/:id/export", () => {
  it("streams the zip as an attachment", async () => {
    core.exportGovernment.mockResolvedValue({
      filename: "city-of-daphne-al.zip",
      zip: new Uint8Array([0x50, 0x4b, 3, 4]),
    });
    const res = await get("/v1/governments/1/export");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(core.exportGovernment).toHaveBeenCalledWith(env.GAPMAP_DB, "1", {
      bridges: expect.objectContaining({ source: "fhwa_nbi" }) as unknown,
      grants: expect.objectContaining({ source: "usaspending_grants" }) as unknown,
      turnout: expect.objectContaining({ source: "eac_eavs" }) as unknown,
      libraries: expect.objectContaining({ source: "imls_pls" }) as unknown,
      hud: expect.objectContaining({ source: "hud_cpd_formula" }) as unknown,
      electric: expect.objectContaining({ source: "eia_861" }) as unknown,
      transit: expect.objectContaining({ source: "fta_ntd" }) as unknown,
      property_tax: expect.objectContaining({ source: "state_property_tax" }) as unknown,
      pensions: expect.objectContaining({ source: "state_pensions" }) as unknown,
      census_pensions: expect.objectContaining({ source: "census_aspp" }) as unknown,
      california_returns: expect.objectContaining({ source: "state_pensions" }) as unknown,
    });
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="city-of-daphne-al.zip"',
    );
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0x50, 0x4b, 3, 4]));
  });

  it("is 404 for an unknown government and rate-limited tighter than search", async () => {
    core.exportGovernment.mockResolvedValue(null);
    expect((await get("/v1/governments/999999/export")).status).toBe(404);
    resetPublicLimits();
    core.exportGovernment.mockResolvedValue({ filename: "x.zip", zip: new Uint8Array(1) });
    for (let i = 0; i < EXPORT_PER_MINUTE; i++) await get("/v1/governments/1/export");
    expect((await get("/v1/governments/1/export")).status).toBe(429);
    expect(EXPORT_PER_MINUTE).toBeLessThan(SEARCH_PER_MINUTE);
  });
});

describe("public routes are read-only", () => {
  it("rejects POST", async () => {
    const res = await app.request("/v1/search?q=daphne", { method: "POST" }, env);
    expect(res.status).toBe(404);
  });
});

describe("GET /v1/coverage", () => {
  const value = {
    as_of: "2026-12-24T05:43:00.000Z",
    total: 38736,
    items: [{ key: "website", label: "with a website", count: 25520 }],
  };
  /** Any use of the database is a failure: a page view must never start the counts. */
  const noDb = new Proxy({} as D1Database, {
    get: (_, use) => {
      throw new Error(`GET /v1/coverage used the database (${String(use)})`);
    },
  });
  const ask = async (read: () => Promise<unknown>, ip = "1.1.1.1"): Promise<Response> =>
    app.request(
      "/v1/coverage",
      { headers: { "cf-connecting-ip": ip } },
      { ...env, GAPMAP_DB: noDb, EXPORTS: { get: read } as unknown as R2Bucket },
    );
  const object = (v: unknown) => ({ json: () => Promise.resolve(v) });

  it("returns the stored counts with their date: 100 first requests, one read, no database", async () => {
    const read = vi.fn(() => Promise.resolve(object(value)));
    const all = await Promise.all(Array.from({ length: 100 }, (_, i) => ask(read, `9.9.9.${i}`)));
    for (const res of all) {
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(value);
    }
    expect(all[0]!.headers.get("cache-control")).toContain("max-age=900");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("says not counted yet without a count, and asks again next time", async () => {
    for (const read of [
      () => Promise.resolve(null),
      () => Promise.resolve(object({ total: "many" })),
      () => Promise.reject(new Error("R2 down")),
    ]) {
      const res = await ask(read);
      expect(res.status).toBe(503);
      expect(await res.text()).toContain("Not counted yet");
    }
    expect((await app.request("/v1/coverage", {}, { ...env, GAPMAP_DB: noDb })).status).toBe(503);
    expect((await ask(() => Promise.resolve(object(value)))).status).toBe(200);
  });
});

describe("GET /v1/search, shared answers", () => {
  afterEach(() => vi.useRealTimers());
  const search = (q: string, i = 0) => get(`/v1/search?q=${encodeURIComponent(q)}`, `9.9.9.${i}`);

  it("answers 100 parallel first requests with one database read", async () => {
    let answer = (_: unknown[]) => {};
    core.searchGovernments.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const asked = Array.from({ length: 100 }, (_, i) => search(i % 2 ? "Daphne" : "daphne", i));
    await vi.waitFor(() => expect(core.searchGovernments).toHaveBeenCalled());
    answer([{ id: "1" }]);
    const bodies = await Promise.all(asked.map(async (r) => (await r).json<{ query: string }>()));
    expect(core.searchGovernments).toHaveBeenCalledTimes(1);
    // Each keeps its own spelling.
    expect(bodies[0]).toEqual({ query: "daphne", results: [{ id: "1" }] });
    expect(bodies[1]).toEqual({ query: "Daphne", results: [{ id: "1" }] });
    expect((await search("daphne")).headers.get("cache-control")).toContain("s-maxage=300");
  });

  it("reads again after five minutes, for another name, and after a failure", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-24T00:00:00Z"), toFake: ["Date"] });
    core.searchGovernments.mockResolvedValue([]);
    await search("daphne");
    vi.setSystemTime(Date.now() + SHARED_ANSWER_MS - 1);
    await search("daphne");
    expect(core.searchGovernments).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 1);
    await search("daphne");
    expect(core.searchGovernments).toHaveBeenCalledTimes(2);
    core.searchGovernments.mockRejectedValue(new Error("D1 DB is overloaded"));
    const failed = await Promise.all([search("mobile", 1), search("mobile", 2)]);
    for (const res of failed) expect(res.status).toBe(503);
    expect(core.searchGovernments).toHaveBeenCalledTimes(3); // shared, not repeated
    core.searchGovernments.mockResolvedValue([]);
    expect((await search("mobile")).status).toBe(200);
  });

  it("shares a slow read to its end: a busy database is not asked twice", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    core.searchGovernments.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 55_000));
      return [];
    });
    const asked = Array.from({ length: 20 }, (_, i) => search("daphne", i));
    await vi.advanceTimersByTimeAsync(55_000);
    for (const r of asked) expect((await r).status).toBe(200);
    expect(core.searchGovernments).toHaveBeenCalledTimes(1);
  });

  it("gives up on a read that never settles, and starts one new read, not one each", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    core.searchGovernments.mockImplementationOnce(() => new Promise(() => {}));
    core.searchGovernments.mockResolvedValue([]);
    void search("daphne");
    const others = Array.from({ length: 20 }, (_, i) => search("daphne", i + 1));
    await vi.advanceTimersByTimeAsync(SHARED_WAIT_MS);
    for (const r of others) expect((await r).status).toBe(200);
    expect(core.searchGovernments).toHaveBeenCalledTimes(2);
  });
});

describe("rate limit binding", () => {
  const withBinding = (limit: (a: { key: string }) => Promise<{ success: boolean }>) =>
    ({ ...env, SEARCH_LIMITER: { limit } }) as Env;
  const call = (e: Env) =>
    app.request("/v1/search?q=daphne", { headers: { "cf-connecting-ip": "5.5.5.5" } }, e);

  it("lets the binding decide, keyed by client address", async () => {
    core.searchGovernments.mockResolvedValue([]);
    const limit = vi.fn(() => Promise.resolve({ success: false }));
    const res = await call(withBinding(limit));
    expect(res.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "5.5.5.5" });
    expect(core.searchGovernments).not.toHaveBeenCalled();
    limit.mockResolvedValue({ success: true });
    expect((await call(withBinding(limit))).status).toBe(200);
  });

  it("falls back to the isolate limiter when the binding throws", async () => {
    core.searchGovernments.mockResolvedValue([]);
    const limit = vi.fn(() => Promise.reject(new Error("binding down")));
    for (let i = 0; i < SEARCH_PER_MINUTE; i++)
      expect((await call(withBinding(limit))).status).toBe(200);
    expect((await call(withBinding(limit))).status).toBe(429);
  });
});

describe("GET /v1/dictionary", () => {
  it("documents every public route with its real limit, and every section", async () => {
    const res = await get("/v1/dictionary");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
    const body = JSON.parse(await res.text()) as {
      rate_limit: { window_seconds: number };
      routes: { path: string; per_minute: number }[];
      sections: { id: string }[];
      meeting_platforms: { id: string; checked_on: string }[];
    };
    expect(body.meeting_platforms.map((p) => p.id)).toContain("civicweb");
    expect(body.rate_limit.window_seconds).toBe(60);
    expect(body.routes.find((r) => r.path === "/v1/search")?.per_minute).toBe(SEARCH_PER_MINUTE);
    expect(body.routes.find((r) => r.path === "/v1/governments/{id}/export")?.per_minute).toBe(
      EXPORT_PER_MINUTE,
    );
    expect(body.sections.map((s) => s.id)).toContain("meetings");
  });

  it("documents exactly the routes the router serves", () => {
    const docs = publicRouteDocs().map((r) => `${r.method} ${r.path.replace(/\{id\}/g, ":id")}`);
    const served = app.routes
      .filter((r) => r.path.startsWith("/v1/") && ["GET", "POST"].includes(r.method))
      .map((r) => `${r.method} ${r.path.replace(/\/$/, "")}`);
    for (const p of docs) expect(served).toContain(p);
    // The admin key check and the site's analytics beacon are not part of the public data API.
    const undocumented = ["GET /v1/key-hash", "POST /v1/events"];
    for (const p of served.filter((p) => !undocumented.includes(p))) expect(docs).toContain(p);
  });

  it("is rate limited like the others", async () => {
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await get("/v1/dictionary", "9.9.9.9")).status;
    expect(last).toBe(429);
  });
});

describe("GET /v1/agenda-items/titles", () => {
  it("answers the published titles of the ids asked for, and refuses anything else", async () => {
    core.publishedTitles.mockResolvedValue({ "7": "Cameras" });
    const res = await get("/v1/agenda-items/titles?ids=7,8,7");
    expect(await res.json()).toEqual({ titles: { "7": "Cameras" } });
    expect(res.headers.get("cache-control")).toContain("max-age=300");
    expect(core.publishedTitles).toHaveBeenCalledWith(env.GAPMAP_DB, [7, 8]);
    for (const q of ["", "?ids=", "?ids=x", "?ids=1%20OR%201"])
      expect((await get(`/v1/agenda-items/titles${q}`)).status).toBe(400);
    expect(core.publishedTitles).toHaveBeenCalledTimes(1);
  });
});
