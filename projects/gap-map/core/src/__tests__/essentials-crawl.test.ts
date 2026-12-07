import { describe, expect, it } from "vitest";
import {
  ESSENTIAL_STATUSES,
  ESSENTIALS_STALE_FLOW,
  MAX_CRAWL_TRIES,
  MAX_STALE_GOVERNMENTS,
  STALE_FLOW_STATUSES,
  RECRAWL_STATUSES,
  SITE_ACCESS,
  crawlScope,
  crawlPagesScope,
  hostKind,
  landedScope,
  detectCrawl,
  essentialsQueue,
  framedPages,
  orderSitemaps,
  sitemapLocs,
  inScope,
  parseCrawlReports,
  parseRecrawl,
  parseStaleSweep,
  probeUrls,
  recordCrawls,
  refreshEssentials,
  requestRecrawl,
  supersedeStaleEssentials,
} from "../essentials-crawl.js";
import { essentialsResearchQueue } from "../essentials-research.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

function mockBucket() {
  const puts: { key: string; meta: Record<string, string> | undefined }[] = [];
  const bucket = {
    put: (key: string, _body: string, opts?: { customMetadata?: Record<string, string> }) => {
      puts.push({ key, meta: opts?.customMetadata });
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

const HOME = `
  <a href="/AgendaCenter">Agendas &amp; Minutes</a>
  <a href="https://library.municode.com/oh/x">Code of Ordinances</a>
  <a href="/news">News</a>
  <a href="https://www.facebook.com/x">Facebook</a>`;

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Union Township", status: "found", population: 5000 },
    { id: "2", name: "Sharon Township", status: "found", population: 700 },
    { id: "3", name: "Nowhere Township", population: 50 },
  ]);
  const site = (gid: string, cid: number, url: string) => {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid, url);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = ?`,
      )
      .all(url, cid, gid);
  };
  site("1", 11, "https://union.gov/");
  site("2", 22, "https://county.gov/townships/sharon.php");
  return { db, sqlite };
}

const report = (over: Record<string, unknown> = {}) => ({
  government_id: "1",
  website_candidate_id: 11,
  site_access: "ok",
  crawled_at: "2026-10-14T05:00:00Z",
  pages: [{ url: "https://union.gov/", final_url: "https://union.gov/", status: 200, body: HOME }],
  sitemap_urls: ["https://union.gov/government/public-records"],
  ...over,
});

describe("landedScope", () => {
  const SITE = { kind: "site", prefix: "/" } as const;
  it("moves to a vendor origin the real domain's homepage lands on", () => {
    expect(
      landedScope("https://cityofindependence.org/", "https://ky-independence.civicplus.com/"),
    ).toEqual({ ...SITE, host: "ky-independence.civicplus.com" });
    // The homepage is the one page fetched at the website's URL, wherever it sits in the list.
    const pages = [
      { url: "https://cityofindependence.org/zz", finalUrl: "https://elsewhere.example/" },
      {
        url: "https://cityofindependence.org/",
        finalUrl: "https://ky-independence.civicplus.com/",
      },
    ];
    expect(crawlPagesScope("https://cityofindependence.org/", pages)).toEqual({
      ...SITE,
      host: "ky-independence.civicplus.com",
    });
    expect(
      hostKind(crawlPagesScope("https://cityofindependence.org/", pages)!, {
        category: "meetings",
        url: "https://ky-independence.civicplus.com/AgendaCenter",
        vendor: "civicplus",
        method: "vendor_link",
        score: 1,
        label: "Agendas",
      }),
    ).toBe("own_site");
  });
  it("takes the whole origin, whatever path the landing had", () => {
    for (const landing of [
      "https://x.civicplus.com/1/Home",
      "https://x.wpenginepowered.com/welcome-to-greene-county",
    ])
      expect(landedScope("http://greenecountytngov.com/1/home", landing)).toEqual({
        ...SITE,
        host: new URL(landing).hostname,
      });
  });
  it("finds the homepage of a crawl made while the website was still its origin", () => {
    // Pages stored under the origin URL, read back from R2 in key order.
    const pages = [
      {
        url: "https://bisgreengovprd.wpenginepowered.com/departments/",
        finalUrl: "https://bisgreengovprd.wpenginepowered.com/departments/",
      },
      {
        url: "https://bisgreengovprd.wpenginepowered.com/",
        finalUrl: "https://bisgreengovprd.wpenginepowered.com/",
      },
    ];
    expect(crawlPagesScope("http://greenecountytngov.com/", pages)).toEqual({
      ...SITE,
      host: "bisgreengovprd.wpenginepowered.com",
    });
  });
  it("keeps the website's scope otherwise", () => {
    const own = crawlScope("https://dorchestermd.gov/");
    for (const landing of [
      undefined,
      null,
      "not a url",
      "https://dorchestermd.gov/home",
      "https://www.dorchestermd.org/", // moved to another domain, not a vendor origin
    ])
      expect(landedScope("https://dorchestermd.gov/", landing)).toEqual(own);
    // A website that is itself on an origin keeps its own scope.
    expect(landedScope("https://x.civicplus.com/", "https://y.civicplus.com/")).toEqual(
      crawlScope("https://x.civicplus.com/"),
    );
    expect(crawlPagesScope("https://dorchestermd.gov/", [])).toEqual(own);
  });
});

describe("crawlScope", () => {
  it("treats a root, a home file or a directory as a site, and a file page as a hosted page", () => {
    expect(crawlScope("https://www.x.gov/Home")).toMatchObject({ kind: "site", prefix: "/" });
    expect(crawlScope("https://lamarcountyms.gov/ms/")).toMatchObject({ prefix: "/ms/" });
    expect(crawlScope("https://www.rogersar.gov//")).toMatchObject({ kind: "site", prefix: "/" });
    expect(crawlScope("https://x.gov//gov//shelby/")).toMatchObject({ prefix: "/gov/shelby/" });
    expect(crawlScope("https://www.in.gov/counties/shelby/")).toMatchObject({
      kind: "site",
      prefix: "/counties/shelby/",
    });
    expect(crawlScope("https://normanmn.gov/cities/borup.php")).toMatchObject({ kind: "page" });
    // Carlton KS lives at dkcoks.gov/carlton: the county's other pages are the county's.
    expect(crawlScope("https://www.dkcoks.gov/carlton")).toMatchObject({ kind: "page" });
    expect(crawlScope("https://www.x.gov/en")).toMatchObject({ kind: "site", prefix: "/" });
  });

  it("treats a SharePoint homepage in its Pages library as the folder above", () => {
    const scope = crawlScope("https://fayettecounty.wv.gov/Pages/default.aspx")!;
    expect(scope).toMatchObject({ kind: "site", prefix: "/" });
    expect(inScope(scope, "https://fayettecounty.wv.gov/commission")).toBe(true);
    expect(crawlScope("https://local.wv.gov/sylvester/Pages/default.aspx")).toMatchObject({
      kind: "site",
      prefix: "/sylvester/",
    });
    expect(crawlScope("https://springgreen.wi.gov/Pages/home.aspx")).toMatchObject({ prefix: "/" });
    expect(crawlScope("https://tn.springgreen.wi.gov/SitePages/Home.aspx")).toMatchObject({
      prefix: "/",
    });
    // Only a home file: another page in the library is still a hosted page.
    expect(crawlScope("https://x.gov/Pages/borup.aspx")).toMatchObject({ kind: "page" });
  });

  it("reads trailing landing aliases as the folder above, slash or not (nola.gov/home/)", () => {
    const nola = crawlScope("https://nola.gov/home/")!;
    expect(nola).toMatchObject({ kind: "site", prefix: "/" });
    expect(inScope(nola, "https://nola.gov/city-council/")).toBe(true);
    expect(crawlScope("https://www.allentownpa.gov/en-us/")).toMatchObject({ prefix: "/" });
    expect(crawlScope("https://byesvilleoh.gov/welcome/home/")).toMatchObject({ prefix: "/" });
    expect(crawlScope("https://tyrrellcounty.org/index.php/en/")).toMatchObject({ prefix: "/" });
    expect(crawlScope("https://www.townofsaluda.com/home-page")).toMatchObject({ prefix: "/" });
    // On a shared host the folder above is still the government's own.
    expect(crawlScope("https://www.in.gov/towns/redkey/home/")).toMatchObject({
      kind: "site",
      prefix: "/towns/redkey/",
    });
    // The prefix is compared with lowercased link paths.
    expect(crawlScope("https://x.gov/Towns/Redkey/Home")).toMatchObject({
      prefix: "/towns/redkey/",
    });
    // A named folder is not an alias, and a deep "en" file is not either.
    expect(crawlScope("https://x.gov/wp/")).toMatchObject({ prefix: "/wp/" });
    expect(crawlScope("https://county.gov/towns/en")).toMatchObject({ kind: "page" });
  });

  it("reads a Wix free site as its owner's whole subdomain", () => {
    const wix = crawlScope("https://townofaurora.wixsite.com/townhall")!;
    expect(wix).toMatchObject({ kind: "site", host: "townofaurora.wixsite.com", prefix: "/" });
    expect(inScope(wix, "https://townofaurora.wixsite.com/townhall/minutes")).toBe(true);
    expect(crawlScope("https://www.townofbarronett.wixsite.com/")).toMatchObject({ prefix: "/" });
  });

  it("drops the host's own pages for a hosted page, keeps off-host links", () => {
    const scope = crawlScope("https://county.gov/townships/sharon.php")!;
    expect(inScope(scope, "https://county.gov/commissioners/agendas")).toBe(false);
    expect(inScope(scope, "https://ecode360.com/SH1234")).toBe(true);
    const shelby = crawlScope("https://www.in.gov/counties/shelby/")!;
    expect(inScope(shelby, "https://www.in.gov/counties/shelby/auditor/")).toBe(true);
    expect(inScope(shelby, "https://www.in.gov/core/news_events.html")).toBe(false);
  });
});

describe("parseCrawlReports", () => {
  it("accepts a well-formed request and refuses bad access values and oversize pages", () => {
    expect(parseCrawlReports({ via: "container", reports: [report()] }).ok).toBe(true);
    expect(
      parseCrawlReports({ via: "container", reports: [report({ site_access: "great" })] }),
    ).toMatchObject({ ok: false });
    // MAX_CRAWL_PAGES (8) plus MAX_PROBE_PAGES (3) probes, no more.
    const pages = (n: number) => Array.from({ length: n }, () => report().pages[0]);
    expect(parseCrawlReports({ via: "c", reports: [report({ pages: pages(11) })] }).ok).toBe(true);
    expect(parseCrawlReports({ via: "c", reports: [report({ pages: pages(12) })] })).toMatchObject({
      ok: false,
    });
    expect(parseCrawlReports({ reports: [report()] })).toMatchObject({ ok: false });
  });
});

describe("detectCrawl", () => {
  it("finds categories on the pages and in the sitemap", () => {
    const best = detectCrawl(
      "https://union.gov/",
      [{ url: "https://union.gov/", finalUrl: "https://union.gov/", status: 200, body: HOME }],
      ["https://union.gov/government/public-records"],
    );
    expect(best.meetings).toMatchObject({ url: "https://union.gov/AgendaCenter" });
    expect(best.ordinances_code).toMatchObject({ vendor: "municode" });
    expect(best.public_records).toMatchObject({ method: "sitemap_path", foundOn: "sitemap" });
  });
});

describe("probeUrls", () => {
  it("names the budget's usual addresses under the website's prefix, on the landed host", () => {
    expect(
      probeUrls("https://marlboro-nj.gov/", "https://www.marlboro-nj.gov/", "budget_finance"),
    ).toEqual([
      "https://www.marlboro-nj.gov/budget",
      "https://www.marlboro-nj.gov/finance",
      "https://www.marlboro-nj.gov/transparency",
    ]);
    expect(
      probeUrls(
        "https://in.gov/counties/shelby/",
        "https://in.gov/counties/shelby/",
        "budget_finance",
      ),
    ).toEqual([
      "https://in.gov/counties/shelby/budget",
      "https://in.gov/counties/shelby/finance",
      "https://in.gov/counties/shelby/transparency",
    ]);
    // A township's page on a county's site: the paths would be the county's.
    expect(
      probeUrls(
        "https://county.gov/townships/sharon.php",
        "https://county.gov/townships/sharon.php",
        "budget_finance",
      ),
    ).toEqual([]);
    // A landing that left for another host, and a category with no probes.
    expect(probeUrls("https://x.gov/", "https://elsewhere.org/", "budget_finance")).toEqual([]);
    expect(probeUrls("https://x.gov/", "https://x.gov/", "meetings")).toEqual([]);
  });
});

describe("detectCrawl probes", () => {
  const home = { url: "https://x.gov/", finalUrl: "https://x.gov/", status: 200, body: HOME };
  const probe = (
    path: string,
    over: Partial<{ finalUrl: string; status: number; body: string }> = {},
  ) => ({
    url: `https://x.gov/${path}`,
    finalUrl: `https://x.gov/${path}`,
    status: 200,
    body: "<title>Government Transparency</title><h1>Government Transparency</h1>",
    ...over,
  });

  it("takes a probed page that exists as the budget's guess (NJ's unlinked Government Transparency page)", () => {
    const best = detectCrawl(
      "https://x.gov/",
      [home, probe("budget", { status: 404 }), probe("transparency")],
      null,
    );
    expect(best.budget_finance).toMatchObject({
      url: "https://x.gov/transparency",
      method: "url_path",
      foundOn: "https://x.gov/transparency",
      label: null,
    });
    // Followed to where it landed, when that still names the category.
    expect(
      detectCrawl(
        "https://x.gov/",
        [home, probe("finance", { finalUrl: "https://x.gov/departments/finance-office/" })],
        null,
      ).budget_finance?.url,
    ).toBe("https://x.gov/departments/finance-office/");
  });

  it("skips a probe that is the homepage again, a redirect elsewhere, or not the probe", () => {
    const misses = [
      probe("budget", { body: HOME }), // Oswego NY: the homepage under /budget
      probe("budget", { finalUrl: "https://x.gov/" }), // redirected home
      probe("finance", { finalUrl: "https://x.gov/committees/2020-minutes" }), // Ironton OH
      probe("finance", { finalUrl: "https://other.org/finance" }), // left the site
      probe("budget", { status: 500 }),
    ];
    for (const p of misses)
      expect(
        detectCrawl("https://x.gov/", [home, p], null).budget_finance,
        p.finalUrl,
      ).toBeUndefined();
    // A script shell with no text (a React site answers every path with it) is nothing to judge.
    const shell = `<title>X</title><div id="root"></div><script>app()</script>`;
    expect(
      detectCrawl(
        "https://x.gov/",
        [home, probe("budget", { body: shell.replace("app()", "app(1)") })],
        null,
      ).budget_finance,
    ).toBeUndefined();
    // A page the crawl read that is not one of the probe addresses is judged by its links only.
    expect(
      detectCrawl("https://x.gov/", [home, probe("budget-2024")], null).budget_finance,
    ).toBeUndefined();
  });
});

describe("recordCrawls", () => {
  it("keeps the homepage's object when a probe redirected home with the same bytes", async () => {
    const { db } = await seeded();
    const { bucket, puts } = mockBucket();
    const home = {
      url: "https://union.gov/",
      final_url: "https://union.gov/",
      status: 200,
      body: HOME,
    };
    const echo = { ...home, url: "https://union.gov/budget" };
    const p = parseCrawlReports({ via: "c", reports: [report({ pages: [home, echo] })] });
    if (!p.ok) throw new Error(p.error);
    await recordCrawls(db, bucket, p.reports, "test");
    expect(puts.map((p) => p.meta?.["url"])).toEqual(["https://union.gov/"]);
  });

  it("stores pages raw, logs the crawl, records pending guesses and crawl absences", async () => {
    const { db, sqlite } = await seeded();
    const { bucket, puts } = mockBucket();
    const parsed = parseCrawlReports({ via: "container", reports: [report()] });
    if (!parsed.ok) throw new Error(parsed.error);
    const summary = await recordCrawls(db, bucket, parsed.reports, "container");
    expect(summary).toEqual({ crawls: 1, stale: 0, locations: 4, absences: 3 });
    expect(puts[0]!.key).toMatch(/^essentials\/1\/11\/20261014T050000Z\/[0-9a-f]{24}\.html$/);
    const locs = sqlite
      .prepare(`SELECT category, verdict, host_kind FROM essential_locations ORDER BY category`)
      .all();
    expect(locs).toEqual([
      { category: "meetings", verdict: "pending", host_kind: "own_site" },
      { category: "notices_news", verdict: "pending", host_kind: "own_site" },
      { category: "ordinances_code", verdict: "pending", host_kind: "vendor" },
      { category: "public_records", verdict: "pending", host_kind: "own_site" },
    ]);
    const statuses = sqlite
      .prepare(`SELECT category, status FROM government_essentials ORDER BY category`)
      .all() as { category: string; status: string }[];
    // Guesses are not facts: pending → unresolved; a crawl miss alone → none_found.
    expect(Object.fromEntries(statuses.map((s) => [s.category, s.status]))).toEqual({
      budget_finance: "none_found",
      elections: "none_found",
      meetings: "unresolved",
      notices_news: "unresolved",
      ordinances_code: "unresolved",
      permits_licensing: "none_found",
      public_records: "unresolved",
    });
    for (const s of statuses) expect(ESSENTIAL_STATUSES).toContain(s.status);
    // Re-recording the same crawl adds no duplicate guesses.
    await recordCrawls(db, bucket, parsed.reports, "container");
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM essential_locations`).get()).toEqual({ n: 4 });
  });

  it("records no crawl absences when the crawl found nothing at all (a scripted site)", async () => {
    const { db, sqlite } = await seeded();
    const blank = report({
      pages: [
        {
          url: "https://union.gov/",
          final_url: "https://union.gov/",
          status: 200,
          body: "<html><body><div id=app></div></body></html>",
        },
      ],
      sitemap_urls: null,
    });
    const parsed = parseCrawlReports({ via: "container", reports: [blank] });
    if (!parsed.ok) throw new Error(parsed.error);
    expect(await recordCrawls(db, mockBucket().bucket, parsed.reports, "c")).toMatchObject({
      crawls: 1,
      locations: 0,
      absences: 0,
    });
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM essential_absences`).get()).toEqual({ n: 0 });
  });

  it("skips a report for a website lane A no longer stands behind", async () => {
    const { db } = await seeded();
    const parsed = parseCrawlReports({
      via: "container",
      reports: [report({ website_candidate_id: 99 })],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    const summary = await recordCrawls(db, mockBucket().bucket, parsed.reports, "container");
    expect(summary).toMatchObject({ crawls: 0, stale: 1 });
  });

  it("records no absences for a site it could not read", async () => {
    const { db, sqlite } = await seeded();
    const parsed = parseCrawlReports({
      via: "container",
      reports: [report({ site_access: "blocked_waf", pages: [], sitemap_urls: null })],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(db, mockBucket().bucket, parsed.reports, "container");
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM essential_absences`).get()).toEqual({ n: 0 });
    expect(sqlite.prepare(`SELECT site_access FROM essential_crawls`).get()).toEqual({
      site_access: "blocked_waf",
    });
  });
});

describe("essentialsQueue", () => {
  it("lists found websites not yet crawled, most populous first", async () => {
    const { db } = await seeded();
    expect((await essentialsQueue(db)).map((g) => g.id)).toEqual(["1", "2"]);
    const parsed = parseCrawlReports({ via: "c", reports: [report()] });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(db, mockBucket().bucket, parsed.reports, "c");
    expect((await essentialsQueue(db)).map((g) => g.id)).toEqual(["2"]);
  });
});

describe("essentialsQueue retryPartial", () => {
  it("re-queues only sites whose crawls were all partial or unreachable, up to MAX_CRAWL_TRIES", async () => {
    const { db, sqlite } = await seeded();
    const crawl = (gid: string, cid: number, access: string) =>
      sqlite
        .prepare(
          `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
           VALUES (?, ?, ?, 1, '2026-10-14')`,
        )
        .all(gid, cid, access);
    // 1: partial once (retry); 2: partial, then ok (an answer: no retry); 3 (no website) is out.
    crawl("1", 11, "partial");
    crawl("2", 22, "partial");
    crawl("2", 22, "ok");
    expect((await essentialsQueue(db, { retryPartial: true })).map((g) => g.id)).toEqual(["1"]);
    // A first-crawl queue lists neither.
    expect(await essentialsQueue(db)).toEqual([]);
    // Partial, unreachable, partial: three tries are used up.
    crawl("1", 11, "unreachable");
    expect((await essentialsQueue(db, { retryPartial: true })).map((g) => g.id)).toEqual(["1"]);
    crawl("1", 11, "partial");
    expect(await essentialsQueue(db, { retryPartial: true })).toEqual([]);
    expect(MAX_CRAWL_TRIES).toBe(3);
  });

  it("never retries a wall", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access, pages_fetched, crawled_at)
         VALUES ('1', 11, 'blocked_waf', 0, '2026-10-14')`,
      )
      .all();
    expect(await essentialsQueue(db, { retryPartial: true })).toEqual([]);
  });
});

describe("requestRecrawl", () => {
  async function crawled() {
    const s = await seeded();
    const parsed = parseCrawlReports({ via: "c", reports: [report()] });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(s.db, mockBucket().bucket, parsed.reports, "c");
    return s;
  }
  const absences = (sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"]) =>
    sqlite
      .prepare(
        `SELECT category, publisher, note FROM essential_absences ORDER BY category, publisher`,
      )
      .all() as { category: string; publisher: string; note: string }[];
  const statuses = (sqlite: Awaited<ReturnType<typeof seeded>>["sqlite"]) =>
    Object.fromEntries(
      (
        sqlite
          .prepare(`SELECT category, status FROM government_essentials WHERE government_id = '1'`)
          .all() as { category: string; status: string }[]
      ).map((r) => [r.category, r.status]),
    );
  const recrawl = (
    db: D1Database,
    access: string,
    over: Record<string, unknown> = {},
  ): Promise<unknown> => {
    const parsed = parseCrawlReports({
      via: "c",
      reports: [report({ site_access: access, crawled_at: "2026-11-27T05:00:00Z", ...over })],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    return recordCrawls(db, mockBucket().bucket, parsed.reports, "c");
  };

  it("validates the request", () => {
    expect(parseRecrawl({ reason: "scope-fix", government_ids: ["1", "1", "2"] })).toEqual({
      ok: true,
      reason: "scope-fix",
      governmentIds: ["1", "2"],
    });
    expect(parseRecrawl({ reason: "", government_ids: ["1"] }).ok).toBe(false);
    expect(parseRecrawl({ reason: "x", government_ids: [""] }).ok).toBe(false);
    expect(parseRecrawl({ reason: "x" }).ok).toBe(false);
  });

  it("supersedes the earlier crawl's absences (kept, not counted) and queues the site", async () => {
    const { db, sqlite } = await crawled();
    // A research "none" on budget stays: only the crawl's reading is withdrawn.
    sqlite
      .prepare(
        `INSERT INTO essential_absences (government_id, website_candidate_id, category, publisher, recorded_at)
         VALUES ('1', 11, 'budget_finance', 'research', '2026-11-01')`,
      )
      .all();
    expect(statuses(sqlite)["elections"]).toBe("none_found");
    expect(await essentialsQueue(db, { recrawl: true })).toEqual([]);

    const out = await requestRecrawl(db, ["1", "2", "3"], "scope-fix");
    expect(out).toEqual({
      requested: 1,
      already_requested: 0,
      not_crawled: 1,
      no_website: 1,
      superseded_absences: 3,
    });
    const rows = absences(sqlite);
    expect(rows).toHaveLength(4); // nothing deleted
    expect(rows.filter((r) => r.publisher === "crawl")).toEqual([]);
    for (const r of rows.filter((r) => r.publisher !== "research")) {
      expect(r.publisher).toMatch(/^crawl_superseded:\d+$/);
      expect(r.note).toMatch(/\[superseded .*: recrawl scope-fix\]$/);
    }
    // Only the crawl spoke for elections and permits: unresolved until the re-crawl reports.
    // Budget keeps research's none (one publisher): none_found, never confirmed_none.
    expect(statuses(sqlite)).toMatchObject({
      elections: "unresolved",
      permits_licensing: "unresolved",
      budget_finance: "none_found",
    });
    expect((await essentialsQueue(db, { recrawl: true })).map((g) => g.id)).toEqual(["1"]);
    // The other queues are unchanged by a request.
    expect((await essentialsQueue(db)).map((g) => g.id)).toEqual(["2"]);

    // Re-sending while it is open changes nothing.
    expect(await requestRecrawl(db, ["1"], "scope-fix")).toMatchObject({
      requested: 0,
      already_requested: 1,
      superseded_absences: 0,
    });
    const runs = sqlite
      .prepare(
        `SELECT subject_id, status, method, detail FROM flow_runs
         WHERE flow = 'essentials_recrawl' ORDER BY id`,
      )
      .all() as { subject_id: string; status: string; method: string; detail: string | null }[];
    expect(runs.map((r) => [r.subject_id, r.status])).toEqual([
      ["1", "requested"],
      ["2", "not_crawled"],
      ["3", "no_website"],
      ["1", "already_requested"],
    ]);
    expect(JSON.parse(runs[0]!.detail!)).toEqual({
      website_candidate_id: 11,
      after_crawl_id: 1,
      superseded_absences: 3,
    });
    for (const r of runs) expect(RECRAWL_STATUSES).toContain(r.status);
  });

  it("records the re-crawl's own reading and leaves the queue once the site is read", async () => {
    const { db, sqlite } = await crawled();
    await requestRecrawl(db, ["1"], "scope-fix");
    // Partial and unreachable crawls say little: the request stays open, MAX_CRAWL_TRIES times.
    await recrawl(db, "partial");
    await recrawl(db, "unreachable");
    expect((await essentialsQueue(db, { recrawl: true })).map((g) => g.id)).toEqual(["1"]);
    // Now read in full, and the fixed scope finds a budget page the old crawl could not see.
    const summary = await recrawl(db, "ok", {
      sitemap_urls: [
        "https://union.gov/government/public-records",
        "https://union.gov/finance/budget",
      ],
    });
    expect(summary).toMatchObject({ crawls: 1, absences: 2 });
    expect(await essentialsQueue(db, { recrawl: true })).toEqual([]);
    const crawlRows = absences(sqlite).filter((r) => r.publisher === "crawl");
    expect(crawlRows.map((r) => r.category)).toEqual(["elections", "permits_licensing"]);
    expect(statuses(sqlite)).toMatchObject({
      elections: "none_found",
      budget_finance: "unresolved", // a pending guess now, not a crawl absence
    });
    // A later request supersedes the new absences too (the renamed key stays unique).
    expect(await requestRecrawl(db, ["1"], "crawler-v2")).toMatchObject({
      requested: 1,
      superseded_absences: 2,
    });
    expect(absences(sqlite).filter((r) => r.publisher === "crawl")).toEqual([]);
    expect((await essentialsQueue(db, { recrawl: true })).map((g) => g.id)).toEqual(["1"]);
  });

  it("gives up after MAX_CRAWL_TRIES crawls after the request that could not read the site", async () => {
    const { db } = await crawled();
    await requestRecrawl(db, ["1"], "scope-fix");
    for (let i = 0; i < MAX_CRAWL_TRIES; i++) await recrawl(db, "partial");
    expect(await essentialsQueue(db, { recrawl: true })).toEqual([]);
  });

  it("a re-crawl that meets a wall closes the request and restores nothing", async () => {
    const { db, sqlite } = await crawled();
    sqlite
      .prepare(
        `INSERT INTO essential_absences (government_id, website_candidate_id, category, publisher, recorded_at)
         VALUES ('1', 11, 'elections', 'research', '2026-11-01')`,
      )
      .all();
    await refreshEssentials(db, "1", 11, "2026-11-01");
    expect(statuses(sqlite)["elections"]).toBe("confirmed_none");
    await requestRecrawl(db, ["1"], "scope-fix");
    await recrawl(db, "blocked_waf", { pages: [], sitemap_urls: null });
    // The wall is an answer: the request is closed, and no queue serves the site again.
    expect(await essentialsQueue(db, { recrawl: true })).toEqual([]);
    expect(await essentialsQueue(db, { retryPartial: true })).toEqual([]);
    // The old reading stays withdrawn (it was made under the wrong scope): like any walled
    // site, nothing a crawl said counts. Research's own "none" still stands alone.
    expect(absences(sqlite).filter((r) => r.publisher === "crawl")).toEqual([]);
    expect(statuses(sqlite)).toMatchObject({
      elections: "none_found",
      budget_finance: "unresolved",
    });
    // Research and county elections read crawl absences only: the site is in neither.
    expect(await essentialsResearchQueue(db)).toEqual([]);
  });

  it("forgets a request once lane A changes the website", async () => {
    const { db, sqlite } = await crawled();
    await requestRecrawl(db, ["1"], "scope-fix");
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (12, '1', 'https://union.gov/new/', 'manual', '2026-11-01', 'accepted')`,
      )
      .all();
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 12 WHERE government_id = '1'`)
      .all();
    expect(await essentialsQueue(db, { recrawl: true })).toEqual([]);
    // The new website is a first crawl.
    expect((await essentialsQueue(db)).map((g) => g.id)).toContain("1");
  });
});

describe("essentialsQueue random", () => {
  it("samples the same set in a random order", async () => {
    const { db } = await seeded();
    const ids = (await essentialsQueue(db, { random: true, limit: 10 })).map((g) => g.id);
    expect(ids.sort()).toEqual(["1", "2"]);
  });
});

describe("vocabularies", () => {
  it("lists every site access value a crawl can report", () => {
    expect(SITE_ACCESS).toEqual(["ok", "partial", "blocked_waf", "blocked_robots", "unreachable"]);
  });
});

describe("sitemapLocs", () => {
  it("reads All in One SEO's CDATA locs and knows an index", () => {
    const xml = `<?xml version="1.0"?><sitemapindex xmlns="x"><sitemap><loc><![CDATA[https://townofchenangony.gov/post-sitemap.xml]]></loc></sitemap><sitemap><loc><![CDATA[ https://townofchenangony.gov/page-sitemap.xml ]]></loc></sitemap></sitemapindex>`;
    expect(sitemapLocs(xml)).toEqual({
      index: true,
      urls: [
        "https://townofchenangony.gov/post-sitemap.xml",
        "https://townofchenangony.gov/page-sitemap.xml",
      ],
    });
  });

  it("reads plain locs, decodes &amp;, and is not an index", () => {
    const xml = `<urlset><url><loc> https://x.gov/a?b=1&amp;c=2 </loc></url><url><loc>https://x.gov/b</loc></url></urlset>`;
    expect(sitemapLocs(xml)).toEqual({
      index: false,
      urls: ["https://x.gov/a?b=1&c=2", "https://x.gov/b"],
    });
  });

  it("finds nothing in an HTML page served as a sitemap", () => {
    expect(sitemapLocs("<!DOCTYPE html><html><a href='/x'>x</a></html>")).toEqual({
      index: false,
      urls: [],
    });
  });
});

describe("orderSitemaps", () => {
  it("reads pages, then posts, and taxonomies and users last (WordPress core, linden-nj.gov)", () => {
    expect(
      orderSitemaps([
        "https://x.gov/wp-sitemap-users-1.xml",
        "https://x.gov/wp-sitemap-taxonomies-category-1.xml",
        "https://x.gov/wp-sitemap-posts-post-1.xml",
        "https://x.gov/sitemap-misc.xml",
        "https://x.gov/wp-sitemap-posts-page-1.xml",
      ]),
    ).toEqual([
      "https://x.gov/wp-sitemap-posts-page-1.xml",
      "https://x.gov/wp-sitemap-posts-post-1.xml",
      "https://x.gov/wp-sitemap-users-1.xml",
      "https://x.gov/wp-sitemap-taxonomies-category-1.xml",
      "https://x.gov/sitemap-misc.xml",
    ]);
  });
});

describe("framedPages", () => {
  const site = (url: string) => crawlScope(url)!;

  it("follows a frameset's frames on the same host (montgomerycountyny.gov/florida/)", () => {
    const url = "https://www.montgomerycountyny.gov/florida/";
    const html = `<frameset cols="20%,*"><frame src="tfl_navbar.asp"><frame src="tfl_main.asp"></frameset>`;
    expect(framedPages(html, url, site(url))).toEqual([
      "https://www.montgomerycountyny.gov/florida/tfl_navbar.asp",
      "https://www.montgomerycountyny.gov/florida/tfl_main.asp",
    ]);
  });

  it("follows a masked forward to another host (locketownship.com frames locketwp.com)", () => {
    const url = "http://www.locketownship.com/";
    const html = `<frameset rows="100%,*" border="0"><frame src="http://www.locketwp.com" frameborder="0" /></frameset>`;
    expect(framedPages(html, url, site(url))).toEqual(["http://www.locketwp.com/"]);
  });

  it("follows a shell page's iframe to another host (cheektowaga.gov)", () => {
    const url = "https://cheektowaga.gov/";
    const html = `<body><iframe src="https://tocny.org" width="100%"></iframe><a href="/">x</a></body>`;
    expect(framedPages(html, url, site(url))).toEqual(["https://tocny.org/"]);
  });

  it("follows an own-host menu iframe on a page with links (cityofathol.us)", () => {
    const url = "https://www.cityofathol.us/";
    const links = `<a href="/a">a</a><a href="/b">b</a><a href="/c">c</a>`;
    const html = `${links}<iframe src="https://www.cityofathol.us/menu.html"></iframe><iframe src="https://elsewhere.com/ad.html"></iframe>`;
    expect(framedPages(html, url, site(url))).toEqual(["https://www.cityofathol.us/menu.html"]);
  });

  it("skips widgets, frames outside the scope, and plain-page frames", () => {
    const url = "https://x.gov/town/";
    const html = `<iframe src="https://www.youtube.com/embed/abc"></iframe><iframe src="https://calendar.google.com/calendar/embed?src=a%40b.com"></iframe><iframe src="https://x.gov/other/menu.html"></iframe><frame src="/town/nav.html">`;
    expect(framedPages(html, url, site(url))).toEqual([]);
  });

  it("never reads another host's frame from a page hosted on someone else's site", () => {
    const url = "https://county.gov/townships/borup.php";
    const html = `<a href="https://borup.org">site</a><iframe src="https://county.gov/townships/menu.html"></iframe>`;
    expect(framedPages(html, url, site(url))).toEqual([]);
  });
});

describe("supersedeStaleEssentials", () => {
  async function crawled() {
    const s = await seeded();
    const parsed = parseCrawlReports({ via: "c", reports: [report()] });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(s.db, mockBucket().bucket, parsed.reports, "c");
    // Verification confirmed the meetings page: the category is found on candidate 11.
    s.sqlite
      .prepare(`UPDATE essential_locations SET verdict = 'confirmed' WHERE category = 'meetings'`)
      .all();
    await refreshEssentials(s.db, "1", 11, "2026-10-15T00:00:00Z");
    return s;
  }
  type Sqlite = Awaited<ReturnType<typeof seeded>>["sqlite"];
  const rows = (sqlite: Sqlite) =>
    sqlite
      .prepare(
        `SELECT category, status, website_candidate_id cid, location_id
         FROM government_essentials WHERE government_id = '1' ORDER BY category`,
      )
      .all() as { category: string; status: string; cid: number; location_id: number | null }[];
  const flows = (sqlite: Sqlite) =>
    sqlite
      .prepare(
        `SELECT subject_id, status, method, detail FROM flow_runs
         WHERE flow = '${ESSENTIALS_STALE_FLOW}' ORDER BY id`,
      )
      .all() as { subject_id: string; status: string; method: string; detail: string }[];
  const withdraw = (sqlite: Sqlite) =>
    sqlite
      .prepare(
        `UPDATE government_websites SET status = 'unresolved', website_url = NULL,
           candidate_id = NULL WHERE government_id = '1'`,
      )
      .all();
  const switchTo = (sqlite: Sqlite, cid: number, url: string) => {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, '1', ?, 'manual', '2026-11-01', 'accepted')`,
      )
      .all(cid, url);
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = ?, candidate_id = ? WHERE government_id = '1'`,
      )
      .all(url, cid);
  };

  it("leaves rows keyed to the current website alone", async () => {
    const { db, sqlite } = await crawled();
    const before = rows(sqlite);
    expect(before.find((r) => r.category === "meetings")?.status).toBe("found");
    const out = await supersedeStaleEssentials(db, { reason: "test" });
    expect(out).toEqual({
      stale_governments: 0,
      stale_cells: 0,
      stale_found: 0,
      restored_governments: 0,
      more: false,
    });
    expect(rows(sqlite)).toEqual(before);
    expect(flows(sqlite)).toEqual([]);
  });

  it("marks a withdrawn website's rows stale, keeping the candidate and location", async () => {
    const { db, sqlite } = await crawled();
    const before = rows(sqlite);
    withdraw(sqlite);
    const out = await supersedeStaleEssentials(
      db,
      { reason: "takeover-audit" },
      () => new Date("2026-11-28T06:00:00Z"),
    );
    expect(out).toMatchObject({ stale_governments: 1, stale_cells: 7, stale_found: 1 });
    const after = rows(sqlite);
    expect(after.map((r) => r.status)).toEqual(Array(7).fill("stale"));
    // Provenance kept: same candidate, same location (never deleted, never re-keyed).
    expect(after.map((r) => [r.cid, r.location_id])).toEqual(
      before.map((r) => [r.cid, r.location_id]),
    );
    expect(after.every((r) => ESSENTIAL_STATUSES.includes(r.status as never))).toBe(true);
    const f = flows(sqlite);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ subject_id: "1", status: "stale", method: "takeover-audit" });
    expect(JSON.parse(f[0]!.detail)).toEqual({
      website_candidate_id: 11,
      current_candidate_id: null,
      website_status: "unresolved",
      cells: 7,
      found: 1,
      previous: expect.objectContaining({ meetings: "found" }) as unknown,
    });
    // Nothing counts it any more, and a second sweep changes nothing.
    expect(await supersedeStaleEssentials(db, { reason: "again" })).toMatchObject({
      stale_governments: 0,
      restored_governments: 0,
    });
    expect(flows(sqlite)).toHaveLength(1);
  });

  it("marks the old site's rows stale when the website changes; the new site is queued", async () => {
    const { db, sqlite } = await crawled();
    switchTo(sqlite, 12, "https://www.uniontownship.gov/");
    expect((await essentialsQueue(db)).map((g) => [g.id, g.website_candidate_id])).toContainEqual([
      "1",
      12,
    ]);
    const out = await supersedeStaleEssentials(db, { reason: "switch" });
    expect(out).toMatchObject({ stale_governments: 1, stale_cells: 7, stale_found: 1 });
    expect(rows(sqlite).every((r) => r.status === "stale" && r.cid === 11)).toBe(true);
    const detail = JSON.parse(flows(sqlite)[0]!.detail) as Record<string, unknown>;
    expect(detail).toMatchObject({ current_candidate_id: 12, website_status: "found" });
    // The new site's crawl re-derives every category on candidate 12 (stale rows are replaced).
    const parsed = parseCrawlReports({
      via: "c",
      reports: [
        report({
          website_candidate_id: 12,
          pages: [
            {
              url: "https://www.uniontownship.gov/",
              final_url: "https://www.uniontownship.gov/",
              status: 200,
              body: HOME,
            },
          ],
          sitemap_urls: null,
        }),
      ],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(db, mockBucket().bucket, parsed.reports, "c");
    const fresh = rows(sqlite);
    expect(fresh.every((r) => r.cid === 12 && r.status !== "stale")).toBe(true);
    expect(fresh.some((r) => r.status === "found")).toBe(false); // nothing verified yet
  });

  it("re-derives a stale row whose website lane A has put back", async () => {
    const { db, sqlite } = await crawled();
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = NULL WHERE government_id = '1'`)
      .all();
    await supersedeStaleEssentials(db, { reason: "withdrawn" });
    sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 11 WHERE government_id = '1'`)
      .all();
    const out = await supersedeStaleEssentials(db, { reason: "restored" });
    expect(out).toMatchObject({ stale_governments: 0, restored_governments: 1 });
    expect(rows(sqlite).find((r) => r.category === "meetings")?.status).toBe("found");
    expect(rows(sqlite).some((r) => r.status === "stale")).toBe(false);
    expect(flows(sqlite).map((f) => f.status)).toEqual(["stale", "restored"]);
  });

  it("re-derives an earlier, crawled website lane A switched back to (no crawl queued)", async () => {
    const { db, sqlite } = await crawled();
    switchTo(sqlite, 12, "https://www.uniontownship.gov/");
    await supersedeStaleEssentials(db, { reason: "switch" });
    const parsed = parseCrawlReports({
      via: "c",
      reports: [report({ website_candidate_id: 12, pages: [], sitemap_urls: null })],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(db, mockBucket().bucket, parsed.reports, "c");
    expect(rows(sqlite).every((r) => r.cid === 12)).toBe(true);
    // Back to 11: crawled before, so the first-crawl queue does not serve it again.
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://union.gov/', candidate_id = 11
         WHERE government_id = '1'`,
      )
      .all();
    expect((await essentialsQueue(db)).map((g) => g.id)).not.toContain("1");
    const out = await supersedeStaleEssentials(db, { reason: "switch-back" });
    expect(out).toMatchObject({ stale_governments: 1, restored_governments: 1 });
    const back = rows(sqlite);
    expect(back.every((r) => r.cid === 11 && r.status !== "stale")).toBe(true);
    expect(back.find((r) => r.category === "meetings")?.status).toBe("found");
    expect(await supersedeStaleEssentials(db, { reason: "again" })).toMatchObject({
      stale_governments: 0,
      restored_governments: 0,
    });
  });

  it("counts a government once when its rows sit under two old websites", async () => {
    const { db, sqlite } = await crawled();
    switchTo(sqlite, 12, "https://www.uniontownship.gov/");
    sqlite
      .prepare(
        `UPDATE government_essentials SET website_candidate_id = 12
         WHERE government_id = '1' AND category = 'meetings'`,
      )
      .all();
    withdraw(sqlite);
    const out = await supersedeStaleEssentials(db, { reason: "two" });
    expect(out).toMatchObject({ stale_governments: 1, stale_cells: 7 });
  });

  it("treats a government with no website row as withdrawn, and pages by limit", async () => {
    const { db, sqlite } = await crawled();
    // Two more governments with derived rows and no current website.
    for (const gid of ["2", "3"]) {
      sqlite
        .prepare(
          `INSERT OR REPLACE INTO website_candidates (id, government_id, url, source, found_at, verdict)
           VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
        )
        .all(gid === "2" ? 22 : 33, gid, `https://g${gid}.gov/`);
      await refreshEssentials(db, gid, gid === "2" ? 22 : 33, "2026-10-15T00:00:00Z");
    }
    sqlite.prepare(`DELETE FROM government_websites WHERE government_id = '2'`).all();
    // Government 3 never had a government_websites row (seeded unresolved).
    const first = await supersedeStaleEssentials(db, { reason: "page", limit: 1 });
    expect(first).toMatchObject({ stale_governments: 1, more: true });
    const second = await supersedeStaleEssentials(db, { reason: "page", limit: 1 });
    expect(second).toMatchObject({ stale_governments: 1, more: true });
    const third = await supersedeStaleEssentials(db, { reason: "page", limit: 1 });
    expect(third).toMatchObject({ stale_governments: 0, more: false });
    expect(
      flows(sqlite)
        .map((f) => f.subject_id)
        .sort(),
    ).toEqual(["2", "3"]);
    expect(rows(sqlite).some((r) => r.status === "stale")).toBe(false); // gov 1 is current
  });
});

describe("parseStaleSweep", () => {
  it("needs a reason slug and an optional limit in range", () => {
    expect(parseStaleSweep({ reason: "takeover-audit" })).toEqual({
      ok: true,
      reason: "takeover-audit",
      limit: MAX_STALE_GOVERNMENTS,
    });
    expect(parseStaleSweep({ reason: "x", limit: 5 })).toMatchObject({ ok: true, limit: 5 });
    expect(parseStaleSweep({ reason: "Bad Reason" }).ok).toBe(false);
    expect(parseStaleSweep({ reason: "x", limit: 0 }).ok).toBe(false);
    expect(parseStaleSweep({ reason: "x", limit: MAX_STALE_GOVERNMENTS + 1 }).ok).toBe(false);
    expect(parseStaleSweep(null).ok).toBe(false);
  });

  it("lists every flow status the sweep logs", () => {
    expect(STALE_FLOW_STATUSES).toEqual(["stale", "restored"]);
    expect(ESSENTIAL_STATUSES).toContain("stale");
  });
});
