import { describe, expect, it } from "vitest";
import {
  ESSENTIAL_STATUSES,
  STANDARD_CHECK_PUBLISHER as CRAWL_STANDARD_PUBLISHER,
  crawlScope,
  recordCrawls,
  refreshEssentials,
} from "../essentials-crawl.js";
import type { CrawledPage } from "../essentials-crawl.js";
import { CATEGORY_RULES, ESSENTIAL_CATEGORIES } from "../essentials-detect.js";
import { essentialsResearchQueue } from "../essentials-research.js";
import {
  ESSENTIALS_STANDARD_FLOW,
  MAX_STANDARD_REPORTS,
  MAX_STANDARD_PROPOSALS,
  MAX_STANDARD_TRIES,
  STANDARD_CHECK_PATHS,
  STANDARD_CHECK_PUBLISHER,
  STANDARD_CHECK_STATUSES,
  STANDARD_CHECK_VERSION,
  STANDARD_PATH_RESULTS,
  parseStandardChecks,
  recordStandardChecks,
  standardCheckComplete,
  standardCheckNote,
  standardCheckQueue,
  standardPathResult,
  standardPathUrls,
} from "../essentials-standard.js";
import type {
  StandardCategoryReport,
  StandardCheckInput,
  StandardSiteReport,
} from "../essentials-standard.js";
import { STATUS_CLASSES, essentialsStatus } from "../essentials-status.js";
import type { VendorCategory } from "../vendors.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

type Sqlite = Awaited<ReturnType<typeof migratedD1>>["sqlite"];

function mockBucket() {
  const puts: string[] = [];
  const bucket = {
    put: (key: string) => {
      puts.push(key);
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

// Union's homepage links meetings (AgendaCenter) and code (Municode): an ok crawl proposes those
// two and records crawl absences (none_found) for the other five categories.
const HOME = `
  <a href="/AgendaCenter">Agendas &amp; Minutes</a>
  <a href="https://library.municode.com/oh/union">Code of Ordinances</a>`;

async function seeded() {
  const { db, sqlite } = await migratedD1();
  seedGovernments(sqlite, [
    { id: "1", name: "Union Township", status: "found", population: 5000 },
    { id: "2", name: "Sharon Township", status: "found", population: 700 },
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
  site("1", 11, "https://www.union.gov/");
  site("2", 22, "https://sharon.org/");
  const { bucket } = mockBucket();
  for (const [gid, cid, home] of [
    ["1", 11, "https://www.union.gov/"],
    ["2", 22, "https://sharon.org/"],
  ] as const)
    await recordCrawls(
      db,
      bucket,
      [
        {
          governmentId: gid,
          candidateId: cid,
          siteAccess: "ok",
          crawledAt: "2026-11-01T00:00:00Z",
          pages: [{ url: home, finalUrl: home, status: 200, body: HOME.replace(/union/g, gid) }],
          sitemapUrls: null,
        },
      ],
      "test",
    );
  return { db, sqlite };
}

const statusOf = (sqlite: Sqlite, gid: string, category: string) =>
  sqlite
    .prepare(`SELECT status FROM government_essentials WHERE government_id = ? AND category = ?`)
    .get(gid, category)?.["status"];

/** A complete check of `category` on union.gov that found nothing. */
function notFound(
  category: VendorCategory,
  host = "https://www.union.gov",
): StandardCategoryReport {
  return {
    category,
    find: null,
    steps: {
      vendor_links: { status: "ran", links: 12 },
      sitemap: { status: "none", files: 0, urls: 0 },
      common_paths: {
        status: "ran",
        paths: STANDARD_CHECK_PATHS[category].map((p) => ({
          url: `${host}/${p}`,
          http: 404,
          result: "no_page" as const,
        })),
      },
    },
  };
}

function report(over: Partial<StandardSiteReport> = {}): StandardSiteReport {
  return {
    governmentId: "1",
    candidateId: 11,
    checkedAt: "2026-12-09T12:00:00.000Z",
    outcome: "checked",
    categories: [notFound("budget_finance")],
    ...over,
  };
}

const input = (reports: StandardSiteReport[]): StandardCheckInput => ({
  version: STANDARD_CHECK_VERSION,
  via: "container",
  reports,
});

const record = (db: D1Database, reports: StandardSiteReport[]) => {
  const i = input(reports);
  return recordStandardChecks(db, mockBucket().bucket, i, JSON.stringify(i));
};

const page = (url: string, body: string, status = 200, finalUrl = url): CrawledPage => ({
  url,
  finalUrl,
  status,
  body,
});

describe("vocabulary (completeness)", () => {
  it("government_essentials can say not_found, and the scoreboard has a class for it", () => {
    expect(ESSENTIAL_STATUSES).toContain("not_found");
    expect(STATUS_CLASSES).toContain("not_found");
    // One constant, shared by the derivation and the check.
    expect(STANDARD_CHECK_PUBLISHER).toBe(CRAWL_STANDARD_PUBLISHER);
  });

  it("every category has fixed paths, none repeated, each a plain path segment", () => {
    expect(Object.keys(STANDARD_CHECK_PATHS).sort()).toEqual([...ESSENTIAL_CATEGORIES].sort());
    const all = Object.values(STANDARD_CHECK_PATHS).flat();
    expect(new Set(all).size).toBe(all.length);
    for (const p of all) expect(p).toMatch(/^[a-z][a-z-]*$/);
    // The brief's list is in it.
    for (const p of [
      "agendas",
      "minutes",
      "meetings",
      "budget",
      "finance",
      "code",
      "ordinances",
      "elections",
      "permits",
      "records",
      "foia",
      "notices",
    ])
      expect(all).toContain(p);
  });

  it("every flow status the recorder writes is in STANDARD_CHECK_STATUSES, and each is reachable", async () => {
    const { db, sqlite } = await seeded();
    const seen = new Set<string>();
    const add = (counts: Record<string, number>) => {
      for (const [k, v] of Object.entries(counts)) if (v > 0) seen.add(k);
    };
    const find: StandardCategoryReport = {
      ...notFound("permits_licensing"),
      find: {
        url: "https://www.union.gov/permits",
        method: "url_path",
        score: 0.55,
        vendor: null,
        label: "Permits",
        foundOn: "https://www.union.gov/permits",
        step: "common_paths",
      },
    };
    const incomplete: StandardCategoryReport = {
      ...notFound("elections"),
      steps: {
        ...notFound("elections").steps,
        common_paths: {
          status: "ran",
          paths: [{ url: "https://www.union.gov/elections", http: null, result: "no_answer" }],
        },
      },
    };
    const walled: StandardCategoryReport = {
      ...notFound("public_records"),
      steps: {
        ...notFound("public_records").steps,
        sitemap: { status: "wall", files: 0, urls: 0 },
      },
    };
    add(
      (
        await record(db, [
          report({
            categories: [
              notFound("budget_finance"),
              find,
              incomplete,
              walled,
              notFound("meetings"),
            ],
          }),
          report({ governmentId: "2", candidateId: 99 }),
          report({ governmentId: "9" }),
        ])
      ).counts,
    );
    add((await record(db, [report({ checkedAt: "2026-12-09T13:00:00.000Z" })])).counts);
    // Settled since the queue was read: a confirmed page for notices.
    sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, method, verdict, found_at)
         VALUES ('1', 11, 'notices_news', 'https://www.union.gov/news', 'own_site', 'url_path',
           'confirmed', '2026-11-02')`,
      )
      .all();
    await refreshEssentials(db, "1", 11, "2026-11-02T00:00:00Z");
    add(
      (
        await record(db, [
          report({ categories: [notFound("notices_news")], checkedAt: "2026-12-09T14:00:00Z" }),
        ])
      ).counts,
    );
    for (const outcome of [
      "blocked_robots",
      "unreachable",
      "page_scope",
      "landed_off_host",
    ] as const)
      add(
        (
          await record(db, [
            report({
              governmentId: "2",
              candidateId: 22,
              outcome,
              checkedAt: `2026-12-0${outcome.length % 9}T00:00:00Z`,
            }),
          ])
        ).counts,
      );
    const runs = sqlite
      .prepare(`SELECT DISTINCT status FROM flow_runs WHERE flow = ?`)
      .all(ESSENTIALS_STANDARD_FLOW)
      .map((r) => r["status"] as string);
    for (const s of runs) expect(STANDARD_CHECK_STATUSES).toContain(s);
    // Every status is exercised here.
    for (const s of STANDARD_CHECK_STATUSES) expect(seen).toContain(s);
  });

  it("refreshEssentials emits only ESSENTIAL_STATUSES", async () => {
    const { db, sqlite } = await seeded();
    await record(db, [report()]);
    const statuses = sqlite
      .prepare(`SELECT DISTINCT status FROM government_essentials`)
      .all()
      .map((r) => r["status"] as string);
    expect(statuses).toContain("not_found");
    for (const s of statuses) expect(ESSENTIAL_STATUSES).toContain(s);
  });
});

describe("standardPathUrls", () => {
  it("names the fixed paths on the landed host, under the website's prefix", () => {
    expect(
      standardPathUrls("https://union.gov/", "https://www.union.gov/home", "meetings"),
    ).toEqual([
      "https://www.union.gov/agendas",
      "https://www.union.gov/minutes",
      "https://www.union.gov/meetings",
    ]);
    expect(
      standardPathUrls(
        "https://in.gov/counties/shelby/",
        "https://in.gov/counties/shelby/",
        "elections",
      ),
    ).toEqual(["https://in.gov/counties/shelby/elections"]);
  });

  it("names nothing when the homepage lands on another (non-vendor) host: the script reports landed_off_host", () => {
    expect(standardPathUrls("http://cityx.gov/", "https://www.cityx.org/", "meetings")).toEqual([]);
  });

  it("names nothing for a page on another government's site", () => {
    const url = "https://normanmn.gov/residents/cities/borup.php";
    expect(crawlScope(url)?.kind).toBe("page");
    expect(standardPathUrls(url, url, "budget_finance")).toEqual([]);
  });
});

describe("standardPathResult", () => {
  const scope = { kind: "site" as const, host: "union.gov", prefix: "/" };
  const home = page("https://union.gov/", "<title>Union Township</title><p>Welcome to Union</p>");

  it("a real page naming the category is the find", () => {
    const r = standardPathResult(
      "budget_finance",
      scope,
      home,
      page(
        "https://union.gov/budget",
        "<title>Budget | Union</title><h1>Budget</h1><p>2026 adopted budget</p>",
      ),
    );
    expect(r.result).toBe("page");
    expect(r.find).toMatchObject({
      url: "https://union.gov/budget",
      method: "url_path",
      step: "common_paths",
    });
  });

  it("a page whose title names the category counts even when the path does not (/code)", () => {
    expect(CATEGORY_RULES.ordinances_code.path.test("/code")).toBe(false);
    const r = standardPathResult(
      "ordinances_code",
      scope,
      home,
      page(
        "https://union.gov/code",
        "<title>Code of Ordinances</title><p>Chapter 1 general provisions</p>",
      ),
    );
    expect(r.result).toBe("page");
  });

  it("judges the non-finds", () => {
    const judge = (p: CrawledPage | null, c: VendorCategory = "budget_finance") =>
      standardPathResult(c, scope, home, p).result;
    expect(judge(null)).toBe("no_answer");
    expect(judge(page("https://union.gov/budget", "Not Found", 404))).toBe("no_page");
    expect(judge(page("https://union.gov/budget", home.body, 200, "https://union.gov/"))).toBe(
      "echo",
    );
    expect(
      judge(
        page(
          "https://union.gov/budget",
          "<title>x</title><p>budget</p>",
          200,
          "https://other.gov/budget",
        ),
      ),
    ).toBe("off_site");
    expect(judge(page("https://union.gov/budget", "<title>Budget</title>"))).toBe("empty");
    expect(
      judge(
        page("https://union.gov/code", "<title>Code Enforcement</title><p>report a violation</p>"),
        "ordinances_code",
      ),
    ).toBe("not_category");
    expect(
      judge(
        page(
          "https://union.gov/budget",
          "<title>Sign in</title><p>x</p>",
          200,
          "https://union.gov/login?token=abc",
        ),
      ),
    ).toBe("refused");
  });

  it("every result it can give is in STANDARD_PATH_RESULTS", () => {
    for (const r of [
      "page",
      "no_page",
      "echo",
      "off_site",
      "empty",
      "not_category",
      "refused",
      "no_answer",
    ])
      expect(STANDARD_PATH_RESULTS).toContain(r);
  });
});

describe("standardCheckComplete", () => {
  const web = "https://www.union.gov/";
  it("a check that asked every fixed path and got answers is complete", () => {
    expect(standardCheckComplete(notFound("meetings"), web, web)).toBe(true);
    // The same paths asked on the http landing still count.
    expect(standardCheckComplete(notFound("meetings", "http://union.gov"), web, web)).toBe(true);
  });

  it("a missing, extra or unanswered path, or an unanswered sitemap, is incomplete", () => {
    const c = notFound("meetings");
    const paths = c.steps.common_paths.paths;
    const withPaths = (p: typeof paths): StandardCategoryReport => ({
      ...c,
      steps: { ...c.steps, common_paths: { status: "ran", paths: p } },
    });
    expect(standardCheckComplete(withPaths(paths.slice(1)), web, web)).toBe(false);
    expect(
      standardCheckComplete(
        withPaths([
          ...paths.slice(1),
          { url: "https://www.union.gov/calendar", http: 404, result: "no_page" },
        ]),
        web,
        web,
      ),
    ).toBe(false);
    expect(
      standardCheckComplete(
        withPaths([{ ...paths[0]!, result: "no_answer", http: null }, ...paths.slice(1)]),
        web,
        web,
      ),
    ).toBe(false);
    expect(
      standardCheckComplete(
        { ...c, steps: { ...c.steps, sitemap: { status: "no_answer", files: 0, urls: 0 } } },
        web,
        web,
      ),
    ).toBe(false);
    expect(
      standardCheckComplete(
        { ...c, steps: { ...c.steps, common_paths: { status: "skipped", paths: [] } } },
        web,
        web,
      ),
    ).toBe(false);
  });

  it("the absence note carries the version, the date and every step", () => {
    const note = standardCheckNote(notFound("meetings"), "2026-12-09T12:00:00Z");
    expect(note).toContain(STANDARD_CHECK_VERSION);
    expect(note).toContain("2026-12-09");
    expect(note).toContain("sitemap: none");
    expect(note).toContain("/agendas 404");
    expect(note.length).toBeLessThanOrEqual(500);
  });
});

describe("parseStandardChecks", () => {
  const body = {
    version: STANDARD_CHECK_VERSION,
    via: "container",
    reports: [
      {
        government_id: "1",
        website_candidate_id: 11,
        checked_at: "2026-12-09T12:00:00Z",
        outcome: "checked",
        categories: [
          {
            category: "budget_finance",
            find: null,
            steps: {
              vendor_links: { status: "ran", links: 3 },
              sitemap: { status: "none", files: 0, urls: 0 },
              common_paths: {
                status: "ran",
                paths: [{ url: "https://union.gov/budget", http: 404, result: "no_page" }],
              },
            },
          },
        ],
      },
    ],
  };

  it("reads a valid body", () => {
    const r = parseStandardChecks(body);
    expect(r.ok).toBe(true);
    if (r.ok)
      expect(r.value.reports[0]!.categories[0]!.steps.common_paths.paths[0]!.http).toBe(404);
  });

  it("refuses another version, too many reports, an unknown category and a refused address", () => {
    expect(parseStandardChecks({ ...body, version: "standard-v0" }).ok).toBe(false);
    expect(
      parseStandardChecks({
        ...body,
        reports: Array(MAX_STANDARD_REPORTS + 1).fill(body.reports[0]),
      }).ok,
    ).toBe(false);
    const cat = body.reports[0]!.categories[0]!;
    const withCat = (c: unknown) => ({
      ...body,
      reports: [{ ...body.reports[0], categories: [c] }],
    });
    expect(parseStandardChecks(withCat({ ...cat, category: "parks" })).ok).toBe(false);
    expect(
      parseStandardChecks(
        withCat({
          ...cat,
          steps: {
            ...cat.steps,
            common_paths: {
              status: "ran",
              paths: [
                { url: "https://union.gov/records?token=abc123", http: 200, result: "refused" },
              ],
            },
          },
        }),
      ).ok,
    ).toBe(false);
    expect(parseStandardChecks(withCat(cat)).ok).toBe(true);
    expect(
      parseStandardChecks(
        withCat({ ...cat, find: { url: "https://union.gov/b", method: "guess", step: "sitemap" } }),
      ).ok,
    ).toBe(false);
  });

  it("refuses one government twice in a file (one site fetched twice)", () => {
    const r = parseStandardChecks({ ...body, reports: [body.reports[0], body.reports[0]] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/repeated/);
  });

  it("a site the check could not read needs only the category names", () => {
    const r = parseStandardChecks({
      ...body,
      reports: [
        { ...body.reports[0], outcome: "unreachable", categories: [{ category: "elections" }] },
      ],
    });
    expect(r.ok).toBe(true);
  });
});

describe("standardCheckQueue and recordStandardChecks", () => {
  it("queues the none_found pairs, not the live ones, by government id after the cursor", async () => {
    const { db } = await seeded();
    const q = await standardCheckQueue(db, {});
    expect(q.map((g) => g.id)).toEqual(["1", "2"]);
    expect(q[0]!.categories.sort()).toEqual(
      ["budget_finance", "elections", "notices_news", "permits_licensing", "public_records"].sort(),
    );
    expect(q[0]!.page_scope).toBe(false);
    expect((await standardCheckQueue(db, { after: "1" })).map((g) => g.id)).toEqual(["2"]);
    expect(await standardCheckQueue(db, { state: "TX" })).toEqual([]);
  });

  it("a complete check with no find records a dated absence and makes the pair not_found", async () => {
    const { db, sqlite } = await seeded();
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
    const res = await record(db, [report()]);
    expect(res.counts.not_found).toBe(1);
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("not_found");
    const abs = sqlite
      .prepare(
        `SELECT note, source_ref FROM essential_absences WHERE publisher = ? AND government_id = '1'`,
      )
      .get(STANDARD_CHECK_PUBLISHER);
    expect(abs?.["note"]).toContain("/budget 404");
    expect(abs?.["source_ref"]).toBe(`${STANDARD_CHECK_PUBLISHER}:snapshot:${res.snapshotId}`);
    const snap = sqlite
      .prepare(`SELECT source, r2_key FROM source_snapshots WHERE id = ?`)
      .get(res.snapshotId);
    expect(snap?.["source"]).toBe("essentials_standard_check");
    // It leaves the queue, and research may still settle it.
    const q = await standardCheckQueue(db, {});
    expect(q[0]!.categories).not.toContain("budget_finance");
    const rq = await essentialsResearchQueue(db, {});
    expect(rq.find((g) => g.id === "1")?.categories).toContain("budget_finance");
    // The scoreboard counts it as its own class.
    const st = await essentialsStatus(db);
    expect(st.cells.some((c) => c.category === "budget_finance" && c.cls === "not_found")).toBe(
      true,
    );
  });

  it("the same file twice writes nothing new; a second check of the pair is a duplicate", async () => {
    const { db, sqlite } = await seeded();
    const i = input([report()]);
    const raw = JSON.stringify(i);
    const first = await recordStandardChecks(db, mockBucket().bucket, i, raw);
    const again = await recordStandardChecks(db, mockBucket().bucket, i, raw);
    expect(again.duplicate).toBe(true);
    expect(again.snapshotId).toBe(first.snapshotId);
    const later = await record(db, [report({ checkedAt: "2026-12-10T00:00:00Z" })]);
    expect(later.counts.duplicate).toBe(1);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM essential_absences WHERE publisher = ?`)
        .get(STANDARD_CHECK_PUBLISHER)?.["n"],
    ).toBe(1);
  });

  it("a find is a pending location; rejected, the pair reopens and the next check goes past it", async () => {
    const { db, sqlite } = await seeded();
    const res = await record(db, [
      report({
        categories: [
          {
            ...notFound("budget_finance"),
            find: {
              url: "https://www.union.gov/budget",
              method: "url_path",
              score: 0.55,
              vendor: null,
              label: "Budget",
              foundOn: "https://www.union.gov/budget",
              step: "common_paths",
            },
          },
        ],
      }),
    ]);
    expect(res.counts.proposed).toBe(1);
    const loc = sqlite
      .prepare(`SELECT id, verdict, source_ref, host_kind FROM essential_locations WHERE url = ?`)
      .get("https://www.union.gov/budget");
    expect(loc).toMatchObject({ verdict: "pending", host_kind: "own_site" });
    expect(String(loc?.["source_ref"])).toMatch(/^standard_check:snapshot:\d+$/);
    // Pending: the crawl's absence still speaks, and the pair is out of the queue (live).
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
    expect((await standardCheckQueue(db, {}))[0]!.categories).not.toContain("budget_finance");
    // Rejected: no check ran in full, so the pair is open again, with the find listed.
    sqlite
      .prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE id = ?`)
      .all(loc?.["id"]);
    await refreshEssentials(db, "1", 11, "2026-12-10T00:00:00Z");
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
    const again = (await standardCheckQueue(db, {}))[0]!;
    expect(again.categories).toContain("budget_finance");
    expect(again.rejected).toContainEqual({
      category: "budget_finance",
      url: "https://www.union.gov/budget",
    });
    // The next check passes over it (rejected_before) and finds nothing else: not_found.
    const c = notFound("budget_finance");
    c.steps.common_paths.paths[0] = {
      url: "https://www.union.gov/budget",
      http: 200,
      result: "rejected_before",
    };
    expect(
      (await record(db, [report({ categories: [c], checkedAt: "2026-12-11T00:00:00Z" })])).counts
        .not_found,
    ).toBe(1);
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("not_found");
    expect((await standardCheckQueue(db, {}))[0]!.categories).not.toContain("budget_finance");
    // Confirmed instead, it is found.
    sqlite
      .prepare(`UPDATE essential_locations SET verdict = 'confirmed' WHERE id = ?`)
      .all(loc?.["id"]);
    await refreshEssentials(db, "1", 11, "2026-12-12T00:00:00Z");
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("found");
  });

  it("a vendor-link find that is rejected never makes not_found: the later steps still run", async () => {
    const { db, sqlite } = await seeded();
    const vendorFind: StandardCategoryReport = {
      category: "public_records",
      find: {
        url: "https://union.nextrequest.com/",
        method: "vendor_link",
        score: 0.9,
        vendor: "NextRequest",
        label: "Records requests",
        foundOn: "https://www.union.gov/",
        step: "vendor_links",
      },
      steps: {
        vendor_links: { status: "ran", links: 12 },
        sitemap: { status: "skipped", files: 0, urls: 0 },
        common_paths: { status: "skipped", paths: [] },
      },
    };
    await record(db, [report({ categories: [vendorFind] })]);
    sqlite
      .prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE url = ?`)
      .all("https://union.nextrequest.com/");
    await refreshEssentials(db, "1", 11, "2026-12-10T00:00:00Z");
    // Sitemap and paths were never asked: the pair is open, never not_found.
    expect(statusOf(sqlite, "1", "public_records")).toBe("none_found");
    expect((await standardCheckQueue(db, {}))[0]!.categories).toContain("public_records");
  });

  it("a find of a URL already judged for the pair records nothing and is asked again", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url, host_kind,
           method, verdict, found_at)
         VALUES ('1', 11, 'elections', 'https://www.union.gov/elections', 'own_site', 'url_path', 'rejected', '2026-11-02')`,
      )
      .all();
    expect((await standardCheckQueue(db, {}))[0]!.rejected).toEqual([
      { category: "elections", url: "https://www.union.gov/elections" },
    ]);
    const res = await record(db, [
      report({
        categories: [
          {
            ...notFound("elections"),
            find: {
              url: "https://www.union.gov/elections",
              method: "url_path",
              score: 0.55,
              vendor: null,
              label: null,
              foundOn: "https://www.union.gov/elections",
              step: "common_paths",
            },
          },
        ],
      }),
    ]);
    expect(res.counts.incomplete).toBe(1);
    expect(statusOf(sqlite, "1", "elections")).toBe("none_found");
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM essential_absences WHERE publisher = ?`)
        .get(STANDARD_CHECK_PUBLISHER)?.["n"],
    ).toBe(0);
  });

  it("a pair proposes at most MAX_STANDARD_PROPOSALS finds, then is left alone (never not_found)", async () => {
    const { db, sqlite } = await seeded();
    for (let i = 0; i < MAX_STANDARD_PROPOSALS; i++) {
      expect((await standardCheckQueue(db, {}))[0]!.categories).toContain("budget_finance");
      const url = `https://www.union.gov/meetings/${2020 + i}`;
      await record(db, [
        report({
          checkedAt: `2026-12-0${i + 1}T00:00:00Z`,
          categories: [
            {
              ...notFound("budget_finance"),
              find: {
                url,
                method: "sitemap_path",
                score: 0.46,
                vendor: null,
                label: null,
                foundOn: "sitemap",
                step: "sitemap",
              },
            },
          ],
        }),
      ]);
      sqlite.prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE url = ?`).all(url);
      await refreshEssentials(db, "1", 11, `2026-12-0${i + 1}T01:00:00Z`);
    }
    expect((await standardCheckQueue(db, {}))[0]!.categories).not.toContain("budget_finance");
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
  });

  it("a homepage that lands on another host is a try, not the end of the pair", async () => {
    const { db } = await seeded();
    for (let i = 0; i < MAX_STANDARD_TRIES; i++) {
      expect((await standardCheckQueue(db, {})).map((g) => g.id)).toContain("2");
      await record(db, [
        report({
          governmentId: "2",
          candidateId: 22,
          outcome: "landed_off_host",
          checkedAt: `2026-12-0${i + 1}T00:00:00Z`,
          categories: [notFound("elections", "https://sharon.org")],
        }),
      ]);
    }
    expect(
      (await standardCheckQueue(db, {})).find((g) => g.id === "2")?.categories ?? [],
    ).not.toContain("elections");
  });

  it("a request that fails part-way writes nothing; the same file again records it once", async () => {
    const { db, sqlite } = await seeded();
    // D1 runs a batch as one transaction: a failed batch leaves nothing behind.
    let fail = true;
    const flaky = {
      prepare: (sql: string) => db.prepare(sql),
      batch: (list: D1PreparedStatement[]) => {
        if (fail && list.length > 5) {
          fail = false;
          return Promise.reject(new Error("D1 timeout"));
        }
        return db.batch(list);
      },
    } as unknown as D1Database;
    const i = input([
      report({ categories: [notFound("budget_finance"), notFound("elections")] }),
      report({
        governmentId: "2",
        candidateId: 22,
        categories: [notFound("elections", "https://sharon.org")],
      }),
    ]);
    const raw = JSON.stringify(i);
    await expect(recordStandardChecks(flaky, mockBucket().bucket, i, raw)).rejects.toThrow();
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM flow_runs WHERE flow = ?`)
        .get(ESSENTIALS_STANDARD_FLOW)?.["n"],
    ).toBe(0);
    const res = await recordStandardChecks(flaky, mockBucket().bucket, i, raw);
    expect(res.duplicate).toBe(false);
    expect(res.counts.not_found).toBe(3);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM flow_runs WHERE flow = ?`)
        .get(ESSENTIALS_STANDARD_FLOW)?.["n"],
    ).toBe(3);
    expect((await recordStandardChecks(flaky, mockBucket().bucket, i, raw)).duplicate).toBe(true);
    expect(statusOf(sqlite, "2", "elections")).toBe("not_found");
  });

  it("an incomplete check records nothing and is tried again, up to MAX_STANDARD_TRIES", async () => {
    const { db, sqlite } = await seeded();
    const incomplete = {
      ...notFound("notices_news"),
      steps: {
        ...notFound("notices_news").steps,
        sitemap: { status: "no_answer" as const, files: 0, urls: 0 },
      },
    };
    for (let i = 0; i < MAX_STANDARD_TRIES; i++) {
      expect((await standardCheckQueue(db, {}))[0]!.categories).toContain("notices_news");
      const r = await record(db, [
        report({ categories: [incomplete], checkedAt: `2026-12-0${i + 1}T00:00:00Z` }),
      ]);
      expect(r.counts.incomplete).toBe(1);
    }
    expect(statusOf(sqlite, "1", "notices_news")).toBe("none_found");
    expect((await standardCheckQueue(db, {}))[0]!.categories).not.toContain("notices_news");
  });

  it("a wall or a page scope takes the site out of the queue; a stale website is not recorded", async () => {
    const { db, sqlite } = await seeded();
    const blocked = await record(db, [
      report({
        governmentId: "2",
        candidateId: 22,
        outcome: "blocked_waf",
        categories: [{ ...notFound("elections") }],
      }),
    ]);
    expect(blocked.counts.blocked_waf).toBe(1);
    // A wall is the site's answer: none of its pairs is asked again (never worked around).
    expect((await standardCheckQueue(db, {})).map((g) => g.id)).toEqual(["1"]);
    const scoped = await record(db, [
      report({ outcome: "page_scope", categories: [notFound("elections")] }),
    ]);
    expect(scoped.counts.page_scope).toBe(1);
    expect(await standardCheckQueue(db, {})).toEqual([]);
    const stale = await record(db, [
      report({ candidateId: 12, checkedAt: "2026-12-11T00:00:00Z" }),
    ]);
    expect(stale.counts.stale).toBe(1);
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
  });

  it("a site wall during the check stops the pair as blocked, never as not_found", async () => {
    const { db, sqlite } = await seeded();
    const c = notFound("permits_licensing");
    const r = await record(db, [
      report({
        categories: [
          {
            ...c,
            steps: {
              ...c.steps,
              common_paths: {
                status: "ran",
                paths: [{ url: "https://www.union.gov/permits", http: 403, result: "wall" }],
              },
            },
          },
        ],
      }),
    ]);
    expect(r.counts.blocked_waf).toBe(1);
    expect(statusOf(sqlite, "1", "permits_licensing")).toBe("none_found");
  });
});
