import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
  it("forwards only the five public API paths", async () => {
    const { env: e, api } = env();
    for (const p of [
      "/v1/search?q=daphne",
      "/v1/coverage",
      "/v1/dictionary",
      "/v1/governments/161097",
      "/v1/governments/161097/export",
    ]) {
      expect(await (await call(e, p)).text()).toBe("api");
    }
    expect(api).toHaveBeenCalledTimes(5);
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
    // /admin is not a /v1 path: it is a static-file request (no file: the assets answer 404).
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

  it("forwards a POST to /v1/events (the analytics beacon) and nothing else that is not a GET", async () => {
    const { env: e, api } = env();
    const res = await call(e, "/v1/events", "POST");
    expect(await res.text()).toBe("api");
    expect(api).toHaveBeenCalledTimes(1);
    const get = await call(e, "/v1/events", "GET");
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    for (const p of ["/v1/events/", "/v1/events/x", "/v1/key-hash"]) {
      expect((await call(e, p, "POST")).status).not.toBe(200);
    }
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("answers 503 for the beacon too when the api binding fails", async () => {
    const { env: e } = env(vi.fn(() => Promise.reject(new Error("boom"))));
    expect((await call(e, "/v1/events", "POST")).status).toBe(503);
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

describe("government pages (/g/<id>)", () => {
  it("serves the app shell (/) for a well-formed id, with or without a trailing slash", async () => {
    const { env: e, assets } = env();
    for (const p of ["/g/161097", "/g/161097/", "/g/ab12"]) await call(e, p);
    expect(assets).toHaveBeenCalledTimes(3);
    for (const [req] of assets.mock.calls as unknown as [Request][])
      expect(new URL(req.url).pathname).toBe("/");
  });

  it("hands any other /g/ path to the assets unchanged, so it gets the 404 page", async () => {
    const { env: e, assets } = env();
    for (const p of ["/g/", "/g", "/g/a/b", "/g/bad%20id", `/g/${"1".repeat(21)}`])
      await call(e, p);
    const paths = (assets.mock.calls as unknown as [Request][]).map(
      ([r]) => new URL(r.url).pathname,
    );
    expect(paths).toEqual(["/g/", "/g", "/g/a/b", "/g/bad%20id", `/g/${"1".repeat(21)}`]);
  });
});

describe("static site files", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../../public");
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  const pages = readdirSync(dir).filter((f) => f.endsWith(".html"));
  const sources = [...pages, ...readdirSync(dir).filter((f) => f.endsWith(".js"))];

  it("never writes an email address in the page source (the contact address is built in JavaScript)", () => {
    for (const f of sources)
      expect(read(f), f).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
  });

  it("the beacon sets no cookie and reads no user agent, and the privacy page does not deny the analytics", () => {
    const beacon = read("analytics.js");
    expect(beacon).not.toMatch(/document\.cookie|userAgent|localStorage|\.referrer/);
    expect(beacon).toContain("doNotTrack");
    expect(beacon).toContain("globalPrivacyControl");
    const privacy = read("privacy.html").replace(/\s+/g, " ");
    expect(privacy).not.toMatch(/no tracking or analytics|Nothing is stored in your browser/i);
    expect(privacy).toMatch(/session storage/);
  });

  it("builds the contact address in layout.js from parts", () => {
    expect(read("layout.js")).toMatch(/CONTACT_PARTS\s*=\s*\["contact", "opendataworks\.org"\]/);
  });

  it("gives every page a footer, a skip link, a title, a description and link-preview tags", () => {
    expect(pages.sort()).toEqual(
      [
        "404.html",
        "about.html",
        "accessibility.html",
        "contact.html",
        "data.html",
        "index.html",
        "privacy.html",
        "terms.html",
      ].sort(),
    );
    for (const f of pages) {
      const h = read(f);
      expect(h, f).toContain('id="foot"');
      // Without JavaScript the footer still has the code link, licences and support line.
      if (f !== "index.html")
        for (const t of ["github.com/Open-Data-Works", "Apache-2.0", "CC0 1.0", "Support:"])
          expect(h, `${f} footer ${t}`).toContain(t);
      expect(h, f).toContain('class="skip"');
      expect(h, f).toMatch(/<title>[^<]+<\/title>/);
      for (const m of ["description", "og:title", "og:image", "twitter:card"])
        expect(h, `${f} ${m}`).toContain(m);
      expect(h, f).toContain("favicon.svg");
    }
  });

  it("lists every real page in sitemap.xml, and robots.txt allows all and points at it", () => {
    const sitemap = read("sitemap.xml");
    for (const f of pages.filter((p) => p !== "404.html" && p !== "index.html"))
      expect(sitemap).toContain(`https://opendataworks.org/${f.replace(".html", "")}<`);
    expect(sitemap).toContain("https://opendataworks.org/<");
    expect(sitemap).not.toContain("404");
    expect(read("robots.txt")).toMatch(/User-agent: \*\s+Allow: \//);
    expect(read("robots.txt")).toContain("Sitemap: https://opendataworks.org/sitemap.xml");
  });

  it("keeps the Data page's bulk section to 'Coming soon' and the licences it promises", () => {
    const h = read("data.html");
    expect(h).toMatch(/<h2 id="bulk">Bulk download<\/h2>\s*<p>Coming soon<\/p>/);
    expect(h).toContain("CC0");
    expect(h).toContain("CC BY 4.0");
    expect(h).toContain("Apache-2.0");
  });

  it("leaves the canonical address to the app (the shell serves / and every /g/<id>)", () => {
    expect(read("index.html")).not.toMatch(/rel="canonical"|og:url/);
    expect(read("app.js")).toContain("setCanonical(");
  });

  it("dates the Terms and Privacy pages", () => {
    for (const f of ["terms.html", "privacy.html"])
      expect(read(f)).toMatch(/Last updated: [A-Z][a-z]+ \d{1,2}, \d{4}/);
  });

  it("sets no cookies and loads nothing from another host", () => {
    for (const f of sources) {
      const text = read(f);
      expect(text, f).not.toMatch(/document\.cookie|localStorage/);
      // The beacon's random per-tab id is the one thing kept in the browser (sessionStorage,
      // cleared when the tab closes); the Privacy page says so.
      if (f !== "analytics.js") expect(text, f).not.toMatch(/sessionStorage/);
      expect(text, f).not.toMatch(
        /(?:src|href)="https?:\/\/(?!github\.com|creativecommons\.org|opendataworks\.org)/,
      );
    }
  });
});
