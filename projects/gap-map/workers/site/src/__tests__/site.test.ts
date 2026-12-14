import { describe, expect, it, vi } from "vitest";
import worker, { isPublicApiPath, type Env } from "../index.js";

function env(api = vi.fn(() => Promise.resolve(new Response("api")))) {
  const assets = vi.fn(() => Promise.resolve(new Response("asset")));
  return {
    api,
    assets,
    env: { API_SVC: { fetch: api }, ASSETS: { fetch: assets } } as unknown as Env,
  };
}
const call = (e: Env, path: string, method = "GET") =>
  worker.fetch(new Request(`https://site.test${path}`, { method }), e);

describe("gap-map-site", () => {
  it("forwards only the four public API paths", async () => {
    const { env: e, api } = env();
    for (const p of [
      "/v1/search?q=daphne",
      "/v1/coverage",
      "/v1/governments/161097",
      "/v1/governments/161097/export",
    ]) {
      expect(await (await call(e, p)).text()).toBe("api");
    }
    expect(api).toHaveBeenCalledTimes(4);
  });

  it("does not forward anything else under /v1 or /admin", async () => {
    const { env: e, api, assets } = env();
    for (const p of [
      "/v1/key-hash",
      "/v1/governments",
      "/v1/governments/1/other",
      "/v1/governments/a%2Fb",
    ]) {
      expect((await call(e, p)).status).toBe(404);
    }
    // /admin is not a /v1 path: it is a static-file request, answered by the SPA fallback.
    expect(await (await call(e, "/admin/status")).text()).toBe("asset");
    expect(api).not.toHaveBeenCalled();
    expect(assets).toHaveBeenCalledTimes(1);
  });

  it("is read-only", async () => {
    const { env: e, api } = env();
    const res = await call(e, "/v1/search?q=daphne", "POST");
    expect(res.status).toBe(405);
    expect(api).not.toHaveBeenCalled();
  });

  it("answers 503, not a stack trace, when the api binding fails", async () => {
    const { env: e } = env(vi.fn(() => Promise.reject(new Error("boom"))));
    const res = await call(e, "/v1/search?q=daphne");
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("boom");
  });

  it("matches the path allow-list strictly", () => {
    expect(isPublicApiPath("/v1/governments/161097")).toBe(true);
    expect(isPublicApiPath("/v1/governments/161097/")).toBe(false);
    expect(isPublicApiPath("/v1/governments/../admin")).toBe(false);
  });
});
