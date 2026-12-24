// End-to-end checks of essentials-crawl.mjs: walls, frames, sitemaps and probes.
// Run as child processes against a local server or stub children: no network and no admin key. Most
// of the time is the scripts' own polite waiting, so files run side by side: keep each well under
// the length of the longest one instead of adding to it.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectCrawl } from "../essentials-crawl.js";
import { runNode, scriptRig } from "./script-run.js";

const { SCRIPTS } = scriptRig();

describe(
  "essentials-crawl.mjs dry run: challenge pages behind a 5xx or 3xx",
  { timeout: 30_000 },
  () => {
    let site: Server;
    let port = 0;
    // Bodies as served in Nov 2026 (trimmed): each was crawled as `partial` before the fix.
    const walls: Record<string, [number, string]> = {
      "/sucuri/": [
        307,
        `<html><title>You are being redirected...</title><noscript>Javascript is required.</noscript><script>var s={},sucuri_cloudproxy_js='';</script></html>`,
      ],
      "/wordfence/": [
        503,
        `<!DOCTYPE html><html><head><title>Your access to this site has been limited by the site owner</title></head><body>Wordfence</body></html>`,
      ],
      "/humans/": [
        409,
        `<script>document.cookie = "humans_21909=1"; document.location.reload(true)</script>`,
      ],
      // A real outage page is not a wall: it stays partial so a later crawl can retry it.
      "/down/": [503, `<html><title>Maintenance</title><body>Back soon</body></html>`],
    };

    beforeAll(async () => {
      site = createServer((req, res) => {
        const page = walls[req.url ?? ""];
        res.statusCode = page ? page[0] : 404;
        res.setHeader("content-type", "text/html");
        res.end(page ? page[1] : "not found");
      });
      await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
      port = (site.address() as AddressInfo).port;
    });

    afterAll(() => {
      site.closeAllConnections();
      site.close();
    });

    it("records Sucuri, Wordfence and cookie-reload walls as blocked_waf, an outage as partial", async () => {
      const dir = mkdtempSync(join(tmpdir(), "crawl-"));
      const base = `http://127.0.0.1:${port}`;
      const paths = Object.keys(walls);
      writeFileSync(
        join(dir, "sites.tsv"),
        paths.map((p, i) => `g${i}\t${i + 1}\t${base}${p}\n`).join(""),
      );
      const out = join(dir, "crawl.json");
      const r = await runNode(
        [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
        dir,
      );
      expect(r.code, r.stderr).toBe(0);
      const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
        reports: { government_id: string; site_access: string }[];
      };
      const access = Object.fromEntries(reports.map((x) => [x.government_id, x.site_access]));
      expect(access).toEqual({
        g0: "blocked_waf",
        g1: "blocked_waf",
        g2: "blocked_waf",
        g3: "partial",
      });
    }, 60_000);
  },
);

describe(
  "essentials-crawl.mjs dry run: false walls (tasks/odw-wall-vendors)",
  { timeout: 30_000 },
  () => {
    // One server per site: each case needs its own robots.txt. Bodies as served in Nov 2026
    // (trimmed); the first five were all recorded blocked_waf before the fix.
    const pad = "<p>County news, agendas, departments and services.</p>".repeat(300); // a real home
    const home = (extra: string) =>
      `<!DOCTYPE html><html><head><title>County - Home</title>${extra}</head><body>${pad}</body></html>`;
    type Page = [number, string, string];
    const sites: Record<string, Record<string, Page>> = {
      revize: {
        "/": [200, "text/html", home(`<script>RZ.webspace_config.form_captcha = "yes";</script>`)],
      },
      recaptcha: {
        "/": [
          200,
          "text/html",
          home(`<script src="https://www.google.com/recaptcha/api.js"></script>`),
        ],
      },
      "robots-names-captcha": {
        "/robots.txt": [
          200,
          "text/plain",
          "User-agent: *\nDisallow: /DesktopModules/ImageChallenge.captcha.aspx\n",
        ],
        "/": [200, "text/html", home("")],
      },
      "robots-is-the-home-page": {
        "/robots.txt": [
          200,
          "text/html",
          home(`<script>RZ.webspace_config.form_captcha = "yes";</script>`),
        ],
        "/": [200, "text/html", home("")],
      },
      // RFC 9309: a 4xx robots.txt is "unavailable", the site may be crawled (S3's 403 for a missing key).
      "robots-s3-403": {
        "/robots.txt": [
          403,
          "application/xml",
          '<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>',
        ],
        "/": [200, "text/html", home("")],
      },
      // Real walls stay walls.
      "robots-cloudflare": {
        "/robots.txt": [
          403,
          "text/html",
          "<html><head><title>Attention Required! | Cloudflare</title></head></html>",
        ],
        "/": [200, "text/html", home("")],
      },
      siteground: {
        "/": [
          202,
          "text/html",
          `<html><head><meta http-equiv="refresh" content="0;/.well-known/sgcaptcha/?r=%2F"></head></html>`,
        ],
      },
      "small-captcha": {
        "/": [
          200,
          "text/html",
          `<html><title>Security check</title><div class="g-recaptcha"></div></html>`,
        ],
      },
      ddosnull: {
        "/": [
          200,
          "text/html",
          `<html><head><link rel="stylesheet" href="https://app.ddosnull.com/static/analyzer/altcha.css"><title>Verifying Your Browser</title></head></html>`,
        ],
      },
      "home-403": { "/": [403, "text/html", "<html><title>Forbidden</title></html>"] },
    };
    const servers: Server[] = [];
    const hosts: Record<string, string> = {};

    beforeAll(async () => {
      for (const [name, pages] of Object.entries(sites)) {
        const server = createServer((req, res) => {
          const page = pages[req.url ?? ""];
          res.statusCode = page ? page[0] : 404;
          res.setHeader("content-type", page ? page[1] : "text/plain");
          res.end(page ? page[2] : "not found");
        });
        // An address of its own, as real sites have: requests to one host wait for each other.
        const host = `127.0.0.${10 + servers.length}`;
        await new Promise<void>((r) => server.listen(0, host, r));
        servers.push(server);
        hosts[name] = `${host}:${(server.address() as AddressInfo).port}`;
      }
    });

    afterAll(() => {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    });

    it("reads homes that only mention a captcha; keeps real challenge pages blocked_waf", async () => {
      const dir = mkdtempSync(join(tmpdir(), "crawl-"));
      const names = Object.keys(sites);
      writeFileSync(
        join(dir, "sites.tsv"),
        names.map((n, i) => `${n}\t${i + 1}\thttp://${hosts[n]}/\n`).join(""),
      );
      const out = join(dir, "crawl.json");
      const r = await runNode(
        [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
        dir,
      );
      expect(r.code, r.stderr).toBe(0);
      const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
        reports: { government_id: string; site_access: string }[];
      };
      const access = Object.fromEntries(reports.map((x) => [x.government_id, x.site_access]));
      expect(access).toEqual({
        revize: "ok",
        recaptcha: "ok",
        "robots-names-captcha": "ok",
        "robots-is-the-home-page": "ok",
        "robots-s3-403": "ok",
        "robots-cloudflare": "blocked_waf",
        siteground: "blocked_waf",
        "small-captcha": "blocked_waf",
        ddosnull: "blocked_waf",
        "home-403": "blocked_waf",
      });
    }, 90_000);
  },
);

describe("essentials-crawl.mjs dry run: frames and a CDATA sitemap", { timeout: 30_000 }, () => {
  let site: Server;
  let port = 0;
  const seen: string[] = [];
  const pages: Record<string, [string, string]> = {
    "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /private/\nSitemap: /gone.xml\n"],
    "/": [
      "text/html",
      `<frameset cols="20%,*"><frame src="/nav.html"><frame src="/main.html"></frameset>`,
    ],
    "/nav.html": [
      "text/html",
      `<a href="/government.html">Government</a><a href="/private/x">Private</a>`,
    ],
    "/main.html": ["text/html", "<p>Welcome</p>"],
    "/government.html": ["text/html", `<a href="/agendas.html">Agendas &amp; Minutes</a>`],
    // All in One SEO: an index whose locs are CDATA, pages second.
    "/sitemap.xml": [
      "application/xml",
      `<sitemapindex><sitemap><loc><![CDATA[http://127.0.0.1:PORT/post-sitemap.xml]]></loc></sitemap><sitemap><loc><![CDATA[http://127.0.0.1:PORT/page-sitemap.xml]]></loc></sitemap></sitemapindex>`,
    ],
    "/page-sitemap.xml": [
      "application/xml",
      `<urlset><url><loc><![CDATA[http://127.0.0.1:PORT/budget/]]></loc></url></urlset>`,
    ],
    "/post-sitemap.xml": [
      "application/xml",
      `<urlset><url><loc><![CDATA[http://127.0.0.1:PORT/news/1]]></loc></url></urlset>`,
    ],
  };

  beforeAll(async () => {
    site = createServer((req, res) => {
      const url = req.url ?? "";
      seen.push(url);
      const page = pages[url];
      if (!page) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", page[0]);
      res.end(page[1].replaceAll("PORT", String(port)));
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    port = (site.address() as AddressInfo).port;
  });

  afterAll(() => {
    site.closeAllConnections();
    site.close();
  });

  it("reads a frameset's frames, finds hubs in them, and reads the usual sitemap behind a gone one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    writeFileSync(join(dir, "sites.tsv"), `g1\t7\thttp://127.0.0.1:${port}/\n`);
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    expect(r.code, r.stderr).toBe(0);
    const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
      reports: { site_access: string; pages: { url: string }[]; sitemap_urls: string[] | null }[];
    };
    const base = `http://127.0.0.1:${port}`;
    expect(reports[0]!.site_access).toBe("ok");
    expect(reports[0]!.pages.map((p) => p.url)).toEqual([
      `${base}/`,
      `${base}/nav.html`,
      `${base}/main.html`,
      `${base}/government.html`,
    ]);
    // The page sitemap is read before the post sitemap; both fit in the fetch budget.
    expect(reports[0]!.sitemap_urls).toEqual([`${base}/budget/`, `${base}/news/1`]);
    expect(seen).not.toContain("/private/x");
    expect(seen.indexOf("/page-sitemap.xml")).toBeLessThan(seen.indexOf("/post-sitemap.xml"));
  }, 60_000);
});

describe(
  "budget probes and homepage echoes (tasks/odw-build-budget-probes)",
  { timeout: 30_000 },
  () => {
    let site: Server;
    let port = 0;
    const seen: string[] = [];
    const HOME_PAGE = `<html><head><title>Marlboro</title><script>RZ.a=1</script></head><body>
    <a href="/agendas">Agendas &amp; Minutes</a><h1>Welcome to Marlboro</h1>
    <p>Lunch specials and budget options downtown.</p></body></html>`;
    const pages: Record<string, [string, string]> = {
      "/robots.txt": ["text/plain", "User-agent: *\nDisallow: /finance\n"],
      "/": ["text/html", HOME_PAGE],
      // Oswego NY: the homepage again, other editor scripts.
      "/budget": ["text/html", HOME_PAGE.replace("RZ.a=1", "RZ.b=2")],
      "/transparency": [
        "text/html",
        "<title>Government Transparency</title><h1>Government Transparency</h1><p>Budgets</p>",
      ],
      "/agendas": ["text/html", "<title>Agendas</title><h1>Agendas and Minutes</h1>"],
    };

    /** Two more sites on other loopback hosts: one walls a hub, one links its budget. */
    const walledSeen: string[] = [];
    const linkedSeen: string[] = [];
    const walled: Record<string, [string, string]> = {
      "/robots.txt": ["text/plain", "User-agent: *\n"],
      "/": ["text/html", `<a href="/government">Government</a><h1>Walled</h1>`],
    };
    const linked: Record<string, [string, string]> = {
      "/robots.txt": ["text/plain", "User-agent: *\n"],
      "/": ["text/html", `<a href="/annual-budget">Annual Budget</a><h1>Linked</h1>`],
    };

    beforeAll(async () => {
      site = createServer((req, res) => {
        const url = req.url ?? "";
        const host = (req.headers.host ?? "").split(":")[0];
        if (host === "127.0.0.2" && url === "/government") {
          walledSeen.push(url);
          res.statusCode = 429; // the wall comes down on the hub
          res.end("slow down");
          return;
        }
        const map = host === "127.0.0.2" ? walled : host === "127.0.0.3" ? linked : pages;
        (host === "127.0.0.2" ? walledSeen : host === "127.0.0.3" ? linkedSeen : seen).push(url);
        const page = map[url];
        if (!page) {
          res.statusCode = 404;
          res.end("not found");
          return;
        }
        res.setHeader("content-type", page[0]);
        res.end(page[1]);
      });
      await new Promise<void>((r) => site.listen(0, "0.0.0.0", r)); // 127.0.0.x: three sites
      port = (site.address() as AddressInfo).port;
    });

    afterAll(() => {
      site.closeAllConnections();
      site.close();
    });

    it("crawl probes /budget, /finance, /transparency when nothing names the budget, within robots.txt", async () => {
      const dir = mkdtempSync(join(tmpdir(), "crawl-"));
      const base = `http://127.0.0.1:${port}`;
      writeFileSync(join(dir, "sites.tsv"), `g1\t7\t${base}/\n`);
      const out = join(dir, "crawl.json");
      const r = await runNode(
        [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
        dir,
      );
      expect(r.code, r.stderr).toBe(0);
      const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
        reports: {
          site_access: string;
          pages: { url: string; final_url: string; status: number; body: string }[];
          sitemap_urls: string[] | null;
        }[];
      };
      const report = reports[0]!;
      expect(report.site_access).toBe("ok");
      expect(report.pages.map((p) => p.url)).toEqual([
        `${base}/`,
        `${base}/budget`,
        `${base}/transparency`,
      ]);
      expect(seen).not.toContain("/finance"); // robots.txt says no
      // The api's detector: the echo is skipped, the transparency page is the budget's guess.
      const best = detectCrawl(
        `${base}/`,
        report.pages.map((p) => ({ ...p, finalUrl: p.final_url })),
        report.sitemap_urls,
      );
      expect(best.budget_finance).toMatchObject({
        url: `${base}/transparency`,
        method: "url_path",
      });
    }, 60_000);

    it("crawl asks nothing more after a wall, and does not probe when a link names the budget", async () => {
      const dir = mkdtempSync(join(tmpdir(), "crawl-"));
      writeFileSync(
        join(dir, "sites.tsv"),
        `g2\t8\thttp://127.0.0.2:${port}/\ng3\t9\thttp://127.0.0.3:${port}/\n`,
      );
      const out = join(dir, "crawl.json");
      const r = await runNode(
        [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
        dir,
      );
      expect(r.code, r.stderr).toBe(0);
      expect(walledSeen).toEqual(["/robots.txt", "/", "/government"]);
      expect(linkedSeen).not.toContain("/budget");
      expect(linkedSeen).not.toContain("/finance");
      expect(linkedSeen).not.toContain("/transparency");
    }, 60_000);

    it("verify reports whether an own-site page only served the homepage", async () => {
      const dir = mkdtempSync(join(tmpdir(), "verify-"));
      const base = `http://127.0.0.1:${port}`;
      writeFileSync(
        join(dir, "locs.tsv"),
        [
          `1\tg1\t7\tbudget_finance\t${base}/budget\t${base}/`,
          `2\tg1\t7\tmeetings\t${base}/agendas\t${base}/`,
          `3\tg1\t7\tmeetings\t${base}/agendas?x=1`, // no website: nothing compared
        ].join("\n"),
      );
      const out = join(dir, "out.json");
      const r = await runNode(
        [
          join(SCRIPTS, "essentials-verify.mjs"),
          "--locations",
          join(dir, "locs.tsv"),
          "--out",
          out,
        ],
        dir,
      );
      expect(r.code, r.stderr).toBe(0);
      const { reports } = JSON.parse(readFileSync(out, "utf8")) as {
        reports: { location_id: number; home_echo?: boolean }[];
      };
      const echo = Object.fromEntries(reports.map((x) => [x.location_id, x.home_echo]));
      expect(echo).toEqual({ 1: true, 2: false, 3: undefined });
    }, 60_000);
  },
);

describe("essentials-crawl.mjs: sites that share a server", { timeout: 30_000 }, () => {
  it("spaces requests across them, and asks no third one after two refuse", async () => {
    const asked: { host: string; at: number }[] = [];
    const site = createServer((req, res) => {
      asked.push({ host: String(req.headers.host).split(":")[0] ?? "", at: Date.now() });
      res.statusCode = req.url === "/robots.txt" ? 404 : 403;
      res.end("no");
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const { port } = site.address() as AddressInfo;
    const dir = mkdtempSync(join(tmpdir(), "crawl-"));
    const hosts = ["127.0.0.1", "localhost", "127.0.0.1"];
    writeFileSync(
      join(dir, "sites.tsv"),
      hosts.map((h, i) => `g${i}\t${i + 1}\thttp://${h}:${port}/${i}/\n`).join(""),
    );
    const out = join(dir, "crawl.json");
    const r = await runNode(
      [join(SCRIPTS, "essentials-crawl.mjs"), "--sites", join(dir, "sites.tsv"), "--out", out],
      dir,
    );
    site.closeAllConnections();
    site.close();
    expect(r.code, r.stderr).toBe(0);
    expect(asked.map((a) => a.host)).toEqual(["127.0.0.1", "127.0.0.1", "localhost", "localhost"]);
    const gaps = asked.slice(1).map((a, i) => a.at - asked[i]!.at);
    expect(Math.min(...gaps)).toBeGreaterThan(1900);
    expect(r.stderr).toContain("1 not asked: two sites on their server refused us in this run");
  });
});
