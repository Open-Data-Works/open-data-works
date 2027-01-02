import { describe, expect, it } from "vitest";
import { parseCrawlReports, recordCrawls } from "../essentials-crawl.js";
import type { FoundHit } from "../essentials-crawl.js";
import {
  ESSENTIALS_REDETECT_FLOW,
  MAX_CRAWL_PROPOSALS,
  MIN_REDETECT_SCORE,
  REDETECT_STATUSES,
  nextBestHit,
  redetectRejected,
} from "../essentials-redetect.js";
import { samePageKey } from "../essentials-link-evidence.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

/** An in-memory R2 bucket: what recordCrawls puts, redetect lists and reads back. */
function memoryBucket() {
  const objects = new Map<string, { body: string; customMetadata: Record<string, string> }>();
  let gets = 0;
  const bucket = {
    put: async (key: string, body: string, opts?: { customMetadata?: Record<string, string> }) => {
      objects.set(key, { body, customMetadata: opts?.customMetadata ?? {} });
      return {};
    },
    list: async (opts?: { prefix?: string }) => ({
      objects: [...objects.keys()]
        .filter((k) => k.startsWith(opts?.prefix ?? ""))
        .sort()
        .map((key) => ({ key })),
      truncated: false,
    }),
    get: async (key: string) => {
      gets++;
      const o = objects.get(key);
      return o ? { customMetadata: o.customMetadata, text: async () => o.body } : null;
    },
  } as unknown as R2Bucket;
  return { bucket, objects, gets: () => gets };
}

const HOME = `<html><body>
  <a href="https://twp.gov/treasurer">Treasurer</a>
  <a href="https://twp.gov/finance/">Finance Department</a>
  <a href="https://twp.gov/agendas">Agendas &amp; Minutes</a>
  <a href="https://twp.gov/uploads/flyer.pdf">Download</a>
  <a href="https://bsaonline.com/?uid=846">Online Services</a>
</body></html>`;

/** Township 10 crawled (its budget pick: the treasurer, ahead of nothing else in 2026-10). */
async function world() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "10", name: "Union Township", status: "found", state: "MI" },
    { id: "11", name: "Other Township", status: "found", state: "MI" },
  ]);
  for (const [gid, cid] of [
    ["10", 100],
    ["11", 110],
  ] as const) {
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (?, ?, ?, 'manual', '2026-10-01', 'accepted')`,
      )
      .all(cid, gid, "https://twp.gov/");
    sqlite
      .prepare(
        `UPDATE government_websites SET website_url = 'https://twp.gov/', candidate_id = ?
         WHERE government_id = ?`,
      )
      .all(cid, gid);
  }
  const { bucket, objects, gets } = memoryBucket();
  const parsed = parseCrawlReports({
    via: "container",
    reports: [
      {
        government_id: "10",
        website_candidate_id: 100,
        site_access: "ok",
        crawled_at: "2026-10-15T06:07:45Z",
        pages: [
          { url: "https://twp.gov/", final_url: "https://twp.gov/", status: 200, body: HOME },
        ],
        sitemap_urls: null,
      },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.error);
  await recordCrawls(db, bucket, parsed.reports, "container");
  const locs = () =>
    sqlite
      .prepare(
        `SELECT category, url, verdict, method, crawl_id, source_ref, found_on_url
         FROM essential_locations WHERE government_id = '10' ORDER BY id`,
      )
      .all();
  const reject = (category: string) =>
    sqlite
      .prepare(
        `UPDATE essential_locations SET verdict = 'rejected'
         WHERE government_id = '10' AND category = ? AND verdict = 'pending'`,
      )
      .all(category);
  const runs = () =>
    sqlite
      .prepare(
        `SELECT status, method, json_extract(detail, '$.category') AS category
         FROM flow_runs WHERE flow = '${ESSENTIALS_REDETECT_FLOW}' ORDER BY id`,
      )
      .all();
  return { db, sqlite, bucket, objects, gets, locs, reject, runs };
}

describe("redetectRejected", () => {
  it("proposes the crawl's next-best page once the first pick was rejected, from R2, pending", async () => {
    const w = await world();
    // The crawl's budget pick is the finance department (a finance label outranks the treasurer).
    expect(w.locs().find((l) => l["category"] === "budget_finance")?.["url"]).toBe(
      "https://twp.gov/finance/",
    );
    w.reject("budget_finance");
    const out = await redetectRejected(w.db, w.bucket, { reason: "round2" });
    expect(out).toMatchObject({ checked: 1, proposed: 1, exhausted: 0, no_pages: 0, next: null });
    const budget = w.locs().filter((l) => l["category"] === "budget_finance");
    expect(budget).toHaveLength(2);
    expect(budget[1]).toMatchObject({
      url: "https://twp.gov/treasurer",
      verdict: "pending",
      method: "weak_label",
      source_ref: "redetect:round2",
      found_on_url: "https://twp.gov/",
    });
    expect(budget[1]?.["crawl_id"]).not.toBeNull();
    expect(w.runs()).toEqual([
      { status: "proposed", method: "round2", category: "budget_finance" },
    ]);
    // The pending guess is live: the category is no longer only rejected, and a rerun leaves it.
    expect(
      w.sqlite
        .prepare(
          `SELECT status FROM government_essentials WHERE government_id = '10' AND category = 'budget_finance'`,
        )
        .get(),
    ).toEqual({ status: "unresolved" });
    expect(await redetectRejected(w.db, w.bucket, { reason: "round2" })).toMatchObject({
      checked: 0,
      proposed: 0,
    });
  });

  it("replaces a BS&A pick an older detector made with the page the current one prefers", async () => {
    const w = await world();
    // Before 2026-11-26 the crawl's budget pick was the BS&A link, rejected as vendor_not_portal.
    w.sqlite
      .prepare(
        `DELETE FROM essential_locations WHERE government_id = '10' AND category = 'budget_finance'`,
      )
      .all();
    w.sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, vendor, method, score, verdict, found_at)
         VALUES ('10', 100, 'budget_finance', 'https://bsaonline.com/?uid=846', 'vendor',
                 'bsa_online', 'vendor_link', 0.9, 'rejected', '2026-10-15')`,
      )
      .all();
    expect(await redetectRejected(w.db, w.bucket, { reason: "bsa" })).toMatchObject({
      proposed: 1,
    });
    expect(
      w
        .locs()
        .filter((l) => l["category"] === "budget_finance")
        .map((l) => l["url"]),
    ).toEqual(["https://bsaonline.com/?uid=846", "https://twp.gov/finance/"]);
  });

  it("ends a category when the pages hold nothing else worth proposing, and remembers it", async () => {
    const w = await world();
    w.reject("meetings"); // the only meetings link; the PDF download is below the floor
    const first = await redetectRejected(w.db, w.bucket, { reason: "round2" });
    expect(first).toMatchObject({ checked: 1, proposed: 0, exhausted: 1 });
    expect(w.runs()).toEqual([{ status: "exhausted", method: "round2", category: "meetings" }]);
    const reads = w.gets();
    // Not read again under the same reason; a new reason (a detector change) reads it afresh.
    expect(await redetectRejected(w.db, w.bucket, { reason: "round2" })).toMatchObject({
      checked: 0,
    });
    expect(w.gets()).toBe(reads);
    expect(await redetectRejected(w.db, w.bucket, { reason: "round3" })).toMatchObject({
      checked: 1,
      exhausted: 1,
    });
  });

  it("reads a newer crawl after an exhausted pass, and keeps the crawl each hit came from", async () => {
    const w = await world();
    w.reject("meetings");
    expect(await redetectRejected(w.db, w.bucket, { reason: "r" })).toMatchObject({ exhausted: 1 });
    // The site is crawled again (same website); its new page links a meetings portal.
    const parsed = parseCrawlReports({
      via: "container",
      reports: [
        {
          government_id: "10",
          website_candidate_id: 100,
          site_access: "partial",
          crawled_at: "2026-11-20T06:00:00Z",
          pages: [
            {
              url: "https://twp.gov/government",
              final_url: "https://twp.gov/government",
              status: 200,
              body: '<a href="https://twp.gov/board-meetings">Board Meetings</a>',
            },
          ],
          sitemap_urls: null,
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.error);
    await recordCrawls(w.db, w.bucket, parsed.reports, "container");
    // The recrawl proposed it itself (pending): reject it, so redetect must look further.
    w.reject("meetings");
    w.reject("budget_finance");
    const out = await redetectRejected(w.db, w.bucket, { reason: "r" });
    // Meetings is read again (a newer crawl exists) and still holds nothing new; budget's next pick
    // (the treasurer) is on the first crawl's homepage: that crawl is recorded.
    expect(out).toMatchObject({ checked: 2, proposed: 1, exhausted: 1 });
    const crawls = w.sqlite
      .prepare(`SELECT id, crawled_at FROM essential_crawls ORDER BY crawled_at`)
      .all() as { id: number }[];
    const treasurer = w.locs().find((l) => l["url"] === "https://twp.gov/treasurer");
    expect(treasurer?.["crawl_id"]).toBe(crawls[0]?.id);
    expect(treasurer?.["found_on_url"]).toBe("https://twp.gov/");
  });

  it("stops after MAX_CRAWL_PROPOSALS crawl guesses for a category", async () => {
    const w = await world();
    const add = (url: string) =>
      w.sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, score, verdict, found_at)
           VALUES ('10', 100, 'budget_finance', ?, 'own_site', 'url_path', 0.55, 'rejected', '2026-10-16')`,
        )
        .all(url);
    w.reject("budget_finance");
    for (let i = 1; i < MAX_CRAWL_PROPOSALS; i++) add(`https://twp.gov/budget-${i}`);
    expect(await redetectRejected(w.db, w.bucket, { reason: "r" })).toMatchObject({ checked: 0 });
  });

  it("leaves a category with any live or confirmed location, or a website lane A changed", async () => {
    const w = await world();
    w.reject("budget_finance");
    // A research page pending for the same category: verify judges it first.
    w.sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, method, score, verdict, found_at)
         VALUES ('10', 100, 'budget_finance', 'https://twp.gov/budget', 'own_site', 'research', 0.9, 'pending', '2026-10-16')`,
      )
      .all();
    expect(await redetectRejected(w.db, w.bucket, { reason: "r" })).toMatchObject({ checked: 0 });
    w.sqlite.prepare(`DELETE FROM essential_locations WHERE method = 'research'`).all();
    w.sqlite
      .prepare(`UPDATE government_websites SET candidate_id = 110 WHERE government_id = '10'`)
      .all();
    expect(await redetectRejected(w.db, w.bucket, { reason: "r" })).toMatchObject({ checked: 0 });
  });

  it("records no_pages when the crawl's pages are not in R2", async () => {
    const w = await world();
    w.reject("budget_finance");
    w.objects.clear();
    expect(await redetectRejected(w.db, w.bucket, { reason: "r" })).toMatchObject({
      checked: 1,
      no_pages: 1,
      proposed: 0,
    });
    expect(w.runs()).toEqual([{ status: "no_pages", method: "r", category: "budget_finance" }]);
  });

  it("dry run returns the proposals and writes nothing", async () => {
    const w = await world();
    w.reject("budget_finance");
    const before = w.locs().length;
    const out = await redetectRejected(w.db, w.bucket, { reason: "r", dryRun: true });
    expect(out.proposals).toEqual([
      {
        government_id: "10",
        category: "budget_finance",
        url: "https://twp.gov/treasurer",
        method: "weak_label",
        score: expect.any(Number) as number,
        label: "Treasurer",
      },
    ]);
    expect(w.locs()).toHaveLength(before);
    expect(w.runs()).toEqual([]);
  });

  it("pages by government id", async () => {
    const w = await world();
    w.reject("budget_finance");
    w.sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, method, score, verdict, found_at)
         VALUES ('11', 110, 'permits_licensing', 'https://twp.gov/x', 'own_site', 'weak_label', 0.6, 'rejected', '2026-10-16')`,
      )
      .all();
    const first = await redetectRejected(w.db, w.bucket, { reason: "r", limit: 1 });
    expect(first.next).toBe("10");
    const second = await redetectRejected(w.db, w.bucket, {
      reason: "r",
      limit: 1,
      afterId: first.next ?? "",
    });
    // 11 has no crawl: nothing stored to read.
    expect(second).toMatchObject({ checked: 1, no_pages: 1, next: "11" });
    expect(
      await redetectRejected(w.db, w.bucket, { reason: "r", limit: 1, afterId: "11" }),
    ).toMatchObject({ checked: 0, next: null });
  });
});

describe("nextBestHit", () => {
  const hit = (url: string, score: number): FoundHit => ({
    category: "budget_finance",
    url,
    method: "weak_label",
    score,
    vendor: null,
    label: null,
    foundOn: "https://twp.gov/",
  });

  it("skips pages already proposed (same page across http/https, www and a trailing slash)", () => {
    const lists = [[hit("https://twp.gov/finance/", 0.6)], [hit("https://twp.gov/budget", 0.5)]];
    const proposed = new Set([samePageKey("http://www.twp.gov/finance")]);
    expect(nextBestHit(lists, "budget_finance", proposed)?.url).toBe("https://twp.gov/budget");
    expect(nextBestHit(lists, "budget_finance", new Set())?.url).toBe("https://twp.gov/finance/");
  });

  it("proposes nothing below MIN_REDETECT_SCORE or for another category", () => {
    expect(
      nextBestHit(
        [[hit("https://twp.gov/flyer.pdf", MIN_REDETECT_SCORE - 0.01)]],
        "budget_finance",
        new Set(),
      ),
    ).toBeNull();
    expect(nextBestHit([[hit("https://twp.gov/b", 0.9)]], "meetings", new Set())).toBeNull();
  });

  it("enumerates the statuses it logs", () => {
    expect(REDETECT_STATUSES).toEqual(["proposed", "exhausted", "no_pages"]);
  });
});
