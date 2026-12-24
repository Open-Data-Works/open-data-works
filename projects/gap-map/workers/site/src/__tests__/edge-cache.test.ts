import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index.js";

/** A stand-in for caches.default: keeps answers by address. */
function stubCache() {
  const kept = new Map<string, Response>();
  const cache = {
    match: vi.fn((r: Request) => Promise.resolve(kept.get(r.url)?.clone())),
    put: vi.fn((r: Request, res: Response) => Promise.resolve(void kept.set(r.url, res))),
  };
  vi.stubGlobal("caches", { default: cache });
  return cache;
}
const answer = (status = 200, cc = "public, max-age=60, s-maxage=300") =>
  vi.fn(() => Promise.resolve(new Response("{}", { status, headers: { "Cache-Control": cc } })));
const call = (api: () => Promise<Response>, path: string, method = "GET") =>
  worker.fetch(new Request(`https://site.test${path}`, { method }), {
    API_SVC: { fetch: api },
  } as unknown as Env);

afterEach(() => vi.unstubAllGlobals());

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
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("answers from the api when the cache fails", async () => {
    const cache = stubCache();
    cache.match.mockRejectedValue(new Error("down"));
    cache.put.mockRejectedValue(new Error("down"));
    expect((await call(answer(), "/v1/search?q=daphne")).status).toBe(200);
  });
});
