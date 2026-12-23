import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  SITE_FOOTER_HTML,
  SITE_HEADER_HTML,
  TOPICS,
  buildTopicsFile,
  publishedTopics,
  screenTitle,
  topicCsvColumns,
  type TopicData,
  type TopicRow,
  type TopicsFile,
} from "@gap-map/core";
import worker, { type Env } from "../index.js";
import { renderFindingsPage } from "../findings-page.js";
import {
  PAGE_SIZE,
  TOPICS_FILE,
  addTopicsToSitemap,
  renderTopicsIndex,
  serveTopics,
} from "../topics-page.js";

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = join(here, "../..");
const research = join(here, "../../../../../../docs/research");

const SHA = "a".repeat(64);
const one = (i: number, o: Partial<TopicRow> = {}): TopicRow => ({
  id: `st-${String(i).padStart(4, "0")}`,
  state: i % 2 ? "OH" : "TX",
  gov_id: String(1000 + (i % 7)),
  government: `City of Example ${i % 7}`,
  date: "2026-05-01",
  body: "City Council",
  facets: ["alpr", "contract_new"],
  outcome: "passed",
  amount: "$1,200",
  quote: `Purchase number ${i} of license plate readers`,
  url: `https://example.legistar.com/item/${i}`,
  ...o,
});
const topic = (id: string, rows: TopicRow[], o: Partial<TopicData["check"]> = {}): TopicData => ({
  id,
  data_sha256: SHA,
  check: {
    data_sha256: SHA,
    read_at: "2026-06-01",
    checked_at: "2026-06-02",
    seed: 7,
    n: 100,
    right: 97,
    method: "Seeded sample <read> against the official record.",
    ...o,
  },
  rows,
});
const many = Array.from({ length: PAGE_SIZE * 2 + 3 }, (_, i) => one(i + 1));
const file = (...topics: TopicData[]): TopicsFile => ({ name_screen: "x", topics });
const FILE = file(topic("surveillance_tech", many));
const PATH = "/topics/police-surveillance-technology";
const serve = (path: string, f: TopicsFile = FILE, method = "GET") => {
  const url = new URL(`https://site.test${path}`);
  return serveTopics(new Request(url, { method }), url, f);
};
const html = async (path: string, f: TopicsFile = FILE) => await serve(path, f)!.text();
const items = (h: string) => h.match(/class="rpt titem"/g)?.length ?? 0;

describe("the committed data file", () => {
  it("is what topic-pages.mjs writes from docs/research now", async () => {
    // Stale? Run: pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/topic-pages.mjs
    const { file: fresh } = await buildTopicsFile((folder, name) => {
      const p = join(research, folder, name);
      return existsSync(p) ? readFileSync(p, "utf8") : null;
    });
    expect(TOPICS_FILE).toEqual(fresh);
  });

  it("holds no topic that fails the gate, and no text the name screen or the contact rules flag", () => {
    expect(publishedTopics(TOPICS_FILE)).toHaveLength(TOPICS_FILE.topics.length);
    for (const t of TOPICS_FILE.topics)
      for (const r of t.rows)
        for (const s of [r.quote, r.body, r.amount]) {
          if (s === null) continue;
          expect(screenTitle(s).flagged, `${r.id} name`).toBe(false);
          expect(/\S@\S/.test(s), `${r.id} email`).toBe(false);
        }
  });
});

describe("an unpublished topic", () => {
  const failing = file(
    topic("surveillance_tech", many, { right: 80 }),
    topic("datacenter", many, { data_sha256: "b".repeat(64) }),
  );

  it("has no page, download or index, for every topic in the registry", () => {
    for (const f of [file(), failing])
      for (const p of [
        "/topics",
        "/topics/",
        ...TOPICS.flatMap((t) => [
          `/topics/${t.slug}`,
          `/topics/${t.slug}/`,
          `/topics/${t.slug}.csv`,
        ]),
      ])
        expect(serve(p, f), p).toBeNull();
  });

  it("is not in the index, the sitemap or the findings page beside one that passed", async () => {
    const mixed = file(FILE.topics[0]!, topic("datacenter", many, { n: 10, right: 10 }));
    const published = publishedTopics(mixed);
    for (const h of [
      await html("/topics", mixed),
      addTopicsToSitemap("<urlset></urlset>", published),
      renderFindingsPage(undefined, published),
    ]) {
      expect(h).toContain(PATH);
      expect(h).not.toContain("/topics/data-centers");
    }
    expect(serve("/topics/data-centers", mixed)).toBeNull();
    expect(serve("/topics/data-centers.csv", mixed)).toBeNull();
  });

  it("answers with the site's 404 page through the worker", async () => {
    const assets = vi.fn((_: Request) =>
      Promise.resolve(new Response("not found", { status: 404 })),
    );
    const e = { ASSETS: { fetch: assets }, API_SVC: {}, EXPORTS: {} } as unknown as Env;
    const live = new Set(publishedTopics(TOPICS_FILE).map((p) => p.topic.slug));
    const dead = TOPICS.filter((t) => !live.has(t.slug)).map((t) => `/topics/${t.slug}`);
    for (const p of [...dead, ...dead.map((d) => `${d}.csv`), "/topics/nope", "/topics/a/b"])
      expect((await worker.fetch(new Request(`https://site.test${p}`), e)).status, p).toBe(404);
  });

  it("leaves /findings and the sitemap as they were when nothing is published", () => {
    expect(renderFindingsPage(undefined, [])).not.toContain("/topics");
    expect(addTopicsToSitemap("<urlset></urlset>", [])).toBe("<urlset></urlset>");
  });

  it("wakes the worker for every path the gate covers", () => {
    const toml = readFileSync(join(siteDir, "wrangler.toml"), "utf8");
    const list = /run_worker_first = (\[[^\]]*\])/.exec(toml)?.[1] ?? "[]";
    expect(JSON.parse(list)).toEqual(
      expect.arrayContaining(["/topics", "/topics/*", "/sitemap.xml"]),
    );
    expect(existsSync(join(siteDir, "public/topics"))).toBe(false);
  });
});

describe("a topic page", () => {
  it("shows the numbers, dates, coverage, accuracy, download, citation and report link", async () => {
    const res = serve(PATH)!;
    expect(res.headers.get("content-type")).toContain("text/html");
    const h = await res.text();
    const t = TOPICS.find((x) => x.id === "surveillance_tech")!;
    expect(h).toContain(SITE_HEADER_HTML);
    expect(h).toContain(SITE_FOOTER_HTML);
    expect(h).toContain(`<p>${t.summary}</p>`);
    expect(h).toContain(`<b>${many.length}</b><span>items found in the meetings we read</span>`);
    expect(h).toContain("As of Jun 1, 2026.");
    for (const s of [t.lean, t.looked, ...t.notLooked, ...t.caveats])
      expect(h).toContain(s.replace(/'/g, "&#39;"));
    expect(h).toContain("97 of 100 items we checked by hand");
    expect(h).toContain("91.5% to 99.0%");
    expect(h).toContain("Seeded sample &lt;read&gt; against");
    expect(h).toContain(`href="${PATH}.csv"`);
    expect(h).toContain("data as of Jun 1, 2026, https://opendataworks.org" + PATH);
    expect(h).toMatch(/<a href="\/contact" data-report-url="[^"]+">Report a problem<\/a>/);
  });

  it("gives each item its quote, official record, directory page and own address", async () => {
    const h = await html(`${PATH}?id=st-0003`);
    expect(items(h)).toBe(1);
    expect(h).toContain("<blockquote>Purchase number 3 of license plate readers</blockquote>");
    expect(h).toContain('href="https://example.legistar.com/item/3"');
    expect(h).toContain('href="/g/1003"');
    expect(h).toContain(`href="${PATH}?id=st-0003"`);
    expect(h).toContain("Recorded outcome: passed");
    expect(h).toContain(`data-report-url="https://opendataworks.org${PATH}?id=st-0003"`);
  });

  it("filters and pages in the address, keeping the filter", async () => {
    const all = await html(PATH);
    expect(items(all)).toBe(PAGE_SIZE);
    expect(all).toContain("Page 1 of 3");
    expect(items(await html(`${PATH}?page=3`))).toBe(3);
    // Out of range or nonsense goes to a real page.
    expect(await html(`${PATH}?page=99`)).toContain("Page 3 of 3");
    for (const p of ["0", "-1", "x", "1.5", ""])
      expect(await html(`${PATH}?page=${p}`), p).toContain("Page 1 of 3");
    const oh = await html(`${PATH}?state=OH`);
    expect(oh).toContain(`${PATH}?state=OH&amp;page=2#items`);
    expect(oh).toContain(`href="${PATH}.csv?state=OH"`);
    expect(oh).toMatch(/<option value="OH" selected>/);
    const none = await html(`${PATH}?state=VT`);
    expect(items(none)).toBe(0);
    expect(none).toContain("Nothing we found matches");
    expect(none).toContain("Vermont (0)");
  });

  it("escapes what a visitor types and what a record says", async () => {
    const f = file(
      topic("surveillance_tech", [one(1, { quote: "<img src=x> & more", body: "<b>Board</b>" })]),
    );
    const h = await html(`${PATH}?q=${encodeURIComponent('"><script>alert(1)</script>')}`, f);
    expect(h).not.toContain("<script>alert");
    const p = await html(PATH, f);
    expect(p).toContain("&lt;img src=x&gt; &amp; more");
    expect(p).not.toContain("<b>Board</b>");
  });

  it("cuts a very long quote on the page only, and says so when a quote is withheld", async () => {
    const long = file(topic("surveillance_tech", [one(1, { quote: "word ".repeat(300).trim() })]));
    const h = await html(PATH, long);
    expect(h).toMatch(/<blockquote>(word ){10,120}…<\/blockquote>/);
    expect(await serve(`${PATH}.csv`, long)!.text()).toContain("word ".repeat(299));
    const held = file(topic("surveillance_tech", [one(1, { quote: null })]));
    expect(await html(PATH, held)).toContain("a resident&#39;s own words");
  });

  it("does not print an outcome for a topic whose file has none", async () => {
    const dc = file(
      topic("datacenter", [one(1, { facets: ["approved"], outcome: null, amount: null })]),
    );
    expect(await html("/topics/data-centers", dc)).not.toMatch(/outcome recorded/i);
  });

  it("never claims to be complete, and makes no allegation", async () => {
    for (const h of [await html(PATH), renderTopicsIndex(publishedTopics(FILE))]) {
      expect(h).toMatch(/found in the\s+meetings we read/);
      expect(h).not.toMatch(/alleg|corrupt|scandal|secret/i);
    }
  });
});

describe("the download and the methods", () => {
  it("downloads the rows the filter shows", async () => {
    const res = serve(`${PATH}.csv?state=OH`)!;
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="odw-police-surveillance-technology-2026-06-01-filtered.csv"',
    );
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe(topicCsvColumns(TOPICS[3]!).join(","));
    expect(lines).toHaveLength(1 + many.filter((r) => r.state === "OH").length);
  });

  it("is read-only and answers HEAD without a body", async () => {
    expect(serve(PATH, FILE, "POST")!.status).toBe(405);
    const head = serve(PATH, FILE, "HEAD")!;
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("adds the published pages to the real sitemap, inside the urlset", () => {
    const xml = readFileSync(join(siteDir, "public/sitemap.xml"), "utf8");
    const out = addTopicsToSitemap(xml, publishedTopics(FILE));
    expect(out).toContain("<loc>https://opendataworks.org/topics</loc>");
    expect(out).toContain(`<loc>https://opendataworks.org${PATH}</loc>`);
    expect(out.trim().endsWith("</urlset>")).toBe(true);
    expect(xml).not.toContain("/topics");
  });
});
