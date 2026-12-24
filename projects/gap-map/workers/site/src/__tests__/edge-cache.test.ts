import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index.js";

/** A stand-in for caches.default: keeps answers by address. */
function stubCache() {
  const kept = new Map<string, Response>();
  const cache = {
    match: vi.fn((r: Request) => Promise.resolve(kept.get(r.url)?.clone())),
    delete: vi.fn((r: Request) => Promise.resolve(kept.delete(r.url))),
    put: vi.fn((r: Request, res: Response) => Promise.resolve(void kept.set(r.url, res))),
  };
  vi.stubGlobal("caches", { default: cache });
  return cache;
}
const answer = (status = 200, cc = "public, max-age=60, s-maxage=300") =>
  vi.fn(() => Promise.resolve(new Response("{}", { status, headers: { "Cache-Control": cc } })));
const backup = () =>
  vi.fn(() => Promise.resolve(Response.json({ error_kind: "db_exporting" }, { status: 503 })));
/** The stored time of the latest takedown; null: it cannot be read; "": there is none. */
let takedown: string | null = "2026-01-01T00:00:00Z";
const EXPORTS = {
  get: (key: string) =>
    takedown === null
      ? Promise.reject(new Error("R2 down"))
      : Promise.resolve(
          takedown && key === "takedown-latest.json" ? Response.json({ at: takedown }) : null,
        ),
};
const call = (api: () => Promise<Response>, path: string, method = "GET") =>
  worker.fetch(new Request(`https://site.test${path}`, { method }), {
    API_SVC: { fetch: api },
    EXPORTS,
  } as unknown as Env);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  takedown = "2026-01-01T00:00:00Z";
});

describe("edge cache", () => {
  it("asks the api once for the same filters, in any order", async () => {
    stubCache();
    const api = answer();
    for (const q of ["state=AL&type=county", "type=county&state=AL", "state=AL&type=county"])
      expect((await call(api, `/v1/explore/count?${q}`)).status).toBe(200);
    expect(api).toHaveBeenCalledTimes(1);
    await call(api, "/v1/explore/count?state=CO");
    await call(api, "/v1/search?q=daphne");
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("does not let the zone keep an answer in the browser for hours", async () => {
    const cache = stubCache();
    cache.match.mockResolvedValue(
      new Response("{}", { headers: { "Cache-Control": "public, max-age=14400, s-maxage=300" } }),
    );
    const res = await call(answer(), "/v1/search?q=daphne");
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
    expect(await res.text()).toBe("{}");
  });

  it("keeps no error, no unmarked answer, no other path and no HEAD", async () => {
    const cache = stubCache();
    await call(answer(503), "/v1/search?q=daphne");
    await call(answer(429), "/v1/search?q=daphne");
    await call(answer(200, "public, max-age=60"), "/v1/search?q=daphne");
    await call(answer(), "/v1/governments/161097");
    await call(answer(), "/v1/explore/export");
    await call(answer(), "/v1/search?q=daphne", "HEAD");
    // Under /kept/ is only the copy for when the api fails (below).
    const fresh = cache.put.mock.calls.filter(([r]) => !r.url.includes("/kept/"));
    expect(fresh).toEqual([]);
  });

  it("answers from the api when the cache fails", async () => {
    const cache = stubCache();
    cache.match.mockRejectedValue(new Error("down"));
    cache.put.mockRejectedValue(new Error("down"));
    expect((await call(answer(), "/v1/search?q=daphne")).status).toBe(200);
  });
});

describe("the last kept copy", () => {
  const town = "/v1/governments/161097";
  const page = (body: string) =>
    vi.fn(() =>
      Promise.resolve(new Response(body, { headers: { "Cache-Control": "public, max-age=300" } })),
    );

  it("stands in for a town's page and meetings during the backup, and only then", async () => {
    stubCache();
    for (const path of [town, `${town}/meetings`]) {
      expect(await (await call(page("first"), path)).text()).toBe("first");
      const fresh = await call(page("second"), path);
      expect(await fresh.text()).toBe("second");
      expect(fresh.headers.get("X-Kept-Copy-From")).toBeNull();
      const res = await call(backup(), `${path}?x=1`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("second");
      expect(res.headers.get("X-Kept-Copy-From")).toMatch(/^\d{4}-/);
      expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
    }
  });

  it("covers no other failure, and passes the 503 on when there is no copy", async () => {
    stubCache();
    await call(page("kept"), town);
    for (const status of [429, 500, 503])
      expect((await call(answer(status), town)).status).toBe(status);
    expect((await call(backup(), "/v1/governments/1")).status).toBe(503);
    expect((await call(backup(), `${town}/export`)).status).toBe(503);
  });

  it("is dropped when the page is gone", async () => {
    stubCache();
    await call(page("kept"), town);
    expect((await call(answer(404), town)).status).toBe(404);
    expect((await call(backup(), town)).status).toBe(503);
  });

  it("is not shown when it was asked for before the latest takedown", async () => {
    stubCache();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-24T10:00:00Z");
    // Asked at 10:00, answered at 10:10: the takedown at 10:05 may have missed it.
    const slow = vi.fn(async () => {
      vi.setSystemTime("2026-12-24T10:10:00Z");
      return page("with the name")();
    });
    await call(slow, town);
    takedown = "2026-12-24T10:05:00Z";
    const res = await call(backup(), town);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("db_exporting");
    // A page read since is shown.
    await call(page("without"), town);
    expect(await (await call(backup(), town)).text()).toBe("without");
  });

  it("is not shown when the time of the latest takedown cannot be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubCache();
    await call(page("kept"), town);
    for (const unread of [null, "", "no time"]) {
      takedown = unread;
      expect((await call(backup(), town)).status).toBe(503);
    }
  });

  it("is not kept at the edge as a fresh answer", async () => {
    stubCache();
    await call(answer(), "/v1/search?q=daphne");
    const api = backup();
    vi.stubGlobal("caches", {
      default: {
        match: (r: Request) =>
          Promise.resolve(
            r.url.includes("/kept/")
              ? new Response("old", { headers: { "X-Kept-Copy-From": new Date().toISOString() } })
              : undefined,
          ),
        put: () => Promise.reject(new Error("nothing to keep")),
      },
    });
    expect(await (await call(api, "/v1/search?q=daphne")).text()).toBe("old");
    expect(api).toHaveBeenCalledTimes(1);
  });
});
