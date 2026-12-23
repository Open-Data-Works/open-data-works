import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXPORT_KINDS,
  NIGHTLY_FILE_NAMES,
  NUMBER_DATASETS,
  REPORT_HONEYPOT_FIELD,
  REPORT_KINDS,
  REPORT_KIND_LABELS,
  REPORT_NOTE_MAX,
  REPORT_SECTIONS,
  REPORT_URL_MAX,
  SECTION_IDS,
  SITE_FONT_PRELOADS,
  SITE_FOOTER_HTML,
  SITE_HEAD_FONTS_HTML,
  SITE_HEADER_HTML,
  SITE_NAV,
  renderAccuracyPage,
} from "@gap-map/core";
import { renderFindingsPage } from "../findings-page.js";
import worker, { isPublicApiPath, type Env } from "../index.js";

/** A tiny R2 bucket: key → bytes. */
function bucket(objects: Record<string, string>) {
  const found = (key: string) => {
    const body = objects[key];
    return body === undefined
      ? null
      : { size: body.length, httpEtag: `"${key}"`, body: new Response(body).body };
  };
  return {
    get: vi.fn((key: string) => {
      const o = found(key);
      return Promise.resolve(o && { ...o, json: () => Promise.resolve(JSON.parse(objects[key]!)) });
    }),
    head: vi.fn((key: string) => Promise.resolve(found(key))),
  };
}

function env(
  api = vi.fn(() => Promise.resolve(new Response("api"))),
  objects: Record<string, string> = {},
) {
  const assets = vi.fn(() => Promise.resolve(new Response("asset")));
  const exports = bucket(objects);
  return {
    api,
    assets,
    exports,
    env: {
      API_SVC: { fetch: api },
      ASSETS: { fetch: assets },
      EXPORTS: exports,
    } as unknown as Env,
  };
}
/** The edge cache, empty and keeping nothing; the test that needs one stubs its own. */
const noCache = {
  default: { match: () => Promise.resolve(undefined), put: () => Promise.resolve() },
};
beforeEach(() => void vi.stubGlobal("caches", noCache));
const waiting: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => void waiting.push(p),
  passThroughOnException: () => undefined,
  props: {},
} as unknown as ExecutionContext;
const call = (e: Env, path: string, method = "GET") =>
  worker.fetch(new Request(`https://site.test${path}`, { method }), e, ctx);

describe("gap-map-site", () => {
  it("forwards only the public API paths", async () => {
    const { env: e, api } = env();
    for (const p of [
      "/v1/search?q=daphne",
      "/v1/coverage",
      "/v1/dictionary",
      "/v1/governments/161097",
      "/v1/governments/161097/export",
      "/v1/explore/options",
      "/v1/explore/count?state=AL",
      "/v1/explore/export?state=AL&format=json",
      `/v1/explore/download/${"a".repeat(48)}`,
      "/v1/governments/161097/meetings",
      "/v1/governments/161097/agenda",
      "/v1/reports",
      "/v1/reports?government=161097",
    ]) {
      expect(await (await call(e, p)).text()).toBe("api");
    }
    expect(api).toHaveBeenCalledTimes(13);
  });

  it("does not forward anything else under /v1 or /admin", async () => {
    const { env: e, api, assets } = env();
    for (const p of [
      "/v1/key-hash",
      "/v1/governments",
      "/v1/governments/1/other",
      "/v1/governments/a%2Fb",
      "/v1/explore",
      "/v1/explore/download/short",
      `/v1/explore/download/${"A".repeat(48)}`,
      "/v1/explore/other",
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

  it("accepts POST only for an emailed-export request, and nothing else for that path", async () => {
    const { env: e, api } = env();
    expect((await call(e, "/v1/explore/requests", "POST")).status).toBe(200);
    expect(api).toHaveBeenCalledTimes(1);
    for (const m of ["GET", "PUT", "DELETE"]) {
      const res = await call(e, "/v1/explore/requests", m);
      expect(res.status, m).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    for (const p of ["/v1/explore/count", "/v1/explore/export", "/v1/explore/options"]) {
      expect((await call(e, p, "POST")).status, p).toBe(405);
    }
    expect((await call(e, "/v1/key-hash", "POST")).status).toBe(404);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("forwards a report (POST) and the public reports list (GET), nothing else there", async () => {
    const { env: e, api } = env();
    expect(await (await call(e, "/v1/reports", "POST")).text()).toBe("api");
    expect(await (await call(e, "/v1/reports", "GET")).text()).toBe("api");
    for (const m of ["PUT", "DELETE", "PATCH"]) {
      const res = await call(e, "/v1/reports", m);
      expect(res.status, m).toBe(405);
      expect(res.headers.get("allow")).toBe("GET, HEAD, POST");
    }
    for (const p of ["/v1/reports/1", "/v1/reports/"])
      expect((await call(e, p, "POST")).status, p).not.toBe(200);
    expect((await call(e, "/v1/governments/1/meetings", "POST")).status).toBe(405);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("serves the app shell for a town's meetings list and the reports page", async () => {
    const { env: e, assets } = env();
    for (const p of ["/g/161097/meetings", "/g/161097/meetings/", "/reports", "/reports/"]) {
      expect(await (await call(e, p)).text(), p).toBe("asset");
      const req = (assets.mock.calls.at(-1) as unknown as [Request])[0];
      expect(new URL(req.url).pathname, p).toBe("/");
    }
    // Anything else below /g/<id>/ goes to the assets as asked (no such file: 404).
    await call(e, "/g/161097/other");
    const req = (assets.mock.calls.at(-1) as unknown as [Request])[0];
    expect(new URL(req.url).pathname).toBe("/g/161097/other");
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

  it("the beacon counts a download by its kind only, whole files from the Data page included", async () => {
    // analytics.js is a plain browser module with no types: imported by a computed path.
    const path = "../../public/analytics.js";
    const { exportKind } = (await import(/* @vite-ignore */ path)) as {
      exportKind: (href: string) => string | null;
    };
    const links = [...read("data.html").matchAll(/href="(\/data\/[^"]+)"/g)].map((m) => m[1]!);
    const zips = links.filter((h) => h.endsWith(".zip"));
    expect(zips.length).toBeGreaterThanOrEqual(6);
    for (const h of zips) expect(exportKind(h), h).toBe("whole_file");
    expect(exportKind("/data/latest/manifest.json")).toBeNull();
    expect(exportKind("/data/2026-12-14/odw-finance-csv.zip")).toBe("whole_file");
    expect(exportKind("/v1/governments/161097/export")).toBe("government");
    expect(exportKind("/v1/explore/export?state=TX&format=csv")).toBe("list");
    expect(exportKind("/explore")).toBeNull();
    expect(exportKind("https://example.gov/data/x/y.zip")).toBeNull();
    expect(exportKind("/topics/data-centers.csv")).toBe("topic");
    const kinds = [...read("analytics.js").matchAll(/return "([a-z_]+)";/g)].map((m) => m[1]!);
    expect([...new Set(kinds)].sort()).toEqual(Object.keys(EXPORT_KINDS).sort());
  });

  it("makes no funding claim that is not true, and About has a Support section with funding.json and contact", () => {
    for (const f of sources) {
      const text = read(f).replace(/\s+/g, " ");
      expect(text, f).not.toMatch(/funded by|grants and donations|donations? (are|is) welcome/i);
    }
    const about = read("about.html").replace(/\s+/g, " ");
    expect(about).toContain('id="support"');
    expect(about).toContain('href="/funding.json"');
    expect(about).toMatch(/no funding channel yet/);
    const support = about.slice(about.indexOf('id="support"'));
    expect(support).toContain('href="/contact"');
    // The footer on every page (static HTML, also on /findings and /accuracy) points at it.
    expect(SITE_FOOTER_HTML).toContain('href="/about#support"');
  });

  it("keeps the footer positive: no 'no funding' line, licences moved to /data (ruling odw-site-design-2026-12-20)", () => {
    const footer = (h: string) =>
      h.slice(h.indexOf('<footer class="foot"'), h.indexOf("</footer>"));
    for (const h of [SITE_FOOTER_HTML, ...pages.map(read), renderFindingsPage()]) {
      const foot = footer(h).replace(/\s+/g, " ");
      expect(foot).not.toMatch(/no funding|one maintainer|Apache-2\.0|CC0|CC BY/i);
      expect(foot).toContain(
        'Free to reuse (<a href="/data#license">licenses</a>) · <a href="/contact">Report an error</a> · <a href="/about#support">Support this work</a>',
      );
    }
    expect(read("data.html")).toContain('id="license"');
  });

  it("gives every page the same static header and footer, with the font preloads (core/src/site-chrome.ts)", () => {
    for (const [name, h] of [
      ...pages.map((f) => [f, read(f)] as const),
      ["/findings", renderFindingsPage()] as const,
    ]) {
      expect(h, name).toContain(SITE_HEADER_HTML);
      expect(h, name).toContain(SITE_FOOTER_HTML);
      expect(h, name).toContain(SITE_HEAD_FONTS_HTML);
      expect(h.indexOf(SITE_HEAD_FONTS_HTML), name).toBeLessThan(h.indexOf("/style.css"));
    }
  });

  it("draws the same header links in layout.js as the static header, Menu notes included", () => {
    const js = read("layout.js");
    for (const n of SITE_NAV)
      expect(js).toContain(`["${n.href}", "${n.label}", "${n.description}"]`);
    expect(js.match(/^ {2}\["\//gm)).toHaveLength(SITE_NAV.length);
    // The Menu sheet closes by Escape, the scrim and Close, and keeps focus inside while open.
    for (const t of ['"Escape"', "e.target === sheet", '"Close"', '"Tab"', "button.focus()"])
      expect(js).toContain(t);
  });

  it("self-hosts its fonts: no request to Google, every font file and its OFL licence are in /fonts", () => {
    const all: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true }))
        if (e.isDirectory()) walk(join(d, e.name));
        else if (/\.(html|js|css|json|txt|xml)$/.test(e.name)) all.push(join(d, e.name));
    };
    walk(dir);
    for (const f of all)
      expect(readFileSync(f, "utf8"), f).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    const css = read("style.css");
    const urls = [...css.matchAll(/url\((\/fonts\/[^)]+)\)/g)].map((m) => m[1]!);
    expect(urls.length).toBe(6);
    for (const u of [...urls, ...SITE_FONT_PRELOADS]) {
      expect(u).toMatch(/\.woff2$/);
      expect(statSync(join(dir, u)).size, u).toBeGreaterThan(10_000);
    }
    for (const p of SITE_FONT_PRELOADS) expect(urls).toContain(p);
    expect(css.match(/font-display: swap/g)).toHaveLength(6);
    for (const fam of ["atkinson-hyperlegible-next", "schibsted-grotesk", "spline-sans-mono"])
      expect(read(`fonts/${fam}-OFL.txt`)).toContain("SIL Open Font License, Version 1.1");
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
        "accuracy.html",
        "contact.html",
        "data.html",
        "explore.html",
        "index.html",
        "privacy.html",
        "terms.html",
      ].sort(),
    );
    for (const f of pages) {
      const h = read(f);
      expect(h, f).toContain('id="foot"');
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

  it("lists /explore and a state link for every state in sitemap.xml", () => {
    const sitemap = read("sitemap.xml");
    const states = [...sitemap.matchAll(/explore\?state=([A-Z]{2})</g)].map((m) => m[1]);
    expect(states).toHaveLength(51);
    expect(new Set(states).size).toBe(51);
  });

  it("builds Explore's form from the API options, not from lists written in the page", () => {
    const js = read("explore.js");
    expect(js).toContain("/v1/explore/options");
    expect(js).not.toMatch(/Alabama|meetings|legistar|civicplus/);
  });

  it("links every published data file from the Data page, with a Cite block, and keeps the licences", () => {
    const h = read("data.html");
    expect(h).not.toContain("Coming soon");
    for (const f of NIGHTLY_FILE_NAMES) expect(h).toContain(`href="/data/latest/${f}"`);
    expect(h).toMatch(/<h2 id="cite">/);
    expect(h).toContain("Concept DOI");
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

  describe("/data/*: the nightly public files", () => {
    const objects = {
      "latest.json": JSON.stringify({ date: "2026-12-14" }),
      "2026-12-14/odw-finance-csv.zip": "zipbytes",
      "2026-12-14/manifest.json": '{"build_date":"2026-12-14"}',
      "2026-12-01/odw-finance-csv.zip": "oldzip",
      "2026-12-01/manifest.json": "{}",
      "2026-12-02/odw-finance-csv.zip": "half-uploaded",
    };

    it("serves latest through the pointer, and a dated folder by name", async () => {
      const { env: e } = env(undefined, objects);
      const latest = await call(e, "/data/latest/odw-finance-csv.zip");
      expect(latest.status).toBe(200);
      expect(await latest.text()).toBe("zipbytes");
      expect(latest.headers.get("content-type")).toBe("application/zip");
      expect(latest.headers.get("content-disposition")).toContain('filename="odw-finance-csv.zip"');
      expect(latest.headers.get("x-data-date")).toBe("2026-12-14");
      expect(latest.headers.get("cache-control")).toBe("public, max-age=300");
      const dated = await call(e, "/data/2026-12-01/odw-finance-csv.zip");
      expect(await dated.text()).toBe("oldzip");
      expect(dated.headers.get("cache-control")).toBe("public, max-age=300");
      const manifest = await call(e, "/data/latest/manifest.json");
      expect(manifest.headers.get("content-type")).toContain("application/json");
      expect(manifest.headers.get("access-control-allow-origin")).toBe("*");
    });

    it("does not serve a folder whose manifest was never written (a failed upload)", async () => {
      const { env: e } = env(undefined, objects);
      expect((await call(e, "/data/2026-12-02/odw-finance-csv.zip")).status).toBe(404);
    });

    it("answers HEAD without a body", async () => {
      const { env: e } = env(undefined, objects);
      const r = await call(e, "/data/latest/odw-finance-csv.zip", "HEAD");
      expect(r.status).toBe(200);
      expect(r.headers.get("content-length")).toBe("8");
      expect(await r.text()).toBe("");
    });

    it("reads only published names in real dated or latest folders, never other keys", async () => {
      const { env: e, exports } = env(undefined, {
        ...objects,
        "state.json": "{}",
        "index.json": "{}",
      });
      for (const p of [
        "/data/latest/state.json",
        "/data/latest/latest.json",
        "/data/latest/index.json",
        "/data/2026-02-30/manifest.json",
        "/data/x/manifest.json",
        "/data/latest/odw-meetings-csv.zip",
        "/data/latest/a/b",
        "/data/latest/%2e%2e%2fstate.json",
      ]) {
        expect((await call(e, p)).status, p).toBe(404);
      }
      // Only the pointer and the one published name that passed the checks were ever read.
      const read = exports.get.mock.calls.map((c) => c[0]);
      expect(new Set(read)).toEqual(new Set(["latest.json", "2026-12-14/odw-meetings-csv.zip"]));
    });

    it("serves the Zenodo record's DOIs for the Data page, and 404s before the first deposit", async () => {
      const { env: e } = env(undefined, { "zenodo.json": '{"concept_doi":"10.5281/zenodo.9"}' });
      const z = await call(e, "/data/zenodo.json");
      expect(await z.json()).toEqual({ concept_doi: "10.5281/zenodo.9" });
      expect((await call(env(undefined, {}).env, "/data/zenodo.json")).status).toBe(404);
    });

    it("says so when nothing is published yet, and is read-only", async () => {
      const { env: e } = env(undefined, {});
      const none = await call(e, "/data/latest/manifest.json");
      expect(none.status).toBe(404);
      expect(await none.text()).toContain("No data file has been published yet");
      expect((await call(e, "/data/latest/manifest.json", "POST")).status).toBe(405);
    });

    it("answers 503 and logs when the bucket fails; the page itself is a static file", async () => {
      const { env: e, exports, assets } = env(undefined, objects);
      exports.get.mockRejectedValueOnce(new Error("r2 down"));
      expect((await call(e, "/data/latest/manifest.json")).status).toBe(503);
      await call(e, "/data");
      await call(e, "/data/");
      expect(assets).toHaveBeenCalledTimes(2);
    });
  });

  it("serves /accuracy generated from docs/benchmarks, and links it from the footer, About and Data", () => {
    const benchDir = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../../docs/benchmarks",
    );
    const files = readdirSync(benchDir)
      .filter((f) => f.endsWith(".json"))
      .map((file) => ({
        file,
        json: JSON.parse(readFileSync(join(benchDir, file), "utf8")) as unknown,
      }));
    // Stale? Run: pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/release-v1-docs.mjs
    expect(read("accuracy.html")).toBe(renderAccuracyPage(files));
    for (const f of pages) expect(read(f), f).toContain('href="/accuracy"');
    expect(read("layout.js")).toContain('["/accuracy", "Accuracy",');
  });
});

describe("the Report sheet (public/report.js)", () => {
  it("offers exactly core's kinds, words, sections, honeypot and limits", async () => {
    // A plain browser module with no types: imported by a computed path.
    const path = "../../public/report.js";
    const sheet = (await import(/* @vite-ignore */ path)) as {
      REPORT_KINDS: [string, string][];
      SECTION_LABELS: Record<string, string>;
      HONEYPOT: string;
      NOTE_MAX: number;
      URL_MAX: number;
    };
    expect(sheet.REPORT_KINDS).toEqual(REPORT_KINDS.map((k) => [k, REPORT_KIND_LABELS[k]]));
    expect(Object.keys(sheet.SECTION_LABELS).sort()).toEqual([...REPORT_SECTIONS].sort());
    expect(sheet.HONEYPOT).toBe(REPORT_HONEYPOT_FIELD);
    expect(sheet.NOTE_MAX).toBe(REPORT_NOTE_MAX);
    expect(sheet.URL_MAX).toBe(REPORT_URL_MAX);
  });

  it("the town page draws every section: in its own case, or as a dataset of The numbers", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "../../public");
    const app = readFileSync(join(dir, "app.js"), "utf8");
    const datasets = new Set<string>(NUMBER_DATASETS.map((d) => d.section));
    for (const id of SECTION_IDS)
      expect(datasets.has(id) || app.includes(`case "${id}":`), id).toBe(true);
    // Old addresses (#s-finance, ...) keep working: cards and missing lines carry them.
    const numbers = readFileSync(join(dir, "numbers.js"), "utf8");
    expect(numbers).toContain("`s-${c.section}`");
    expect(numbers).toContain("`s-${m.section}`");
  });

  it("clockText writes a start time, and nothing for a placeholder", async () => {
    const path = "../../public/layout.js";
    const { clockText } = (await import(/* @vite-ignore */ path)) as {
      clockText: (t: string | null) => string;
    };
    expect(["09:05", "12:30", "17:30"].map(clockText)).toEqual(["9:05 AM", "12:30 PM", "5:30 PM"]);
    expect(["00:00", "23:59", null, "7pm"].map(clockText)).toEqual(["", "", "", ""]);
  });

  it("the town page has no mailto report link left, and writes no reporter text into the page", () => {
    const app = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../public/app.js"),
      "utf8",
    );
    expect(app).not.toContain("mailtoHref");
    // The public list shows our public_note, never the reporter's note or url.
    const start = app.indexOf("function reportItem(");
    expect(start).toBeGreaterThan(0);
    const item = app.slice(start, app.indexOf("\nfunction ", start + 1));
    expect(item).toContain("r.public_note");
    expect(item).not.toMatch(/r\.note\b|r\.url\b/);
  });

  it("agenda.js: a result read from the action's words is never shown as a motion's", async () => {
    const path = "../../public/agenda.js";
    const { resultWords, meetingCounts } = (await import(/* @vite-ignore */ path)) as {
      resultWords: (r: object) => { tag: string[] | null; text: string };
      meetingCounts: (m: object) => string;
    };
    expect(resultWords({ outcome: "failed", basis: "action", action: "Denied" })).toEqual({
      tag: null,
      text: 'Recorded action: "Denied"',
    });
    expect(
      resultWords({ outcome: "passed", basis: "motion", action: "Motion to deny" }),
    ).toMatchObject({
      tag: ["Motion passed", "t-read"],
      text: 'Recorded action: "Motion to deny"',
    });
    expect(resultWords({ outcome: "passed", basis: "motion", action: null }).text).toBe(
      "No action text in the record",
    );
    expect(resultWords({ outcome: "other", basis: "motion", action: null }).tag![0]).toBe(
      "Result unclear in the record",
    );
    expect(meetingCounts({ items_total: 1, items_with_result: 0, upcoming: false })).toBe(
      "1 item, no actions or results in the records we read",
    );
    expect(meetingCounts({ items_total: 7, items_with_result: 0, upcoming: true })).toBe(
      "7 items, not held yet",
    );
  });

  it("serves the agenda from the edge after the first view, and caches nothing but a 200", async () => {
    const store = new Map<string, Response>();
    vi.stubGlobal("caches", {
      default: {
        match: (k: Request) => Promise.resolve(store.get(k.url)?.clone()),
        put: (k: Request, r: Response) => Promise.resolve(void store.set(k.url, r)),
      },
    });
    let asked = 0;
    let status = 404;
    const e = {
      API_SVC: {
        fetch: () => {
          asked++;
          return Promise.resolve(Response.json({ asked }, { status }));
        },
      },
    } as unknown as Env;
    try {
      expect((await call(e, "/v1/governments/1/agenda")).status).toBe(404);
      status = 200;
      await call(e, "/v1/governments/1/agenda");
      await Promise.all(waiting);
      const again = await call(e, "/v1/governments/1/agenda?x=1");
      expect(await again.json()).toEqual({ asked: 2 });
      await call(e, "/v1/governments/1");
      await call(e, "/v1/governments/1");
      expect(asked).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the agenda section is drawn, linked and asked for only when the api says it is open", () => {
    const app = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../public/app.js"),
      "utf8",
    );
    // Every use of the section sits behind g.agenda, which the api sends only while it is open.
    const uses = [...app.matchAll(/agendaBlock\(g\)|#s-agenda/g)].map((m) =>
      app.slice(Math.max(0, m.index - 160), m.index),
    );
    expect(uses).toHaveLength(2);
    for (const before of uses) expect(before).toContain('s.id === "meetings" && g.agenda');
    expect(app).not.toContain("/agenda`");
  });
});
