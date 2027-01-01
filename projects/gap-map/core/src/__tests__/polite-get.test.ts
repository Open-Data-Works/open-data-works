import { describe, expect, it } from "vitest";
import {
  MIN_DELAY_MS,
  OUR_ROBOTS_NAMES,
  OutOfTimeError,
  PoliteGetter,
  readRobots,
  robotsAllows,
  robotsRulesAgainst,
} from "../polite-get.js";
import { externalQueue, fetchCandidate, verifyWebsiteCandidates } from "../website-verify.js";
import { scanSitemap } from "../sitemap-scan.js";
import { getterFor, noSleep } from "./polite-test.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

type Answer = { status?: number; body?: string; to?: string } | Error;

/** A scripted web: what each address answers; anything else is a 404. */
function web(answers: Record<string, Answer>) {
  const seen: string[] = [];
  const agents = new Set<string>();
  const fetchFn = ((url: string, init?: RequestInit) => {
    seen.push(url);
    agents.add(new Headers(init?.headers).get("user-agent") ?? "");
    const a = answers[url] ?? { status: 404 };
    if (a instanceof Error) return Promise.reject(a);
    const res = new Response(a.body ?? "", {
      status: a.to ? 301 : (a.status ?? 200),
      headers: a.to
        ? { location: a.to }
        : { "content-type": url.endsWith(".txt") ? "text/plain" : "text/html" },
    });
    Object.defineProperty(res, "url", { value: url });
    return Promise.resolve(res);
  }) as unknown as typeof fetch;
  return { fetchFn, seen, agents };
}
const CLOSED = { body: "User-agent: *\nDisallow: /\n" };
const ask = { accept: "text/html", timeoutMs: 1000 };

describe("readRobots", () => {
  const allows = (txt: string, path: string) =>
    robotsAllows(readRobots(txt), `https://x.gov${path}`);

  it.each(OUR_ROBOTS_NAMES)("obeys a group written for %s, in any case and version", (name) => {
    const txt = `User-agent: *\nAllow: /\n\nUser-agent: ${name.toUpperCase()}/1.0\nDisallow: /\n`;
    expect(allows(txt, "/")).toBe(false);
  });

  it("lets a Disallow under any of our names win", () => {
    const txt = "User-agent: OpenDataWorks\nAllow: /\n\nUser-agent: CivicLedger\nDisallow: /a\n";
    expect(allows(txt, "/a")).toBe(false);
    expect(allows(txt, "/b")).toBe(true);
  });

  it("uses our own group instead of the * group", () => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: CivicLedgerBot\nDisallow: /private\n";
    expect(allows(txt, "/")).toBe(true);
    expect(allows(txt, "/private")).toBe(false);
  });

  it("reads grouped agents, comments and the longest rule; another bot's rules are not ours", () => {
    expect(allows("User-agent: a\nUser-agent: *\nDisallow: /x # no\n", "/x")).toBe(false);
    expect(allows("User-agent: *\nDisallow: /a\nAllow: /a/b\n", "/a/b")).toBe(true);
    expect(allows("User-agent: Googlebot\nDisallow: /\n", "/")).toBe(true);
    // A name is matched whole: "bot" and "data" are not us.
    expect(allows("User-agent: bot\nDisallow: /\n\nUser-agent: data\nDisallow: /", "/")).toBe(true);
    expect(allows("User-agent: *\nDisallow:\n", "/")).toBe(true);
    expect(allows("\uFEFFUser-agent: *\rDisallow: /\r", "/")).toBe(false);
  });

  it("matches an address however it is percent-encoded", () => {
    expect(allows("User-agent: *\nDisallow: /%7Etown\n", "/~town/a")).toBe(false);
    expect(allows("User-agent: *\nDisallow: /city council/\n", "/city%20council/a")).toBe(false);
    expect(allows("User-agent: *\nDisallow: /caf\u00e9\n", "/caf%c3%a9")).toBe(false);
  });

  it("waits the longest Crawl-delay asked of us, never less than our own minimum", () => {
    expect(readRobots("User-agent: *\nCrawl-delay: 10\n").delayMs).toBe(10_000);
    expect(readRobots("User-agent: *\nCrawl-delay: 1\n").delayMs).toBe(MIN_DELAY_MS);
    expect(readRobots("User-agent: *\nCrawl-delay: soon\n").delayMs).toBe(MIN_DELAY_MS);
    expect(
      readRobots(
        "User-agent: civicledger\nCrawl-delay: 5\nUser-agent: civicdirectory\nCrawl-delay: 7",
      ).delayMs,
    ).toBe(7_000);
  });
});

describe("PoliteGetter", () => {
  it("never requests a page robots.txt closes", async () => {
    const { fetchFn, seen } = web({ "https://x.gov/robots.txt": CLOSED });
    expect(await getterFor(fetchFn).get("https://x.gov/", ask)).toEqual({
      refused: "disallowed",
      blockedUrl: "https://x.gov/",
    });
    expect(seen).toEqual(["https://x.gov/robots.txt"]);
  });

  it("asks each redirect hop's robots.txt before following it", async () => {
    const { fetchFn, seen } = web({
      "https://x.gov/": { to: "https://y.gov/home" },
      "https://y.gov/robots.txt": CLOSED,
    });
    expect(await getterFor(fetchFn).get("https://x.gov/", ask)).toEqual({
      refused: "disallowed",
      blockedUrl: "https://y.gov/home",
    });
    expect(seen).not.toContain("https://y.gov/home");
  });

  it("follows relative redirects and gives up on a loop", async () => {
    const ok = web({ "https://x.gov/": { to: "/home" }, "https://x.gov/home": { body: "hi" } });
    expect(await getterFor(ok.fetchFn).get("https://x.gov/", ask)).toMatchObject({
      url: "https://x.gov/home",
    });
    const loop = web({ "https://x.gov/": { to: "/" } });
    await expect(getterFor(loop.fetchFn).get("https://x.gov/", ask)).rejects.toThrow("redirects");
  });

  it("gives a redirect back as the answer when told not to follow", async () => {
    const { fetchFn, seen } = web({ "https://a.gov/x": { to: "https://b.gov/y" } });
    const got = await new PoliteGetter(fetchFn, { sleep: noSleep }).get("https://a.gov/x", {
      ...ask,
      follow: false,
    });
    if ("refused" in got) throw new Error(got.refused);
    expect(got.res.status).toBe(301);
    expect(got.res.headers.get("location")).toBe("https://b.gov/y");
    expect(seen).toEqual(["https://a.gov/robots.txt", "https://a.gov/x"]);
  });

  it("reads nothing when robots.txt answers 5xx or asks for too long a delay", async () => {
    const down = web({ "https://x.gov/robots.txt": { status: 503 } });
    expect(await getterFor(down.fetchFn).get("https://x.gov/", ask)).toMatchObject({
      refused: "robots_unreachable",
    });
    const slow = web({ "https://x.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 60" } });
    expect(await getterFor(slow.fetchFn).get("https://x.gov/", ask)).toMatchObject({
      refused: "crawl_delay",
    });
  });

  it("takes a bot wall on robots.txt as the site's answer and goes no further", async () => {
    const wall = { status: 403, body: "<title>Just a moment...</title>" };
    const { fetchFn, seen } = web({ "https://x.gov/robots.txt": wall });
    const got = await getterFor(fetchFn).get("https://x.gov/a", ask);
    expect("res" in got && [got.res.status, got.url]).toEqual([403, "https://x.gov/a"]);
    expect(seen).toHaveLength(1);
  });

  it("does not take a missing file's own page for a wall, whatever script it carries", async () => {
    const script = `<html><script src="/_Incapsula_Resource?x"></script>${"word ".repeat(5000)}`;
    for (const status of [404, 200]) {
      const { fetchFn } = web({
        "https://x.gov/robots.txt": { status, body: script },
        "https://x.gov/": { body: "<title>Home</title>" },
      });
      const got = await getterFor(fetchFn).get("https://x.gov/", ask);
      expect("res" in got && (await got.res.text())).toBe("<title>Home</title>");
    }
  });

  it("reads one robots.txt for http, https and www., each request in its turn", async () => {
    const { fetchFn, seen } = web({
      "http://x.gov/robots.txt": { to: "https://x.gov/robots.txt" },
      "https://x.gov/robots.txt": { to: "https://www.x.gov/robots.txt" },
      "https://www.x.gov/robots.txt": { body: "User-agent: *\nDisallow: /private\n" },
      "http://x.gov/": { to: "https://x.gov/" },
      "https://x.gov/": { to: "https://www.x.gov/" },
      "https://www.x.gov/": { body: "home" },
    });
    let now = 0;
    const getter = new PoliteGetter(fetchFn, {
      clock: () => now,
      sleep: (ms) => Promise.resolve(void (now += ms)),
    });
    expect(await getter.get("http://x.gov/", ask)).toMatchObject({ url: "https://www.x.gov/" });
    expect(seen).toHaveLength(6);
    expect(now).toBe(5 * MIN_DELAY_MS);
  });

  it("does not follow robots.txt to an ordinary page", async () => {
    const { fetchFn, seen } = web({
      "http://x.gov/robots.txt": { to: "https://www.x.gov/" },
      "http://x.gov/": { to: "https://www.x.gov/" },
      "https://www.x.gov/robots.txt": CLOSED,
    });
    expect(await getterFor(fetchFn).get("http://x.gov/", ask)).toMatchObject({
      refused: "disallowed",
    });
    expect(seen).not.toContain("https://www.x.gov/");
  });

  it("starts nothing once the run's time is up", async () => {
    const { fetchFn, seen } = web({
      "https://x.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 30\n" },
    });
    let now = 0;
    const getter = new PoliteGetter(fetchFn, {
      budgetMs: 70_000,
      clock: () => now,
      sleep: (ms) => Promise.resolve(void (now += ms)),
    });
    for (const path of ["a", "b"]) await getter.get(`https://x.gov/${path}`, ask);
    await expect(getter.get("https://x.gov/c", ask)).rejects.toThrow(OutOfTimeError);
    expect(seen).toHaveLength(3);
  });

  it("repeats a POST only on a 307 or 308, and keeps headers to the site they were for", async () => {
    const sent: [string, string, string | null, string | null][] = [];
    const to: Record<string, [number, string]> = {
      "https://a.gov/keep": [307, "/next"],
      "https://a.gov/next": [302, "https://b.gov/page"],
    };
    const fetchFn = ((url: string, init: RequestInit) => {
      if (!url.endsWith("/robots.txt"))
        sent.push([
          url,
          init.method ?? "GET",
          init.body as string,
          new Headers(init.headers).get("cookie"),
        ]);
      const [status, location] = to[url] ?? [url.endsWith("/robots.txt") ? 404 : 200, ""];
      return Promise.resolve(new Response(null, { status, headers: location ? { location } : {} }));
    }) as unknown as typeof fetch;
    const headers = { Cookie: "s=1", "User-Agent": "someone else" };
    await getterFor(fetchFn).get("https://a.gov/keep", {
      ...ask,
      method: "POST",
      body: "x=1",
      headers,
    });
    expect(sent.map((r) => r.map((v) => v ?? null))).toEqual([
      ["https://a.gov/keep", "POST", "x=1", "s=1"],
      ["https://a.gov/next", "POST", "x=1", "s=1"],
      ["https://b.gov/page", "GET", null, null],
    ]);
  });

  it("names the rules that close a page", () => {
    const policy = readRobots("User-agent: *\nDisallow: /b\nDisallow: /a\nAllow: /a/open\n");
    expect(robotsRulesAgainst(policy, "https://x.gov/a/1").map((r) => r.path)).toEqual(["/a"]);
  });

  it("spaces requests to one site, www. included, and not those to different sites", async () => {
    let now = 0;
    const starts: [string, number][] = [];
    const { fetchFn } = web({
      "https://slow.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 5" },
    });
    const timed = ((url: string, init?: RequestInit) => {
      starts.push([url, now]);
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    const getter = new PoliteGetter(timed, {
      clock: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
    });
    await getter.get("https://x.gov/", ask);
    await getter.get("https://www.x.gov/", ask);
    expect(starts.map(([, t]) => t)).toEqual([0, 2000, 4000, 6000]);
    await getter.get("https://slow.gov/", ask);
    await getter.get("https://slow.gov/b", ask);
    // Five seconds from robots.txt itself on.
    expect(starts.slice(4).map(([, t]) => t - 6000)).toEqual([0, 5000, 10000]);
  });

  it("serverOf: sites of one server take turns, and only they", async () => {
    let now = 0;
    const starts: [string, number][] = [];
    const lookups: string[] = [];
    const { fetchFn } = web({
      "https://a.gov/robots.txt": { body: "User-agent: *\nCrawl-delay: 10" },
    });
    const timed = ((url: string, init?: RequestInit) => {
      starts.push([new URL(url).hostname, now]);
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    const getter = new PoliteGetter(timed, {
      clock: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
      serverOf: (host) => {
        lookups.push(host);
        return Promise.resolve(host === "c.gov" ? "192.0.3" : "192.0.2");
      },
    });
    await getter.get("https://a.gov/", ask);
    // Two seconds after the server's last request, not a.gov's own ten.
    await getter.get("https://b.gov/", ask);
    await getter.get("https://c.gov/", ask);
    expect(starts).toEqual([
      ["a.gov", 0],
      ["a.gov", 10_000],
      ["b.gov", 12_000],
      ["b.gov", 14_000],
      ["c.gov", 14_000],
      ["c.gov", 16_000],
    ]);
    expect(lookups).toEqual(["a.gov", "b.gov", "c.gov"]);
  });

  it("runsOn: waits as many times longer as there are runs on the server", async () => {
    const getter = new PoliteGetter(web({}).fetchFn, {
      clock: () => 0,
      sleep: () => Promise.resolve(),
      serverOf: () => Promise.resolve("192.0.2"),
      runsOn: (server) => (server === "192.0.2" ? 1 : 0),
    });
    const turns = [await getter.turn("https://a.gov/", 0), await getter.turn("https://b.gov/", 0)];
    expect(turns).toEqual([0, 4000]);
  });

  it("serverOf: sites asked together never get the same turn", async () => {
    const starts: number[] = [];
    const waits: number[] = [];
    const getter = new PoliteGetter(web({}).fetchFn, {
      clock: () => 0,
      sleep: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
      serverOf: () => Promise.resolve("unknown"),
    });
    await Promise.all(
      ["a", "b", "c", "d"].map(async (h) =>
        starts.push(await getter.turn(`https://${h}.gov/`, 2000)),
      ),
    );
    expect(starts.sort((x, y) => x - y)).toEqual([0, 2000, 4000, 6000]);
    expect(waits).toEqual([2000, 4000, 6000]);
  });

  it("oneServerMs: every request waits that long, and a robots.txt may ask for as much", async () => {
    let now = 0;
    const starts: number[] = [];
    const delay = (s: number) => ({ body: `User-agent: *\nCrawl-delay: ${s}` });
    const { fetchFn } = web({
      "https://a.vendor.com/robots.txt": delay(60),
      "https://b.vendor.com/robots.txt": delay(61),
    });
    const timed = ((url: string, init?: RequestInit) => {
      starts.push(now);
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    const getter = new PoliteGetter(timed, {
      oneServerMs: 60_000,
      clock: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
    });
    expect(await getter.get("https://a.vendor.com/x", ask)).toHaveProperty("res");
    expect(await getter.get("https://b.vendor.com/x", ask)).toMatchObject({
      refused: "crawl_delay",
    });
    await getter.get("https://a.vendor.com/y", ask);
    expect(starts).toEqual([0, 60_000, 120_000, 180_000]);
  });
});

// www.town.gov/robots.txt led to cms2.revize.com, which had refused us (2026-12-24).
describe("a robots.txt kept on a site that refused us", () => {
  const refusal = { reader: "worker" as const, at: "2026-12-08T00:00:00.000Z", until: null };
  const town = () =>
    web({
      "https://town.gov/robots.txt": { to: "https://cms.vendor.com/town/robots.txt" },
      "https://cms.vendor.com/town/robots.txt": { body: "User-agent: *\nAllow: /\n" },
      "https://town.gov/": { body: "<title>Town</title>" },
    });

  it("is not asked for, nor is the page, and the answer stays the town's own", async () => {
    const { fetchFn, seen } = town();
    const closed = (url: string) => (new URL(url).host === "cms.vendor.com" ? refusal : null);
    const getter = new PoliteGetter(fetchFn, { sleep: noSleep, closed });
    const got = await getter.get("https://town.gov/", ask);
    expect(got).toMatchObject({ url: "https://town.gov/", notAsked: refusal });
    await getter.get("https://town.gov/b", ask);
    expect(seen).toEqual(["https://town.gov/robots.txt"]);
  });

  it("is not asked by one who waited for its turn while it refused another", async () => {
    const { fetchFn, seen } = vendor({ status: 403 });
    const getter = new PoliteGetter(fetchFn, {
      sleep: () => new Promise((r) => setTimeout(r, 20)),
    });
    await Promise.all(["town", "village"].map((t) => getter.get(`https://${t}.gov/agendas`, ask)));
    expect(seen.filter((u) => u.includes("cms.vendor.com"))).toHaveLength(1);
  });

  const vendor = (answer: Answer) =>
    web({
      "https://town.gov/robots.txt": { to: "https://cms.vendor.com/town/robots.txt" },
      "https://village.gov/robots.txt": { to: "https://cms.vendor.com/village/robots.txt" },
      "https://cms.vendor.com/town/robots.txt": answer,
      "https://town.gov/": { body: "<title>Town</title>" },
    });

  it.each([
    { status: 429 },
    { status: 403 },
    { body: "<html><title>Just a moment...</title></html>" },
  ])("names that site when it refuses now, and asks it no more: %j", async (answer) => {
    const { fetchFn, seen } = vendor(answer);
    const getter = new PoliteGetter(fetchFn, { sleep: noSleep });
    expect(await getter.get("https://town.gov/", ask)).toMatchObject({
      url: "https://town.gov/",
      notAsked: { reader: "worker" },
      refusedNow: "https://cms.vendor.com/town/robots.txt",
    });
    const next = await getter.get("https://village.gov/", ask);
    expect(next).toMatchObject({ url: "https://village.gov/", notAsked: { reader: "worker" } });
    expect(next).not.toHaveProperty("refusedNow");
    expect(seen).toEqual([
      "https://town.gov/robots.txt",
      "https://cms.vendor.com/town/robots.txt",
      "https://village.gov/robots.txt",
    ]);
  });

  it("does not say the page moved there when that site's server is down", async () => {
    const getter = new PoliteGetter(vendor({ status: 522 }).fetchFn, { sleep: noSleep });
    const got = await getter.get("https://town.gov/", ask);
    expect(got).toEqual({
      refused: "robots_unreachable",
      blockedUrl: "https://town.gov/",
      status: 522,
    });
  });

  it("is read as before when that site did not refuse us", async () => {
    const { fetchFn, seen } = town();
    const got = await new PoliteGetter(fetchFn, { sleep: noSleep }).get("https://town.gov/", ask);
    expect(got).toMatchObject({ url: "https://town.gov/" });
    expect(seen).toHaveLength(3);
  });
});

describe("fetchCandidate and robots.txt", () => {
  it("does not try another spelling of a closed site", async () => {
    const { fetchFn, seen } = web({ "https://www.x.gov/robots.txt": CLOSED });
    const page = await fetchCandidate(getterFor(fetchFn), "https://www.x.gov/");
    expect(page).toMatchObject({ status: null, robots: { reason: "disallowed" } });
    expect(seen).toEqual(["https://www.x.gov/robots.txt"]);
  });

  it("does not judge a page that only points on to a closed one", async () => {
    const { fetchFn } = web({
      "https://x.gov/": { body: `<meta http-equiv="refresh" content="0;url=https://y.gov/">` },
      "https://y.gov/robots.txt": CLOSED,
    });
    const page = await fetchCandidate(getterFor(fetchFn), "https://x.gov/");
    expect(page.robots).toEqual({ reason: "disallowed", blockedUrl: "https://y.gov/" });
  });

  it("lands on the other site when a lapsed domain bounces robots.txt to its wall", async () => {
    const res = new Response("<title>Just a moment...</title>", { status: 403 });
    Object.defineProperty(res, "url", { value: "https://parked.example/robots.txt" });
    const fetchFn = (() => Promise.resolve(res)) as unknown as typeof fetch;
    const page = await fetchCandidate(getterFor(fetchFn), "https://lapsed.org/");
    expect(page.finalUrl).toBe("https://parked.example/");
  });
});

describe("the scheduled check of a site robots.txt closes (real SQL)", () => {
  const bucket = { put: () => Promise.resolve({}) } as unknown as R2Bucket;
  const READ = "2026-08-01T00:00:00.000Z";
  const setup = async (source = "directory") => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: "1", name: "TOWN OF NEWTOWN" }]);
    sqlite.exec(`INSERT INTO website_candidates
      (id, government_id, url, source, found_at, verdict, verified_at, reasons, final_url, score)
      VALUES (10, '1', 'https://newtown.example/', '${source}', '2026-07-01', 'accepted',
              '${READ}', '["title_phrase","via:worker"]', 'https://newtown.example/', 0.9)`);
    return { db, sqlite };
  };
  const makeCurrent = (sqlite: Awaited<ReturnType<typeof setup>>["sqlite"]) =>
    sqlite.exec(`INSERT OR REPLACE INTO government_websites
      (government_id, website_url, status, candidate_id, checked_at, updated_at)
      VALUES ('1', 'https://newtown.example/', 'found', 10, '${READ}', '${READ}')`);
  const run = (db: D1Database, fetchImpl: typeof fetch, day: string) =>
    verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      recheckStale: true,
      fetchImpl,
      sleep: noSleep,
      now: () => new Date(day),
    });
  const closed = () => web({ "https://newtown.example/robots.txt": CLOSED });

  it("keeps the website, its verdict and the date we last read it, and logs why", async () => {
    const { db, sqlite } = await setup();
    makeCurrent(sqlite);
    const s = await run(db, closed().fetchFn, "2026-12-23T12:00:00Z");
    expect(s).toMatchObject({ rechecked: 1, blockedByRobots: 1, websitesWithdrawn: 0 });
    expect(sqlite.prepare("SELECT * FROM government_websites").all()[0]).toMatchObject({
      status: "found",
      website_url: "https://newtown.example/",
      candidate_id: 10,
      checked_at: READ,
    });
    expect(sqlite.prepare("SELECT * FROM website_candidates").all()[0]).toMatchObject({
      verdict: "accepted",
      verified_at: READ,
      final_url: "https://newtown.example/",
      reasons: '["title_phrase","via:worker","robots:disallowed"]',
    });
    expect(sqlite.prepare("SELECT * FROM flow_runs").all()).toMatchObject([
      { status: "blocked_by_robots", failure_reason: "disallowed", method: "worker" },
    ]);
  });

  it("asks again after 30 days, not every ten minutes, and reads the site once it opens", async () => {
    const { db, sqlite } = await setup();
    makeCurrent(sqlite);
    await run(db, closed().fetchFn, "2026-12-23T12:00:00Z");
    const soon = closed();
    expect((await run(db, soon.fetchFn, "2026-12-23T12:10:00Z")).rechecked).toBe(0);
    expect(soon.seen).toEqual([]);
    const page = `<title>Town of Newtown</title><nav>Town Council Agendas Minutes Clerk Ordinances</nav>`;
    const open = web({ "https://newtown.example/": { body: page } });
    const s = await run(db, open.fetchFn, "2027-01-23T12:00:00Z");
    expect(s).toMatchObject({ rechecked: 1, verdicts: { accepted: 1 } });
    const c = sqlite.prepare("SELECT reasons, verified_at FROM website_candidates").all()[0] as {
      reasons: string;
      verified_at: string;
    };
    expect(c.reasons).not.toContain("robots:");
    expect(c.verified_at.slice(0, 10)).toBe("2027-01-23");
  });

  it.each([429, 403, 522])(
    "keeps a website whose robots.txt is kept on a vendor's host that answers %i",
    async (status) => {
      const { db, sqlite } = await setup();
      makeCurrent(sqlite);
      const { fetchFn } = web({
        "https://newtown.example/robots.txt": { to: "https://cms.vendor.com/newtown/robots.txt" },
        "https://cms.vendor.com/newtown/robots.txt": { status },
      });
      const s = await run(db, fetchFn, "2026-12-23T12:00:00Z");
      expect(s.websitesWithdrawn).toBe(0);
      expect(site(sqlite)).toMatchObject({ status: "found", candidate_id: 10 });
      const noted = sqlite
        .prepare("SELECT subject_id, status FROM flow_runs WHERE flow = 'site_refusal'")
        .all();
      expect(noted).toEqual(
        status === 522 ? [] : [{ subject_id: "cms.vendor.com", status: "refused" }],
      );
    },
  );

  it("keeps a website whose page only points on to one a vendor's refusal closes", async () => {
    const { db, sqlite } = await setup();
    makeCurrent(sqlite);
    const { fetchFn } = web({
      "https://newtown.example/": {
        body: `<meta http-equiv="refresh" content="0;url=https://www2.newtown.example/">`,
      },
      "https://www2.newtown.example/robots.txt": { to: "https://cms.vendor.com/n/robots.txt" },
      "https://cms.vendor.com/n/robots.txt": { status: 403 },
    });
    const s = await run(db, fetchFn, "2026-12-23T12:00:00Z");
    expect(s.websitesWithdrawn).toBe(0);
    expect(site(sqlite)).toMatchObject({ status: "found", candidate_id: 10 });
    expect(
      sqlite.prepare("SELECT subject_id FROM flow_runs WHERE flow = 'site_refusal'").all(),
    ).toEqual([{ subject_id: "cms.vendor.com" }]);
  });

  const row = (sqlite: Awaited<ReturnType<typeof setup>>["sqlite"]) =>
    sqlite.prepare("SELECT verdict, verified_at, reasons FROM website_candidates").all()[0];
  const site = (sqlite: Awaited<ReturnType<typeof setup>>["sqlite"]) =>
    sqlite.prepare("SELECT status, candidate_id FROM government_websites").all()[0];

  it("puts back the verdict and date the row had, not a better one", async () => {
    const { db, sqlite } = await setup();
    makeCurrent(sqlite);
    sqlite.exec(`UPDATE website_candidates SET verdict = 'inconclusive',
      reasons = '["blocked:http_403","via:worker"]'`);
    // Another candidate's check moved the government's own date since.
    sqlite.exec("UPDATE government_websites SET checked_at = '2026-11-11T00:00:00.000Z'");
    await run(db, closed().fetchFn, "2026-12-23T12:00:00Z");
    expect(row(sqlite)).toEqual({
      verdict: "inconclusive",
      verified_at: READ,
      reasons: '["blocked:http_403","via:worker","robots:disallowed"]',
    });
    expect((await run(db, closed().fetchFn, "2026-12-23T12:10:00Z")).rechecked).toBe(0);
  });

  it("still withdraws a domain that now points to another site, though that one is closed", async () => {
    for (const [to, reason] of [
      ["https://www.facebook.com/town", "social_media"],
      ["https://chamber.example/", "off_site:chamber.example"],
    ] as const) {
      const { db, sqlite } = await setup();
      makeCurrent(sqlite);
      const moved = web({
        "https://newtown.example/": { to },
        [`${new URL(to).origin}/robots.txt`]: CLOSED,
      });
      const s = await run(db, moved.fetchFn, "2026-12-23T12:00:00Z");
      expect(s).toMatchObject({ websitesWithdrawn: 1, blockedByRobots: 0 });
      expect(site(sqlite)).toMatchObject({ status: "unresolved", candidate_id: null });
      expect((row(sqlite) as { reasons: string }).reasons).toContain(reason);
      expect(moved.seen).not.toContain(to);
    }
  });

  it("keeps a website through robots.txt server errors, however long: its pages may work", async () => {
    const { db, sqlite } = await setup();
    makeCurrent(sqlite);
    for (const day of ["2026-12-23", "2027-01-23", "2027-02-23"]) {
      const down = web({ "https://newtown.example/robots.txt": { status: 500 } });
      expect(await run(db, down.fetchFn, `${day}T12:00:00Z`)).toMatchObject({
        blockedByRobots: 1,
        websitesWithdrawn: 0,
      });
    }
    expect(row(sqlite)).toMatchObject({ verdict: "accepted", verified_at: READ });
  });

  it.each([CLOSED, { status: 500 }])(
    "keeps a website that moved to its new domain when that domain closes (%o)",
    async (robots) => {
      const { db, sqlite } = await setup();
      makeCurrent(sqlite);
      sqlite.exec("UPDATE website_candidates SET final_url = 'https://new.example/'");
      const moved = web({
        "https://newtown.example/": { to: "https://new.example/" },
        "https://new.example/robots.txt": robots,
      });
      const s = await run(db, moved.fetchFn, "2026-12-23T12:00:00Z");
      expect(s).toMatchObject({ blockedByRobots: 1, websitesWithdrawn: 0 });
      expect(site(sqlite)).toMatchObject({ status: "found", candidate_id: 10 });
      expect(row(sqlite)).toMatchObject({ verdict: "accepted", verified_at: READ });
    },
  );

  it.each([true, false])("gives a row back when its time is up (website: %s)", async (current) => {
    const { db, sqlite } = await setup();
    if (current) makeCurrent(sqlite);
    else sqlite.exec("UPDATE website_candidates SET verdict = 'pending', verified_at = NULL");
    const before = row(sqlite);
    let ms = 0;
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      recheckStale: true,
      fetchImpl: web({}).fetchFn,
      polite: { budgetMs: 1_000, clock: () => ms, sleep: (n) => Promise.resolve(void (ms += n)) },
      now: () => new Date("2026-12-23T12:00:00Z"),
    });
    expect(s).toMatchObject({ outOfTime: 1, checked: 0, websitesWithdrawn: 0 });
    expect(row(sqlite)).toEqual(before);
    expect(sqlite.prepare("SELECT * FROM flow_runs").all()).toEqual([]);
  });

  it("does not judge a listing without the linked page it had no time for", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec("UPDATE governments SET state = 'NY'");
    makeCurrent(sqlite);
    const before = row(sqlite);
    // A tourism-like homepage: accepted only through its Government link.
    const story = "Our history goes back to the first families who settled by the creek. ".repeat(
      12,
    );
    const home = `<title>Newtown, New York - Our History</title><p>Newtown, New York. ${story}</p><a href="/government">Government</a>`;
    let ms = 0;
    const w = web({ "https://newtown.example/": { body: home } });
    const s = await verifyWebsiteCandidates(db, bucket, {
      limit: 5,
      recheckStale: true,
      fetchImpl: w.fetchFn,
      polite: { budgetMs: 3_000, clock: () => ms, sleep: (n) => Promise.resolve(void (ms += n)) },
      now: () => new Date("2026-12-23T12:00:00Z"),
    });
    expect(w.seen).toEqual(["https://newtown.example/robots.txt", "https://newtown.example/"]);
    expect(s).toMatchObject({ outOfTime: 1, websitesWithdrawn: 0 });
    expect(row(sqlite)).toEqual(before);
  });

  it("judges a candidate's robots.txt server error as the site's answer, as before", async () => {
    const { db, sqlite } = await setup();
    sqlite.exec("UPDATE website_candidates SET verdict = 'pending', reasons = NULL");
    const down = web({ "https://newtown.example/robots.txt": { status: 502 } });
    await run(db, down.fetchFn, "2026-12-23T12:00:00Z");
    expect(row(sqlite)).toMatchObject({
      verdict: "unreachable",
      reasons: '["http_502","via:worker"]',
    });
    expect(await externalQueue(db, 0, 10, new Date("2027-01-03T12:00:00Z"))).toHaveLength(1);
  });

  it.each(["directory", "cisa_dotgov", "ai"])(
    "never accepts an unread %s candidate on its source's word",
    async (source) => {
      const { db, sqlite } = await setup(source);
      sqlite.exec("UPDATE website_candidates SET verdict = 'pending', reasons = NULL");
      const s = await run(db, closed().fetchFn, "2026-12-23T12:00:00Z");
      expect(s).toMatchObject({ blockedByRobots: 1, websitesFound: 0 });
      expect(sqlite.prepare("SELECT * FROM website_candidates").all()[0]).toMatchObject({
        verdict: "inconclusive",
        reasons: '["robots:disallowed","via:worker"]',
      });
    },
  );
});

describe("scanSitemap and robots.txt", () => {
  it("asks for no sitemap robots.txt closes", async () => {
    const { fetchFn, seen } = web({ "https://x.gov/robots.txt": CLOSED });
    expect(await scanSitemap("x.gov", { fetchImpl: fetchFn, sleep: noSleep })).toEqual({
      status: "blocked_by_robots",
    });
    expect(seen).toEqual(["https://x.gov/robots.txt"]);
  });
});
