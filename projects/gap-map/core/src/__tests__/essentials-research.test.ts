import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ESSENTIAL_STATUSES, LIVE_LOCATION_VERDICTS, recordCrawls } from "../essentials-crawl.js";
import {
  ESSENTIALS_RESEARCH_FLOW,
  ESSENTIALS_RESEARCH_STATUSES,
  MAX_ESSENTIALS_RESEARCH,
  MAX_ESSENTIALS_RESEARCH_QUEUE,
  essentialsResearchQueue,
  parseEssentialsResearch,
  ESSENTIALS_RESEARCH_SOURCES,
  ESSENTIALS_RESEARCH_NONE_SOURCES,
  recordEssentialsResearch,
  researchHostKind,
  searchedSite,
} from "../essentials-research.js";
import type { EssentialsResearchInput } from "../essentials-research.js";
import { essentialsStatus } from "../essentials-status.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

// ops/queries/23-essentials-research.sql, the operator's view of the same queue.
const readText = readFileSync as unknown as (path: URL, encoding: "utf8") => string;
const OPS_SQL = readText(
  new URL("../../../ops/queries/23-essentials-research.sql", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter((l) => !/^\s*--/.test(l))
  .join("\n")
  .trim();

const SESSION = "https://claude.ai/code/session_redacted05";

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

// Union's homepage links meetings and code only: an ok crawl records crawl absences for the
// other five categories.
const HOME = `
  <a href="/AgendaCenter">Agendas &amp; Minutes</a>
  <a href="https://library.municode.com/oh/union">Code of Ordinances</a>`;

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
  site("1", 11, "https://www.union.gov/");
  site("2", 22, "https://sharon.org/");
  const { bucket } = mockBucket();
  const crawl = (gid: string, cid: number, home: string) =>
    recordCrawls(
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
  await crawl("1", 11, "https://www.union.gov/");
  await crawl("2", 22, "https://sharon.org/");
  return { db, sqlite };
}

const statusOf = (
  sqlite: Awaited<ReturnType<typeof migratedD1>>["sqlite"],
  gid: string,
  category: string,
) =>
  sqlite
    .prepare(`SELECT status FROM government_essentials WHERE government_id = ? AND category = ?`)
    .get(gid, category)?.["status"];

const input = (over: Partial<EssentialsResearchInput>): EssentialsResearchInput => ({
  session: SESSION,
  source: "ai",
  items: [],
  none: [],
  ...over,
});

const none = (gid: string, cid: number, category: string, host = "union.gov") => ({
  governmentId: gid,
  candidateId: cid,
  category: category as EssentialsResearchInput["none"][number]["category"],
  queries: [`site:${host} ${category.replace("_", " ")}`],
  note: "searched the site and its search box; no page",
});

describe("parseEssentialsResearch", () => {
  const ok = {
    session: SESSION,
    items: [
      {
        government_id: "1",
        website_candidate_id: 11,
        category: "budget_finance",
        url: "https://www.union.gov/finance/budget",
        evidence: [{ url: "https://www.google.com/search?q=site:union.gov+budget", note: "hit" }],
      },
    ],
    none: [
      {
        government_id: "1",
        website_candidate_id: 11,
        category: "elections",
        queries: ["site:union.gov election", "  "],
        note: "no election page; the county runs elections",
      },
    ],
  };

  it("accepts a well-formed file and trims what it keeps", () => {
    const r = parseEssentialsResearch(ok);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.source).toBe("ai");
    expect(r.value.none[0]!.queries).toEqual(["site:union.gov election"]);
    expect(r.value.items[0]!.evidence).toHaveLength(1);
  });

  it("takes every listed source; a scan records found pages only, never a none", () => {
    for (const source of ESSENTIALS_RESEARCH_SOURCES) {
      const items = parseEssentialsResearch({ ...ok, none: [], source });
      expect(items.ok, source).toBe(true);
      const withNone = parseEssentialsResearch({ ...ok, source });
      expect(withNone.ok, source).toBe(
        (ESSENTIALS_RESEARCH_NONE_SOURCES as readonly string[]).includes(source),
      );
    }
    expect(ESSENTIALS_RESEARCH_SOURCES).toContain("scan");
    expect(ESSENTIALS_RESEARCH_NONE_SOURCES).not.toContain("scan");
    for (const s of ESSENTIALS_RESEARCH_NONE_SOURCES)
      expect(ESSENTIALS_RESEARCH_SOURCES).toContain(s);
    const bad = parseEssentialsResearch({ ...ok, source: "robot" });
    expect(bad.ok ? "" : bad.error).toContain("ai, manual, scan");
  });

  it.each([
    ["no session", { ...ok, session: "x" }, /session/],
    ["a bad source", { ...ok, source: "robot" }, /source/],
    ["nothing", { ...ok, items: [], none: [] }, /nothing/],
    [
      "an unknown category",
      { ...ok, none: [{ ...ok.none[0], category: "parks" }], items: [] },
      /category must be one of meetings/,
    ],
    ["a none without searches", { ...ok, none: [{ ...ok.none[0], queries: [] }] }, /queries/],
    ["a none without a note", { ...ok, none: [{ ...ok.none[0], note: " " }] }, /note/],
    [
      "an item without evidence",
      { ...ok, items: [{ ...ok.items[0], evidence: [{ note: "trust me" }] }] },
      /evidence/,
    ],
    [
      "a missing website id",
      { ...ok, items: [{ ...ok.items[0], website_candidate_id: undefined }] },
      /website_candidate_id/,
    ],
    [
      "a found and a none for the same category",
      { ...ok, none: [{ ...ok.none[0], category: "budget_finance" }] },
      /same government and category as items\[0\]/,
    ],
    [
      "a url carrying an email address (the file is stored raw)",
      {
        ...ok,
        items: [
          { ...ok.items[0], url: "https://ecode360.com/login/confirmed/jane.doe@example.net/UN1" },
        ],
      },
      /items\[0\]: a url carries an email address or a token/,
    ],
    [
      "an evidence url carrying a token",
      {
        ...ok,
        items: [
          {
            ...ok.items[0],
            evidence: [{ url: "https://union.gov/?preview_nonce=ab12", note: "" }],
          },
        ],
      },
      /a url carries an email address or a token/,
    ],
    [
      "a token url past the evidence cap",
      {
        ...ok,
        items: [
          {
            ...ok.items[0],
            evidence: [
              ...Array.from({ length: 10 }, () => ({ url: "https://union.gov/", note: "" })),
              { url: "https://x.gov/a?token=abc", note: "" },
            ],
          },
        ],
      },
      /a url carries an email address or a token/,
    ],
    [
      "a mailto: evidence entry",
      {
        ...ok,
        items: [
          {
            ...ok.items[0],
            evidence: [...ok.items[0]!.evidence, { url: "mailto:jo@example.net" }],
          },
        ],
      },
      /a url carries an email address or a token/,
    ],
    [
      "too many entries",
      { ...ok, none: Array.from({ length: MAX_ESSENTIALS_RESEARCH + 1 }, () => ok.none[0]) },
      /at most/,
    ],
  ])("refuses %s", (_label, body, error) => {
    const r = parseEssentialsResearch(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(error);
  });
});

describe("searchedSite", () => {
  it("needs a site: search of exactly the website's host", () => {
    const url = "https://www.union.gov/Home";
    expect(searchedSite(url, ["site:union.gov budget"])).toBe(true);
    expect(searchedSite(url, ["budget site:www.union.gov"])).toBe(true);
    expect(searchedSite(url, ["site:union.gov/ records"])).toBe(true);
    // A recorded website with a doubled slash is still the whole site.
    expect(searchedSite("https://www.rogersar.gov//", ["site:rogersar.gov records"])).toBe(true);
    // A SharePoint homepage (/Pages/default.aspx) is the whole site too.
    expect(
      searchedSite("https://fayettecounty.wv.gov/Pages/default.aspx", [
        "site:fayettecounty.wv.gov budget",
      ]),
    ).toBe(true);
    // A folder is not the website.
    expect(searchedSite(url, ["site:union.gov/parks budget"])).toBe(false);
    expect(searchedSite(url, ["union township budget", "site:UNION.GOV budget"])).toBe(true);
    // Naming the host is not searching it.
    expect(searchedSite(url, ["budget https://union.gov/search"])).toBe(false);
    expect(searchedSite(url, ["budget -site:union.gov"])).toBe(false);
    expect(searchedSite(url, ["site:evil.union.gov budget"])).toBe(false);
    expect(searchedSite(url, ["site:notunion.gov budget"])).toBe(false);
    expect(searchedSite(url, ["site:union.gov.example.com budget"])).toBe(false);
    expect(searchedSite("not a url", ["site:union.gov"])).toBe(false);
  });

  it("accepts no search for a website that is one page on another government's site", () => {
    // A search of county.gov is a search of the county's site, not the township's page.
    const url = "https://county.gov/townships/sharon.php";
    expect(searchedSite(url, ["site:county.gov budget"])).toBe(false);
    expect(searchedSite(url, ["site:county.gov/townships/sharon.php budget"])).toBe(false);
  });

  it("needs the directory searched for a site under a shared host", () => {
    const url = "https://www.in.gov/counties/shelby/";
    expect(searchedSite(url, ["site:in.gov budget"])).toBe(false);
    expect(searchedSite(url, ["site:in.gov/counties budget"])).toBe(false);
    expect(searchedSite(url, ["site:in.gov/counties/shelby budget"])).toBe(true);
    expect(searchedSite(url, ["site:in.gov/counties/shelby/ budget"])).toBe(true);
    expect(searchedSite(url, ["site:in.gov/counties/shelby/auditor budget"])).toBe(false);
  });
});

describe("researchHostKind", () => {
  it("tells the website, a vendor portal and another site apart", () => {
    const w = "https://www.union.gov/";
    expect(researchHostKind(w, "https://union.gov/budget")).toEqual({
      hostKind: "own_site",
      vendor: null,
    });
    expect(researchHostKind(w, "https://union.legistar.com/Calendar.aspx")).toEqual({
      hostKind: "vendor",
      vendor: "legistar",
    });
    expect(researchHostKind(w, "https://county.gov/elections")).toEqual({
      hostKind: "other_site",
      vendor: null,
    });
  });

  it("keeps a page-scoped website to its own page", () => {
    const w = "https://county.gov/townships/sharon.php";
    expect(researchHostKind(w, "https://county.gov/budget").hostKind).toBe("other_site");
    expect(researchHostKind(w, "https://county.gov/townships/sharon.php").hostKind).toBe(
      "own_site",
    );
    expect(researchHostKind(w, "https://county.gov/townships/sharon.php-old").hostKind).toBe(
      "other_site",
    );
    const shared = "https://www.in.gov/counties/shelby/";
    expect(researchHostKind(shared, "https://in.gov/counties/shelby").hostKind).toBe("own_site");
    expect(researchHostKind(shared, "https://in.gov/counties/shelby/auditor").hostKind).toBe(
      "own_site",
    );
    expect(researchHostKind(shared, "https://in.gov/counties/shelbyville").hostKind).toBe(
      "other_site",
    );
  });
});

describe("recordEssentialsResearch", () => {
  it("proves an absence: a research none plus the crawl's, with the file stored raw", async () => {
    const { db, sqlite } = await seeded();
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
    const { bucket, puts } = mockBucket();
    const body = input({ none: [none("1", 11, "budget_finance")] });
    const raw = JSON.stringify(body);
    const r = await recordEssentialsResearch(
      db,
      bucket,
      body,
      raw,
      new Date("2026-11-25T00:00:00Z"),
    );
    expect(r.duplicate).toBe(false);
    expect(r.counts.absent).toBe(1);
    expect(puts).toEqual([r.r2Key]);
    expect(r.r2Key).toMatch(/^sources\/essentials_research\/2026-11-25\//);
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("confirmed_none");
    // Other categories are untouched by research on one.
    expect(statusOf(sqlite, "1", "elections")).toBe("none_found");
    const abs = sqlite
      .prepare(
        `SELECT publisher, source_ref FROM essential_absences
         WHERE government_id = '1' AND category = 'budget_finance' ORDER BY publisher`,
      )
      .all();
    expect(abs.map((a) => a["publisher"])).toEqual(["crawl", "research"]);
    expect(abs[1]!["source_ref"]).toBe(`snapshot:${r.snapshotId}`);
    const snap = sqlite
      .prepare(`SELECT source, source_url, bytes FROM source_snapshots WHERE id = ?`)
      .get(r.snapshotId);
    expect(snap).toMatchObject({ source: "essentials_research", source_url: SESSION });
    expect(snap!["bytes"]).toBe(new TextEncoder().encode(raw).byteLength);

    // The scoreboard reads it as an answer.
    const st = await essentialsStatus(db);
    const cell = st.cells.find(
      (c) => c.category === "budget_finance" && c.cls === "confirmed_none",
    );
    expect(cell?.n).toBe(1);

    // The same file again writes nothing.
    const again = await recordEssentialsResearch(db, bucket, body, raw);
    expect(again).toMatchObject({ duplicate: true, snapshotId: r.snapshotId });
    // A new file saying the same thing is logged as a duplicate, not a second absence.
    const dup = await recordEssentialsResearch(db, bucket, body, `${raw} `);
    expect(dup.counts.duplicate).toBe(1);
  });

  it("never confirms on research alone, nor while a proposed page is still open", async () => {
    const { db, sqlite } = await seeded();
    // No crawl absence: research alone is one publisher.
    sqlite
      .prepare(
        `DELETE FROM essential_absences WHERE government_id = '1' AND category = 'notices_news'`,
      )
      .all();
    for (const verdict of LIVE_LOCATION_VERDICTS) {
      sqlite
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, method, verdict, found_at)
           VALUES ('1', 11, ?, ?, 'own_site', 'weak_label', ?, '2026-11-01')`,
        )
        .all(
          verdict === "pending" ? "permits_licensing" : "public_records",
          `https://union.gov/${verdict}`,
          verdict,
        );
    }
    const body = input({
      none: [
        none("1", 11, "notices_news"),
        none("1", 11, "permits_licensing"),
        none("1", 11, "public_records"),
      ],
    });
    const r = await recordEssentialsResearch(db, mockBucket().bucket, body, JSON.stringify(body));
    expect(r.counts.absent).toBe(3);
    expect(statusOf(sqlite, "1", "notices_news")).toBe("none_found");
    expect(statusOf(sqlite, "1", "permits_licensing")).toBe("none_found");
    expect(statusOf(sqlite, "1", "public_records")).toBe("none_found");
  });

  it("records a found page as a pending research location, for verification to judge", async () => {
    const { db, sqlite } = await seeded();
    const body = input({
      items: [
        {
          governmentId: "1",
          candidateId: 11,
          category: "elections",
          url: "https://www.union.gov/clerk/elections",
          evidence: [{ url: "https://www.union.gov/clerk", note: "linked from the clerk page" }],
          note: null,
        },
      ],
    });
    const r = await recordEssentialsResearch(db, mockBucket().bucket, body, JSON.stringify(body));
    expect(r.counts.proposed).toBe(1);
    const loc = sqlite
      .prepare(
        `SELECT method, verdict, host_kind, found_on_url, source_ref FROM essential_locations
         WHERE government_id = '1' AND category = 'elections'`,
      )
      .get();
    expect(loc).toEqual({
      method: "research",
      verdict: "pending",
      host_kind: "own_site",
      found_on_url: "https://www.union.gov/clerk",
      source_ref: `snapshot:${r.snapshotId}`,
    });
    // Not found until verified; and it leaves the research queue.
    expect(statusOf(sqlite, "1", "elections")).toBe("none_found");
    const q = await essentialsResearchQueue(db, {});
    expect(q.find((g) => g.id === "1")?.categories).not.toContain("elections");
  });

  it("logs every entry with one of its statuses, and writes nothing it cannot stand behind", async () => {
    const { db, sqlite } = await seeded();
    // Nowhere Township's website is a page on the county's site.
    sqlite
      .prepare(
        `INSERT INTO website_candidates (id, government_id, url, source, found_at, verdict)
         VALUES (33, '3', 'https://county.gov/townships/nowhere.php', 'manual', '2026-10-01', 'accepted')`,
      )
      .all();
    sqlite
      .prepare(
        `INSERT INTO government_websites (government_id, website_url, status, candidate_id, updated_at)
         VALUES ('3', 'https://county.gov/townships/nowhere.php', 'found', 33, '2026-10-01')`,
      )
      .all();
    // Prior research, so the next file's same entry is a duplicate.
    const first = input({ none: [none("1", 11, "elections")] });
    await recordEssentialsResearch(db, mockBucket().bucket, first, JSON.stringify(first));
    const body = input({
      items: [
        {
          governmentId: "1",
          candidateId: 11,
          category: "notices_news",
          url: "https://union.gov/news",
          evidence: [{ url: "https://union.gov/", note: "footer" }],
          note: null,
        },
        {
          // refused_url: a sign-in page
          governmentId: "1",
          candidateId: 11,
          category: "ordinances_code",
          url: "https://ecode360.com/login/UN1234",
          evidence: [{ url: "https://union.gov/", note: "footer" }],
          note: null,
        },
      ],
      none: [
        none("1", 11, "budget_finance"), // absent
        none("1", 11, "elections"), // duplicate
        none("1", 11, "permits_licensing", "union-twp.org"), // off_site
        none("2", 99, "budget_finance", "sharon.org"), // stale: Sharon's website is 22
        none("3", 33, "budget_finance", "county.gov"), // page_scope: a page on the county's site
        none("3", 34, "elections"), // stale: website 34 is not the one lane A stands behind
        none("999", 1, "budget_finance"), // unknown_government
      ],
    });
    const r = await recordEssentialsResearch(db, mockBucket().bucket, body, JSON.stringify(body));
    expect(r.counts).toEqual({
      absent: 1,
      proposed: 1,
      duplicate: 1,
      off_site: 1,
      stale: 2,
      page_scope: 1,
      unknown_government: 1,
      refused_url: 1,
    });
    // The refused address is neither recorded nor logged.
    expect(
      sqlite.prepare(`SELECT COUNT(*) n FROM flow_runs WHERE note LIKE '%/login/%'`).get()?.["n"],
    ).toBe(0);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM essential_locations WHERE url LIKE '%/login/%'`)
        .get()?.["n"],
    ).toBe(0);
    // Completeness: every status the flow emits is in the vocabulary, and every one is reachable.
    const logged = sqlite
      .prepare(`SELECT DISTINCT status FROM flow_runs WHERE flow = ?`)
      .all(ESSENTIALS_RESEARCH_FLOW)
      .map((x) => x["status"]);
    expect([...logged].sort()).toEqual([...ESSENTIALS_RESEARCH_STATUSES].sort());
    // Nothing was written for the refused entries.
    expect(statusOf(sqlite, "1", "permits_licensing")).toBe("none_found");
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM essential_absences WHERE publisher = 'research'`)
        .get()?.["n"],
    ).toBe(2);
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) n FROM essential_absences WHERE government_id = '2' AND publisher = 'research'`,
        )
        .get()?.["n"],
    ).toBe(0);
    // government_essentials only ever holds the code-owned statuses.
    const statuses = sqlite
      .prepare(`SELECT DISTINCT status FROM government_essentials`)
      .all()
      .map((x) => x["status"]);
    for (const s of statuses) expect(ESSENTIAL_STATUSES).toContain(s);
    const detail = sqlite
      .prepare(`SELECT detail FROM flow_runs WHERE flow = ? AND status = 'absent' ORDER BY id DESC`)
      .get(ESSENTIALS_RESEARCH_FLOW)?.["detail"] as string;
    expect(JSON.parse(detail)).toMatchObject({
      category: "budget_finance",
      website_candidate_id: 11,
      queries: ["site:union.gov budget finance"],
    });
  });
});

describe("recordEssentialsResearch, a request that failed part-way", () => {
  it("finishes when the same file is sent again, instead of calling it a duplicate", async () => {
    const { db, sqlite } = await seeded();
    const body = input({ none: [none("1", 11, "budget_finance")] });
    const raw = JSON.stringify(body);
    // The first attempt dies after the snapshot is stored (the next D1 batch throws).
    let fail = true;
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "batch" && fail)
          return () => {
            fail = false;
            return Promise.reject(new Error("D1 overloaded"));
          };
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    await expect(recordEssentialsResearch(flaky, mockBucket().bucket, body, raw)).rejects.toThrow(
      /overloaded/,
    );
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("none_found");
    const { bucket, puts } = mockBucket();
    const again = await recordEssentialsResearch(db, bucket, body, raw);
    expect(again.duplicate).toBe(false);
    expect(again.counts.absent).toBe(1);
    expect(puts).toEqual([]); // the raw file was already stored
    expect(statusOf(sqlite, "1", "budget_finance")).toBe("confirmed_none");
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) n FROM source_snapshots WHERE source = 'essentials_research'`)
        .get()?.["n"],
    ).toBe(1);
    // Now it is done: a third send is a duplicate.
    expect((await recordEssentialsResearch(db, bucket, body, raw)).duplicate).toBe(true);
  });
});

describe("essentialsResearchQueue", () => {
  it("reopens a pair when verification rejects the page research proposed", async () => {
    const { db, sqlite } = await seeded();
    const body = input({
      items: [
        {
          governmentId: "1",
          candidateId: 11,
          category: "elections",
          url: "https://www.union.gov/vote",
          evidence: [{ url: "https://www.union.gov/", note: "menu" }],
          note: null,
        },
      ],
    });
    await recordEssentialsResearch(db, mockBucket().bucket, body, JSON.stringify(body));
    const open = async () => (await essentialsResearchQueue(db, {})).find((g) => g.id === "1")!;
    expect((await open()).categories).not.toContain("elections");
    sqlite
      .prepare(`UPDATE essential_locations SET verdict = 'rejected' WHERE method = 'research'`)
      .all();
    expect((await open()).categories).toContain("elections");
    expect((await open()).rejected).toContainEqual({
      category: "elections",
      url: "https://www.union.gov/vote",
    });
  });

  it("lists crawl-absence categories not yet researched, most populous first", async () => {
    const { db, sqlite } = await seeded();
    sqlite
      .prepare(
        `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
           host_kind, method, verdict, found_at)
         VALUES ('2', 22, 'budget_finance', 'https://sharon.org/finance', 'own_site',
           'weak_label', 'rejected', '2026-11-01'),
                ('2', 22, 'elections', 'https://sharon.org/vote', 'own_site',
           'weak_label', 'unreadable', '2026-11-01')`,
      )
      .all();
    const q = await essentialsResearchQueue(db, {});
    expect(q.map((g) => g.id)).toEqual(["1", "2"]);
    expect(q[0]).toMatchObject({
      website_url: "https://www.union.gov/",
      website_candidate_id: 11,
      page_scope: false,
    });
    expect([...q[0]!.categories].sort()).toEqual([
      "budget_finance",
      "elections",
      "notices_news",
      "permits_licensing",
      "public_records",
    ]);
    // Sharon: a rejected guess is shown to the researcher; an unreadable one needs verification
    // work, not research, so that category is not queued.
    expect(q[1]!.categories).not.toContain("elections");
    expect(q[1]!.rejected).toEqual([
      { category: "budget_finance", url: "https://sharon.org/finance" },
    ]);

    // Researched categories leave; a government with none left leaves.
    const body = input({
      none: [
        "budget_finance",
        "elections",
        "notices_news",
        "permits_licensing",
        "public_records",
      ].map((c) => none("1", 11, c)),
    });
    await recordEssentialsResearch(db, mockBucket().bucket, body, JSON.stringify(body));
    expect((await essentialsResearchQueue(db, {})).map((g) => g.id)).toEqual(["2"]);
  });

  it("filters by state and category and caps the page", async () => {
    const { db } = await seeded();
    expect(await essentialsResearchQueue(db, { state: "OH" })).toEqual([]);
    const q = await essentialsResearchQueue(db, { category: "notices_news", limit: 1 });
    expect(q.map((g) => [g.id, g.categories])).toEqual([["1", ["notices_news"]]]);
    const all = await essentialsResearchQueue(db, { limit: MAX_ESSENTIALS_RESEARCH_QUEUE * 10 });
    expect(all.length).toBeLessThanOrEqual(MAX_ESSENTIALS_RESEARCH_QUEUE);
  });
});

describe("ops query essentials-research", () => {
  it("counts exactly the queue's pairs, then the research and the proven absences", async () => {
    const { db, sqlite } = await seeded();
    const ops = (): Record<string, Record<string, unknown>> =>
      Object.fromEntries(
        sqlite
          .prepare(OPS_SQL)
          .all()
          .map((r) => [String(r["category"]), r]),
      );
    const queue = await essentialsResearchQueue(db, {});
    for (const category of ["budget_finance", "elections", "public_records"]) {
      const n = queue.filter((g) => g.categories.includes(category as never)).length;
      expect(ops()[category]).toMatchObject({ queued: n, queued_pop: 5700, research_none: 0 });
    }
    expect(ops()["meetings"]).toMatchObject({ queued: 0 });
    const body = input({ none: [none("1", 11, "budget_finance")] });
    await recordEssentialsResearch(db, mockBucket().bucket, body, JSON.stringify(body));
    expect(ops()["budget_finance"]).toMatchObject({
      queued: 1,
      queued_pop: 700,
      research_none: 1,
      confirmed_none: 1,
      confirmed_none_pop: 5000,
    });
  });
});

describe("research on a real domain in front of a vendor origin", () => {
  const WEBSITE = "http://greenecountytngov.com/";
  const LANDING = "https://bisgreengovprd.wpenginepowered.com/";
  it("counts a page on the origin as the website's own", () => {
    expect(
      researchHostKind(WEBSITE, "https://bisgreengovprd.wpenginepowered.com/meetings/", LANDING),
    ).toEqual({ hostKind: "own_site", vendor: null });
    // Without the landing, or for another origin, it is not.
    expect(
      researchHostKind(WEBSITE, "https://bisgreengovprd.wpenginepowered.com/meetings/").hostKind,
    ).not.toBe("own_site");
    expect(
      researchHostKind(WEBSITE, "https://other.wpenginepowered.com/meetings/", LANDING).hostKind,
    ).not.toBe("own_site");
  });
  it("accepts a search of the origin's whole site, or the domain's", () => {
    expect(
      searchedSite(WEBSITE, ["site:bisgreengovprd.wpenginepowered.com agendas"], LANDING),
    ).toBe(true);
    expect(searchedSite(WEBSITE, ["site:greenecountytngov.com agendas"], LANDING)).toBe(true);
    expect(
      searchedSite(WEBSITE, ["site:bisgreengovprd.wpenginepowered.com/parks agendas"], LANDING),
    ).toBe(false);
    expect(searchedSite(WEBSITE, ["site:bisgreengovprd.wpenginepowered.com agendas"])).toBe(false);
  });
});
