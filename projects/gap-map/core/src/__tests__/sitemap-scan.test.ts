import { describe, it, expect } from "vitest";
import { scanSitemap } from "../sitemap-scan.js";
import { noSleep } from "./polite-test.js";

const URLSET = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
 <url><loc>https://example.gov/</loc><lastmod>2026-01-01</lastmod></url>
 <url><loc>https://example.gov/agendas</loc></url>
</urlset>`;

const SITEMAP_INDEX = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
 <sitemap><loc>https://example.gov/sitemap.xml?page=1</loc></sitemap>
 <sitemap><loc>https://example.gov/sitemap.xml?page=2</loc></sitemap>
</sitemapindex>`;

// Unmocked URLs (notably robots.txt, fetched on every scan now) default to a
// plain 404 — "nothing there" — unless a test explicitly cares about them.
// Real governments are essentially never http-only anymore, so scanSitemap
// tries https FIRST even for a bare/http-recorded input — every "normal"
// test below mocks the https candidate; the http-fallback tests are separate.
function fetchFor(responses: Record<string, { status: number; body?: string }>): typeof fetch {
  return async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const r = responses[url] ?? { status: 404 };
    return new Response(r.body ?? "", { status: r.status });
  };
}

describe("scanSitemap", () => {
  it("found: direct urlset", async () => {
    const fetchImpl = fetchFor({
      "https://example.gov/sitemap.xml": { status: 200, body: URLSET },
    });
    const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("found");
    if (result.status === "found") {
      expect(result.sitemapUrl).toBe("https://example.gov/sitemap.xml");
      expect(result.urls).toEqual([
        { url: "https://example.gov/", lastmod: "2026-01-01" },
        { url: "https://example.gov/agendas", lastmod: null },
      ]);
    }
  });

  it("found: sitemap index — follows sub-sitemaps and merges", async () => {
    const fetchImpl = fetchFor({
      "https://example.gov/sitemap.xml": { status: 200, body: SITEMAP_INDEX },
      "https://example.gov/sitemap.xml?page=1": { status: 200, body: URLSET },
      "https://example.gov/sitemap.xml?page=2": { status: 200, body: URLSET },
    });
    const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("found");
    if (result.status === "found") expect(result.urls).toHaveLength(4);
  });

  it("no_sitemap on 404/403/406", async () => {
    for (const status of [404, 403, 406]) {
      const fetchImpl = fetchFor({ "https://example.gov/sitemap.xml": { status } });
      const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
      expect(result.status).toBe("no_sitemap");
    }
  });

  it("no_sitemap when 200 but not recognizable sitemap XML (soft-404 style)", async () => {
    const fetchImpl = fetchFor({
      "https://example.gov/sitemap.xml": {
        status: 200,
        body: "<html><body>not found</body></html>",
      },
    });
    const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("no_sitemap");
  });

  it("unreachable when fetch throws on both https and the http fallback", async () => {
    const fetchImpl = (async () => {
      throw new Error("DNS resolution failed");
    }) as unknown as typeof fetch;
    const result = await scanSitemap("dead-domain.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("unreachable");
    if (result.status === "unreachable") expect(result.error).toContain("DNS resolution failed");
  });

  it("caps sub-sitemaps followed at maxSubSitemaps", async () => {
    const manySitemaps = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      ${Array.from({ length: 5 }, (_, i) => `<sitemap><loc>https://example.gov/s${i}.xml</loc></sitemap>`).join("")}
    </sitemapindex>`;
    let subFetches = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://example.gov/robots.txt") return new Response("", { status: 404 });
      if (url === "https://example.gov/sitemap.xml")
        return new Response(manySitemaps, { status: 200 });
      subFetches++;
      return new Response(URLSET, { status: 200 });
    }) as typeof fetch;
    const result = await scanSitemap("example.gov", {
      fetchImpl,
      sleep: noSleep,
      maxSubSitemaps: 2,
    });
    expect(result.status).toBe("found");
    expect(subFetches).toBe(2);
  });

  it("uses a robots.txt-declared sitemap when sitemap.xml itself would fail", async () => {
    const fetchImpl = fetchFor({
      "https://example.gov/robots.txt": {
        status: 200,
        body: "User-agent: *\nSitemap: https://example.gov/custom-sitemap.xml\n",
      },
      "https://example.gov/custom-sitemap.xml": { status: 200, body: URLSET },
    });
    const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("found");
    if (result.status === "found")
      expect(result.sitemapUrl).toBe("https://example.gov/custom-sitemap.xml");
  });

  it("falls back to sitemap_index.xml when sitemap.xml 404s", async () => {
    const fetchImpl = fetchFor({
      "https://example.gov/sitemap.xml": { status: 404 },
      "https://example.gov/sitemap_index.xml": { status: 200, body: URLSET },
    });
    const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("found");
    if (result.status === "found")
      expect(result.sitemapUrl).toBe("https://example.gov/sitemap_index.xml");
  });

  it("a lone failing candidate after the domain is proven reachable is no_sitemap, not unreachable", async () => {
    const fetchImpl = fetchFor({ "https://example.gov/sitemap.xml": { status: 404 } });
    const throwingFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://example.gov/sitemap_index.xml") throw new Error("connection reset");
      return fetchImpl(input, init);
    };
    const result = await scanSitemap("example.gov", { fetchImpl: throwingFetch, sleep: noSleep });
    expect(result.status).toBe("no_sitemap");
  });

  // A robots.txt-declared sitemap can point at a completely different origin
  // (a CDN, a third party) — that URL failing says nothing about whether the
  // government's own domain is up, and must not short-circuit to unreachable
  // before the same-origin candidates (sitemap.xml/sitemap_index.xml) are tried.
  it("a cross-origin robots.txt-declared sitemap failing does not block same-origin candidates", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://example.gov/robots.txt") {
        return new Response("User-agent: *\nSitemap: https://cdn.example.com/sitemap.xml\n", {
          status: 200,
        });
      }
      if (url === "https://cdn.example.com/sitemap.xml") throw new Error("cdn unreachable");
      if (url === "https://example.gov/sitemap.xml") return new Response(URLSET, { status: 200 });
      return new Response("", { status: 404 });
    };
    const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("found");
    if (result.status === "found")
      expect(result.sitemapUrl).toBe("https://example.gov/sitemap.xml");
  });

  // Census sometimes records a bare http:// website_url for a site that's
  // actually https-only (no plain-HTTP listener at all) — https must be
  // tried first, falling back to the recorded http scheme only if https
  // itself can't be reached.
  it("falls back to the recorded http scheme when https can't be reached at all", async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://")) throw new Error("connection refused");
      if (url === "http://example.gov/sitemap.xml") return new Response(URLSET, { status: 200 });
      return new Response("", { status: 404 });
    };
    const result = await scanSitemap("http://example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("found");
    if (result.status === "found") expect(result.sitemapUrl).toBe("http://example.gov/sitemap.xml");
  });

  it("never falls back to http when the recorded scheme is already https", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error("connection refused");
    };
    const result = await scanSitemap("https://example.gov", { fetchImpl, sleep: noSleep });
    expect(result.status).toBe("unreachable");
  });

  // 530 covers two unrelated causes (live-tested 2026-07-16 against real
  // government domains: 6/6 sampled "530" cases were actually dead domains,
  // not the orange-to-orange routing quirk) — a DNS-over-HTTPS check
  // disambiguates which one, so the note doesn't overclaim either way. Both
  // the https attempt and the http fallback are mocked to 530 here — a real
  // orange-to-orange/dead-domain issue is scheme-independent (Cloudflare
  // resolves by hostname, not scheme), so both attempts genuinely would fail
  // the same way in production.
  describe("530 handling — disambiguates dead domain vs Cloudflare edge routing", () => {
    const dohUrl = "https://cloudflare-dns.com/dns-query?name=example.gov&type=A";

    it("tags a genuinely dead domain (DoH NXDOMAIN) distinctly from a routing issue", async () => {
      const fetchImpl = fetchFor({
        "https://example.gov/sitemap.xml": { status: 530 },
        "http://example.gov/sitemap.xml": { status: 530 },
        [dohUrl]: { status: 200, body: JSON.stringify({ Status: 3 }) },
      });
      const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
      expect(result.status).toBe("unreachable");
      if (result.status === "unreachable") {
        expect(result.error).toContain("cf_edge_dns_530");
        expect(result.error).toContain("no public DNS record");
      }
    });

    it("tags a live, publicly-resolving domain as the Cloudflare routing case", async () => {
      const fetchImpl = fetchFor({
        "https://example.gov/sitemap.xml": { status: 530 },
        "http://example.gov/sitemap.xml": { status: 530 },
        [dohUrl]: {
          status: 200,
          body: JSON.stringify({ Status: 0, Answer: [{ data: "1.2.3.4" }] }),
        },
      });
      const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
      expect(result.status).toBe("unreachable");
      if (result.status === "unreachable") expect(result.error).toContain("orange-to-orange");
    });

    it("falls back to inconclusive when the DoH check itself fails", async () => {
      // fetchFor defaults the unmocked DoH URL to a 404 — never guesses either way.
      const fetchImpl = fetchFor({
        "https://example.gov/sitemap.xml": { status: 530 },
        "http://example.gov/sitemap.xml": { status: 530 },
      });
      const result = await scanSitemap("example.gov", { fetchImpl, sleep: noSleep });
      expect(result.status).toBe("unreachable");
      if (result.status === "unreachable")
        expect(result.error).toContain("DNS status inconclusive");
    });
  });

  // candidatePaths lets a caller override which suffixes get guessed, in
  // what order — the option scanSitemapConfigured resolves from
  // pattern_rules instead of the hardcoded default.
  describe("candidatePaths override", () => {
    it("tries only the given paths, in the given order", async () => {
      const seen: string[] = [];
      const fetchImpl: typeof fetch = async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        seen.push(url);
        if (url === "https://example.gov/custom1.xml") return new Response("", { status: 404 });
        if (url === "https://example.gov/custom2.xml") return new Response(URLSET, { status: 200 });
        return new Response("", { status: 404 });
      };
      const result = await scanSitemap("example.gov", {
        fetchImpl,
        sleep: noSleep,
        candidatePaths: ["/custom1.xml", "/custom2.xml"],
      });
      expect(result.status).toBe("found");
      if (result.status === "found")
        expect(result.sitemapUrl).toBe("https://example.gov/custom2.xml");
      // the two validated defaults were never guessed — only the configured pair was.
      expect(seen).not.toContain("https://example.gov/sitemap.xml");
      expect(seen).not.toContain("https://example.gov/sitemap_index.xml");
    });
  });
});
