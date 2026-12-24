import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  SITE_NAV,
  RESIDENT_WORDS_NOTE,
  TOPIC_ROW_NOTES,
  SITE_FOOTER_HTML,
  SITE_HEADER_HTML,
  TOPICS,
  TOPIC_QUOTE_MAX,
  buildTopicsFile,
  contactDetail,
  isResidentComment,
  publishedTopics,
  publicText,
  topicCsvColumns,
  type TopicData,
  type TopicCheck,
  type TopicMeta,
  type TopicRow,
  type TopicsFile,
} from "@gap-map/core";
import worker, { type Env } from "../index.js";
import { renderFindingsPage } from "../findings-page.js";
import {
  PAGE_SIZE,
  TOPICS_FILE,
  addTopicsToSitemap,
  forgetTitles,
  renderTopicsIndex,
  serveTopics,
  withNames,
} from "../topics-page.js";

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = join(here, "../..");
const research = join(here, "../../../../../../docs/research/trackers");

const SHA = "a".repeat(64);
const one = (i: number, o: Partial<TopicRow> = {}): TopicRow => ({
  id: `st-${String(i).padStart(4, "0")}`,
  state: i % 2 ? "OH" : "TX",
  gov_id: String(1000 + (i % 7)),
  government: `City of Example ${i % 7}`,
  date: "2026-05-01",
  body: "City Council",
  also: [],
  category: "contract_new",
  title: "License plate readers: new contract or purchase",
  detail: { technology: "License plate readers", vendor: "Example Cameras" },
  outcome: "passed",
  outcome_text: "Approved",
  amounts: [1200],
  quote: `Purchase number ${i} of license plate readers`,
  url: `https://example.legistar.com/item/${i}`,
  source_url: `https://webapi.example.com/${i}`,
  source_sha256: "c".repeat(64),
  ...o,
});
const topic = (
  id: string,
  rows: TopicRow[],
  check: Partial<TopicCheck> = {},
  meta: Partial<TopicMeta> = {},
  matters = rows.length,
): TopicData => ({
  id,
  data_sha256: SHA,
  file_rows: 500,
  matters,
  meta: {
    publishable: true,
    as_of: "2026-06-01",
    definition: "Agenda items on police use of cameras.",
    searched: {
      items: 9000,
      governments: 12,
      states: 3,
      population: 50000,
      platforms: ["Legistar", "CivicClerk", "eScribe"],
    },
    categories: { contract_new: "New contract or purchase" },
    detail_labels: { technology: "Technology", vendor: "Company named" },
    missed: "We estimate that we miss 4 in 100.",
    limits: ["An item on an agenda is not a decision.", "Amounts aren't added up."],
    check: {
      data_sha256: SHA,
      checked_at: "2026-06-02",
      seed: 7,
      n: 100,
      right: 97,
      private_names_found: 0,
      checks: ["the quote", "the date", "the place"],
      method: "Seeded sample <read> against the official record.",
      ...check,
    },
    ...meta,
  },
  rows,
});
const many = Array.from({ length: PAGE_SIZE * 2 + 3 }, (_, i) => one(i + 1));
const file = (...topics: TopicData[]): TopicsFile => ({ name_screen: "x", topics });
const FILE = file(topic("surveillance-technology", many));
const PATH = "/topics/police-surveillance-technology";
const serve = (path: string, f: TopicsFile = FILE, method = "GET") => {
  const url = new URL(`https://site.test${path}`);
  return serveTopics(new Request(url, { method }), url, { file: f });
};
const html = async (path: string, f: TopicsFile = FILE) => (await serve(path, f))!.text();
const items = (h: string) => h.match(/class="rpt titem"/g)?.length ?? 0;

describe("the committed data file", () => {
  it("is what topic-pages.mjs writes from docs/research/trackers now", async () => {
    // Stale? Run: pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/topic-pages.mjs
    const { file: fresh } = await buildTopicsFile((folder, name) => {
      const p = join(research, folder, name);
      return existsSync(p) ? readFileSync(p, "utf8") : null;
    });
    expect(TOPICS_FILE).toEqual(fresh);
  }, 30_000);

  it("holds no topic that fails the gate, and no text the name screen or the contact rules flag", () => {
    expect(publishedTopics(TOPICS_FILE)).toHaveLength(TOPICS_FILE.topics.length);
    for (const t of TOPICS_FILE.topics)
      expect(t.rows.filter((r) => r.quote.length > TOPIC_QUOTE_MAX)).toEqual([]);
    for (const t of TOPICS_FILE.topics)
      for (const r of t.rows)
        for (const s of [
          r.quote,
          r.title,
          r.body ?? "",
          r.outcome_text ?? "",
          ...Object.values(r.detail),
        ]) {
          expect(publicText(s, t.meta.reviewed_names), `${r.id} name`).toBe(s);
          expect(contactDetail(s), `${r.id} contact detail`).toBeNull();
          // Allowed only on a row that says so: the page then prints a note (docs/pr-gate.md).
          if (!r.resident_words)
            expect(isResidentComment(s, r.title), `${r.id} resident's words`).toBe(false);
        }
  }, 30_000);
});

describe("an unpublished topic", () => {
  const failing = file(
    topic("surveillance-technology", many, { right: 80 }),
    topic("data-centers", many, { data_sha256: "b".repeat(64) }),
    topic("tax-incentives", many, { private_names_found: 1 }),
    topic("opioid-settlements", many, {}, { publishable: false }),
  );

  it("has no page, download or index, for every topic in the registry", async () => {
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
        expect(await serve(p, f), p).toBeNull();
  });

  it("is not in the index, the sitemap or the findings page beside one that passed", async () => {
    const mixed = file(FILE.topics[0]!, topic("data-centers", many, { n: 10, right: 10 }));
    const published = publishedTopics(mixed);
    for (const h of [
      await html("/topics", mixed),
      addTopicsToSitemap("<urlset></urlset>", published),
      renderFindingsPage(undefined, published),
    ]) {
      expect(h).toContain(PATH);
      expect(h).not.toContain("/topics/data-centers");
    }
    expect(await serve("/topics/data-centers", mixed)).toBeNull();
    expect(await serve("/topics/data-centers.csv", mixed)).toBeNull();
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
    // The menu's own link is on every page.
    expect(renderFindingsPage(undefined, []).replaceAll('<a href="/topics">', "")).not.toContain(
      "/topics",
    );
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
    const res = (await serve(PATH))!;
    expect(res.headers.get("content-type")).toContain("text/html");
    const h = await res.text();
    const t = TOPICS.find((x) => x.id === "surveillance-technology")!;
    expect(h).toContain(SITE_HEADER_HTML);
    expect(h).toContain(SITE_FOOTER_HTML);
    expect(h).toContain(`<p>${t.summary}</p>`);
    expect(h).toContain(`<b>${many.length}</b><span>items found in the meetings we read</span>`);
    expect(h).toContain("As of Jun 1, 2026.");
    for (const s of [
      "9,000 agenda items from 12 governments in 3 states, home to 50,000 people",
      "Legistar, CivicClerk and eScribe",
      "Agenda items on police use of cameras.",
      "We estimate that we miss 4 in 100.",
      "An item on an agenda is not a decision.",
      "Amounts aren&#39;t added up.",
      "the quote, the date and the place",
    ])
      expect(h).toContain(s);
    expect(h).toContain("97 of 100 items we checked again were right");
    expect(h).toContain("AI readers did the checking");
    expect(h).not.toMatch(/by hand|hand check/i);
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
    expect(h).toContain(
      "Recorded outcome: passed (“Approved”) · Company named: Example Cameras · Amount stated: $1,200",
    );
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
      topic("surveillance-technology", [
        one(1, { quote: "<img src=x> & more", body: "<b>Board</b>" }),
      ]),
    );
    const h = await html(`${PATH}?q=${encodeURIComponent('"><script>alert(1)</script>')}`, f);
    expect(h).not.toContain("<script>alert");
    const p = await html(PATH, f);
    expect(p).toContain("&lt;img src=x&gt; &amp; more");
    expect(p).not.toContain("<b>Board</b>");
  });

  it("never prints an outcome the record's own word contradicts", async () => {
    const say = async (o: Partial<TopicRow>) =>
      await html(PATH, file(topic("surveillance-technology", [one(1, o)])));
    const tabled = await say({ outcome: "passed", outcome_text: "Table" });
    expect(tabled).toContain("The record says “Table”; the portal marks the vote as passed");
    expect(tabled).not.toContain("Recorded outcome");
    const later = await say({ outcome: null, outcome_text: "postponed" });
    expect(later).toContain("The record says “postponed”");
    expect(later).not.toContain("No outcome recorded");
  });

  it("says when items share a matter or a matter had more meetings, only when they do", async () => {
    expect(await html(PATH)).not.toMatch(/several meetings|Also at the meeting/);
    const f = file(
      topic("surveillance-technology", [one(1, { also: ["2026-04-01"] }), one(2)], {}, {}, 1),
    );
    const h = await html(PATH, f);
    expect(h).toContain(
      "The items are about 1 matter: one matter can come up at several meetings.",
    );
    expect(h).toContain("Also at the meeting of Apr 1, 2026");
  });

  it("shows our description only when it says more than the kind", async () => {
    expect(await html(PATH)).not.toContain("<p>License plate readers: new contract");
    const f = file(topic("surveillance-technology", [one(1, { title: "Cameras at the park" })]));
    expect(await html(PATH, f)).toContain("<p>Cameras at the park</p>");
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
    const res = (await serve(`${PATH}.csv?state=OH`))!;
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="odw-police-surveillance-technology-2026-06-01-filtered.csv"',
    );
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe(topicCsvColumns(FILE.topics[0]!).join(","));
    expect(lines).toHaveLength(1 + many.filter((r) => r.state === "OH").length);
  });

  it("serves the sitemap with the published topics through the worker", async () => {
    const xml = readFileSync(join(siteDir, "public/sitemap.xml"), "utf8");
    const e = {
      ASSETS: { fetch: () => Promise.resolve(new Response(xml)) },
      API_SVC: {},
      EXPORTS: {},
    } as unknown as Env;
    const res = await worker.fetch(new Request("https://site.test/sitemap.xml"), e);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(addTopicsToSitemap(xml, publishedTopics(TOPICS_FILE)));
  });

  it("is read-only and answers HEAD without a body", async () => {
    expect((await serve(PATH, FILE, "POST"))!.status).toBe(405);
    const head = (await serve(PATH, FILE, "HEAD"))!;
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

describe("names, notes and the way in", () => {
  const masked = { ...FILE, topics: [topic("surveillance-technology", [
    one(1, { quote: "Hearing on cameras for [name withheld], owner", items: [11, 12] }),
    one(2, { label: "agenda_not_matched", source_url: "https://example.legistar.com/item/2" }),
  ])] }; // prettier-ignore
  const ask = (titles?: (ids: readonly number[]) => Promise<Record<string, string>>, path = PATH) =>
    serveTopics(new Request(`https://site.test${path}`), new URL(`https://site.test${path}`), {
      file: masked,
      ...(titles ? { titles } : {}),
    });

  it("fills a masked name from the published title, on the page and in the CSV, asking once", async () => {
    forgetTitles();
    const titles = vi.fn((_: readonly number[]) =>
      Promise.resolve({ "12": "Hearing on cameras for Acme LLC, owner of a shop" }),
    );
    const h = await (await ask(titles))!.text();
    expect(h).toContain("Hearing on cameras for Acme LLC, owner</blockquote>");
    expect(await (await ask(titles, `${PATH}.csv`))!.text()).toContain("for Acme LLC, owner");
    expect(titles.mock.calls).toEqual([[[11, 12]]]);
    // A filter finds the filled words too.
    expect(await (await ask(titles, `${PATH}?q=acme+llc`))!.text()).toContain("1</b> item");
  });
  it("keeps the mask when the matter's items name different people", async () => {
    forgetTitles();
    const h = await (await ask(() =>
      Promise.resolve({
        "11": "Hearing on cameras for Acme LLC, owner",
        "12": "Hearing on cameras for Beta LLC, owner",
      }),
    ))!.text();
    expect(h).toContain("for [name withheld], owner");
  });
  it("keeps the mask when titles cannot be read, and waits before it asks again", async () => {
    forgetTitles();
    const down = vi.fn(() => Promise.reject(new Error("down")));
    for (let i = 0; i < 2; i++)
      expect(await (await ask(down))!.text()).toContain("for [name withheld], owner");
    expect(down).toHaveBeenCalledTimes(1);
    const data = masked.topics[0]!;
    await withNames(data, down, Date.now() + 31_000);
    expect(down).toHaveBeenCalledTimes(2);
  });
  it("shows the note of a labelled row, and a data source only where it is another address", async () => {
    const h = await (await ask())!.text();
    expect(h.match(/class="sm tnote"/g)).toHaveLength(1);
    expect(h).toContain(TOPIC_ROW_NOTES["agenda_not_matched"]!.split("; ")[1]!.split("'")[0]!);
    expect(h.match(/>Data source</g)).toHaveLength(1);
    expect(await (await ask(undefined, `${PATH}.csv`))!.text()).toContain("we have not matched");
  });
  it("says when the record names no technology, and when only a resident spoke", async () => {
    const file = { ...FILE, topics: [topic("surveillance-technology", [
      one(1, { detail: { vendor: "Flock Safety" }, resident_words: true }),
      one(2, { detail: { technology: "Drones" } }),
    ])] }; // prettier-ignore
    const url = `https://site.test${PATH}`;
    const h = await (await serveTopics(new Request(url), new URL(url), { file }))!.text();
    expect(h.match(/not named in the record/g)).toHaveLength(1);
    expect(h).toContain(RESIDENT_WORDS_NOTE);
    expect(h.match(/class="sm tnote"/g)).toHaveLength(1);
  });
  it("is in the menu and on the home page, for exactly the published topics", () => {
    expect(SITE_NAV.map((n) => n.href)).toContain("/topics");
    const home = readFileSync(join(siteDir, "public/app.js"), "utf8");
    const list = /const HOME_TOPICS = \[([\s\S]*?)\n\];/.exec(home)![1]!;
    const slugs = [...list.matchAll(/\["([a-z-]+)"/g)].map((m) => m[1]);
    expect(slugs.sort()).toEqual(
      publishedTopics(TOPICS_FILE)
        .map((p) => p.topic.slug)
        .sort(),
    );
  });
});
