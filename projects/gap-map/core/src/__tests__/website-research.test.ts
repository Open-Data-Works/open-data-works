import { describe, it, expect } from "vitest";
import { NOT_FOUND_REPEAT_DAYS, scriptedSteps, TWO_QUERY_TIER_NOTE } from "../standard-search.js";
import { RESEARCH_SOURCES as RESEARCH_SOURCES_FOR_VERIFY } from "../website-verify.js";
import {
  MAX_RESEARCH_ITEMS,
  RESEARCH_REPEAT_DAYS,
  RESEARCH_SNAPSHOT_SOURCE,
  RESEARCH_STATUSES,
  WEBSITE_RESEARCH_FLOW,
  otherScheme,
  otherSpelling,
  parseResearch,
  recordResearch,
  researchQueue,
  type ResearchInput,
} from "../website-research.js";

const SESSION = "https://claude.ai/code/session_redacted05";
// Real output of directory-dossier.mjs --standard: scriptedSteps over a dossier whose pages were
// fetched, plus the researcher's own web_search step.
const fetched = (url: string, role: string) => ({ url, role, outcome: "fetched", read: {} });
const STEPS = {
  ...scriptedSteps({
    fetches: [
      fetched("https://en.wikipedia.org/wiki/X", "wikipedia_article"),
      fetched("https://roberts.example/twp", "county_page"),
      fetched("https://x.example/", "probe"),
      fetched("https://x.weebly.com/", "platform"),
    ],
    notChecked: [],
  } as never),
  web_search: { checked: 4, searches_run: 4 },
};
const QUERIES = ["a", "b", "c", "d"];
const SEARCH_NOW = new Date("2026-12-09T20:00:00Z");
const notFound = (government_id: string, over: Record<string, unknown> = {}) => ({
  government_id,
  searched_at: "2026-12-09T19:00:00Z",
  version: "standard-search-v1",
  queries: QUERIES,
  steps: STEPS,
  ...over,
});
const item = (government_id: string, url = "https://www.example.gov/") => ({
  government_id,
  url,
  evidence: [{ url: "https://league.example.org/members", note: "lists example.gov" }],
});

describe("otherScheme", () => {
  it.each([
    ["http://www.a.org/", "https://www.a.org/"],
    ["https://a.org", "http://a.org"],
  ])("%s ↔ %s", (a, b) => expect(otherScheme(a)).toBe(b));
});

describe("otherSpelling", () => {
  it.each([
    ["https://www.x.gov/", "https://www.x.gov"],
    ["https://www.x.gov", "https://www.x.gov/"],
    ["https://x.gov/home/", "https://x.gov/home"],
  ])("%s ↔ %s", (a, b) => expect(otherSpelling(a)).toBe(b));
});

describe("parseResearch", () => {
  it("accepts a results file and normalizes its URLs", () => {
    const r = parseResearch({
      session: SESSION,
      items: [{ ...item("100001", "https://WWW.Example.gov/#top"), note: " moved " }],
      none: [{ government_id: "100002", note: "no website" }],
    });
    expect(r).toEqual({
      ok: true,
      value: {
        session: SESSION,
        source: "ai",
        items: [
          {
            governmentId: "100001",
            url: "https://www.example.gov/",
            evidence: [{ url: "https://league.example.org/members", note: "lists example.gov" }],
            note: "moved",
            unloadable: false,
          },
        ],
        none: [{ governmentId: "100002", note: "no website" }],
      },
    });
  });

  it("accepts a not found with its date, version, queries and every step", () => {
    const r = parseResearch(
      {
        session: SESSION,
        not_found: [notFound("100004", { note: " searched " })],
      },
      SEARCH_NOW,
    );
    expect(r).toEqual({
      ok: true,
      value: {
        session: SESSION,
        source: "ai",
        items: [],
        none: [],
        notFound: [
          {
            governmentId: "100004",
            searchedAt: "2026-12-09T19:00:00.000Z",
            version: "standard-search-v1",
            queries: QUERIES,
            steps: STEPS,
            note: "searched",
          },
        ],
      },
    });
  });

  it.each([
    [{ not_found: [notFound("1", { searched_at: "yesterday" })] }, "searched_at"],
    [{ not_found: [notFound("1", { version: "" })] }, "version"],
    [{ not_found: [notFound("1", { queries: ["a", "b", "c"] })] }, "queries"],
    [{ not_found: [notFound("1", { queries: ["a", "b", "c", ""] })] }, "queries"],
    [{ not_found: [notFound("1", { steps: { registries: {} } })] }, "missing parent_pages"],
    [{ not_found: [notFound("1", { steps: undefined })] }, "steps"],
    // An empty object records nothing: the four scripted steps must carry the dossier's record.
    [
      {
        not_found: [
          notFound("1", {
            steps: {
              registries: {},
              parent_pages: {},
              address_probes: {},
              hosting_platforms: {},
              web_search: { searches_run: 4 },
            },
          }),
        ],
      },
      "registries, parent_pages, address_probes, hosting_platforms must copy",
    ],
    [
      { not_found: [notFound("1", { steps: { ...STEPS, parent_pages: {} } })] },
      "parent_pages must copy",
    ],
    // A step that checked nothing and says nothing did not run.
    [
      {
        not_found: [
          notFound("1", {
            steps: {
              ...STEPS,
              address_probes: scriptedSteps({ fetches: [], notChecked: [] } as never)
                .address_probes,
            },
          }),
        ],
      },
      "address_probes must copy",
    ],
    // A search cut short (run 2b: the search limit) is not searched, never not found.
    [
      { not_found: [notFound("1", { steps: { ...STEPS, web_search: { checked: 4 } } })] },
      "searches_run",
    ],
    [
      {
        not_found: [
          notFound("1", { steps: { ...STEPS, web_search: { checked: 2, searches_run: 2 } } }),
        ],
      },
      "a search cut short goes under not_searched",
    ],
    [
      {
        not_found: [
          notFound("1", {
            steps: { ...STEPS, web_search: { searches_run: 4, cut_short: true } },
          }),
        ],
      },
      "not_searched",
    ],
    [
      { not_found: [notFound("1", { steps: { ...STEPS, web_search: { searches_run: "4" } } })] },
      "searches_run",
    ],
    [{ not_found: [notFound("1", { steps: { ...STEPS, web_search: "ran" } })] }, "searches_run"],
    [{ not_found: [{ note: "x" }] }, "government_id"],
    [{ not_found: "x" }, "must be arrays"],
    [{ source: "standard_search", not_found: [notFound("1")] }, "only the script's website leads"],
    [{ not_found: [notFound("1", { searched_at: "2026-10-01T00:00:00Z" })] }, "last 30 days"],
    [{ not_found: [notFound("1", { searched_at: "2026-12-11T00:00:00Z" })] }, "last 30 days"],
    [{ items: [item("1")], not_found: [notFound("1")] }, "another answer"],
    [{ none: [{ government_id: "1", note: "x" }], not_found: [notFound("1")] }, "another answer"],
    [{ not_found: [notFound("1"), notFound("1")] }, "another answer"],
    [
      {
        items: Array.from({ length: MAX_RESEARCH_ITEMS }, () => item("1")),
        not_found: [notFound("2")],
      },
      "at most",
    ],
  ])("rejects the not found %j", (body, message) => {
    const r = parseResearch({ session: SESSION, ...body }, SEARCH_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(message);
  });

  it("accepts two searches only for a not found noted 'two-query tier'", () => {
    const two = {
      queries: ["a", "b"],
      steps: { ...STEPS, web_search: { checked: 2, searches_run: 2 } },
    };
    const tier = parseResearch(
      { session: SESSION, not_found: [notFound("1", { ...two, note: "Two-query tier: none" })] },
      SEARCH_NOW,
    );
    expect(tier.ok).toBe(true);
    // Without the note the default of four stands; a cut-short tier search is still refused.
    const plain = parseResearch({ session: SESSION, not_found: [notFound("1", two)] }, SEARCH_NOW);
    expect(plain.ok).toBe(false);
    const one = parseResearch(
      {
        session: SESSION,
        not_found: [
          notFound("1", {
            queries: ["a"],
            steps: { ...STEPS, web_search: { searches_run: 1 } },
            note: TWO_QUERY_TIER_NOTE,
          }),
        ],
      },
      SEARCH_NOW,
    );
    expect(one.ok).toBe(false);
  });

  it("accepts the script's leads under source standard_search, not as research", () => {
    const r = parseResearch({ session: SESSION, source: "standard_search", items: [item("1")] });
    expect(r.ok && r.value.source).toBe("standard_search");
    expect(RESEARCH_SOURCES_FOR_VERIFY).not.toContain("standard_search");
  });

  it.each([
    [{ items: [item("1")] }, "session"],
    [{ session: "http://claude.ai/x", items: [item("1")] }, "session"],
    [{ session: SESSION, source: "census", items: [item("1")] }, "source"],
    [{ session: SESSION }, "nothing to record"],
    [{ session: SESSION, items: [{ ...item("1"), evidence: [] }] }, "evidence"],
    [{ session: SESSION, items: [{ ...item("1"), evidence: [{ note: "x" }] }] }, "evidence"],
    [{ session: SESSION, items: [item("1", "not a url")] }, "url"],
    [{ session: SESSION, items: [{ ...item("1"), government_id: "a b" }] }, "government_id"],
    [{ session: SESSION, none: [{ note: "x" }] }, "government_id"],
    [
      { session: SESSION, items: Array.from({ length: MAX_RESEARCH_ITEMS + 1 }, () => item("1")) },
      "at most",
    ],
  ])("rejects %j", (body, message) => {
    const r = parseResearch(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(message);
  });
});

type Stmt = { sql: string; binds: unknown[] };

/** A D1 stand-in: answers by SQL text, records every statement. */
function fakeDb(opts: { seen?: boolean; active: string[]; duplicateUrls?: string[] }) {
  const stmts: Stmt[] = [];
  let nextCandidate = 500;
  const db = {
    prepare: (sql: string) => {
      const stmt: Stmt = { sql, binds: [] };
      const run = (): { results: unknown[] } => {
        if (sql.includes("FROM governments WHERE is_active = 1 AND id IN"))
          return {
            results: opts.active.filter((id) => stmt.binds.includes(id)).map((id) => ({ id })),
          };
        if (sql.includes("INSERT INTO website_candidates"))
          return {
            results: opts.duplicateUrls?.includes(stmt.binds[2] as string)
              ? []
              : [{ id: nextCandidate++ }],
          };
        return { results: [] };
      };
      const api = {
        bind: (...binds: unknown[]) => {
          stmt.binds = binds;
          stmts.push(stmt);
          return api;
        },
        first: () =>
          Promise.resolve(
            sql.includes("FROM source_snapshots WHERE source = ? AND sha256")
              ? opts.seen
                ? { id: 3, r2_key: "sources/ai_research/old.json" }
                : null
              : sql.includes("INSERT INTO source_snapshots")
                ? { id: 9 }
                : null,
          ),
        all: () => Promise.resolve(run()),
        run: () => Promise.resolve(run()),
        stmt,
      };
      return api;
    },
    batch: (list: { all: () => Promise<{ results: unknown[] }> }[]) =>
      Promise.all(list.map((s) => s.all())),
  } as unknown as D1Database;
  return { db, stmts };
}

function fakeBucket() {
  const puts: { key: string; body: Uint8Array }[] = [];
  const bucket = {
    put: (key: string, body: Uint8Array) => {
      puts.push({ key, body });
      return Promise.resolve(null);
    },
  } as unknown as R2Bucket;
  return { bucket, puts };
}

const input: ResearchInput = {
  session: SESSION,
  source: "ai",
  items: [
    {
      governmentId: "100001",
      url: "https://www.example.gov/",
      evidence: [{ url: "https://a.org/", note: "" }],
      note: null,
      unloadable: false,
    },
    {
      governmentId: "100002",
      url: "http://www.known.org/",
      evidence: [{ url: "https://a.org/", note: "" }],
      note: "same as census",
      unloadable: false,
    },
    {
      governmentId: "999999",
      url: "https://nowhere.gov/",
      evidence: [{ url: "https://a.org/", note: "" }],
      note: null,
      unloadable: false,
    },
  ],
  none: [{ governmentId: "100003", note: "township has no website" }],
};
const at = new Date("2026-10-09T16:00:00.000Z");

describe("recordResearch", () => {
  it("stores the file raw, proposes candidates and logs every government", async () => {
    const { db, stmts } = fakeDb({
      active: ["100001", "100002", "100003"],
      duplicateUrls: ["http://www.known.org/"],
    });
    const { bucket, puts } = fakeBucket();
    const raw = JSON.stringify({ session: SESSION, items: [] });
    const r = await recordResearch(db, bucket, input, raw, at);

    expect(r).toMatchObject({
      snapshotId: 9,
      duplicate: false,
      candidateIds: [500],
      counts: { proposed: 1, duplicate: 1, none_found: 1, unknown_government: 1 },
    });
    expect(puts).toHaveLength(1);
    expect(puts[0]!.key).toMatch(/^sources\/ai_research\/2026-10-09\/[0-9a-f]{16}\.json$/);
    expect(new TextDecoder().decode(puts[0]!.body)).toBe(raw);

    const snap = stmts.find((s) => s.sql.includes("INSERT INTO source_snapshots"))!;
    expect(snap.binds.slice(0, 2)).toEqual([RESEARCH_SNAPSHOT_SOURCE, SESSION]);
    const inserts = stmts.filter((s) => s.sql.includes("INSERT INTO website_candidates"));
    expect(inserts.map((s) => s.binds)).toEqual([
      [
        "100001",
        "100001",
        "https://www.example.gov/",
        '["ai","manual"]',
        "100001",
        "https://www.example.gov",
        '["ai","manual"]',
        "http://www.example.gov/",
        "https://www.example.gov",
        "https://www.example.gov/",
        "ai",
        "snapshot:9",
        at.toISOString(),
        0,
        '["ai","manual"]',
      ],
      [
        "100002",
        "100002",
        "http://www.known.org/",
        '["ai","manual"]',
        "100002",
        "http://www.known.org",
        '["ai","manual"]',
        "https://www.known.org/",
        "http://www.known.org",
        "http://www.known.org/",
        "ai",
        "snapshot:9",
        at.toISOString(),
        0,
        '["ai","manual"]',
      ],
    ]);
    // Another source's identical URL makes the research row take the other spelling.
    expect(inserts[0]!.sql).toMatch(/CASE WHEN EXISTS[\s\S]*source NOT IN/);
    const runs = stmts.filter((s) => s.sql.includes("INSERT INTO flow_runs"));
    expect(runs.map((s) => [s.binds[0], s.binds[1], s.binds[2], s.binds[3]])).toEqual([
      [WEBSITE_RESEARCH_FLOW, "100001", "proposed", "ai"],
      [WEBSITE_RESEARCH_FLOW, "100002", "duplicate", "ai"],
      [WEBSITE_RESEARCH_FLOW, "999999", "unknown_government", "ai"],
      [WEBSITE_RESEARCH_FLOW, "100003", "none_found", "ai"],
    ]);
    expect(JSON.parse(runs[0]!.binds[5] as string)).toEqual({
      snapshot_id: 9,
      candidate_id: 500,
      evidence: 1,
    });
    // The "none" is also an absence from the research publisher, and the status follows.
    const absences = stmts.filter((s) => s.sql.includes("INSERT INTO website_absences"));
    expect(absences.map((s) => s.binds.slice(0, 4))).toEqual([
      ["100003", "ai", "research", "snapshot:9"],
    ]);
    const refresh = stmts.find((s) =>
      s.sql.includes("INSERT INTO government_websites (government_id, status"),
    )!;
    expect(JSON.parse(refresh.binds[1] as string)).toEqual(["100001", "100002", "100003"]);
  });

  it("does nothing for a file it already recorded", async () => {
    const { db, stmts } = fakeDb({ seen: true, active: ["100001"] });
    const { bucket, puts } = fakeBucket();
    const r = await recordResearch(db, bucket, input, "{}", at);
    expect(r).toMatchObject({ snapshotId: 3, duplicate: true, candidateIds: [] });
    expect(puts).toHaveLength(0);
    expect(stmts.some((s) => /INSERT/.test(s.sql))).toBe(false);
  });

  it("only emits statuses the flow's vocabulary lists", async () => {
    const { db, stmts } = fakeDb({
      active: ["100001", "100002", "100003"],
      duplicateUrls: ["http://www.known.org/"],
    });
    const withNotFound: ResearchInput = {
      ...input,
      notFound: [
        {
          governmentId: "100003",
          searchedAt: at.toISOString(),
          version: "v",
          queries: QUERIES,
          steps: STEPS,
          note: null,
        },
      ],
    };
    await recordResearch(db, fakeBucket().bucket, withNotFound, "{}", at);
    const emitted = stmts
      .filter((s) => s.sql.includes("INSERT INTO flow_runs"))
      .map((s) => s.binds[2]);
    // This fixture reaches every status; a new status must be added to RESEARCH_STATUSES.
    expect([...new Set(emitted)].sort()).toEqual([...RESEARCH_STATUSES].sort());
  });

  it("records a not found as a dated flow run: no absence, no status change", async () => {
    const { db, stmts } = fakeDb({ active: ["100004"] });
    const r = await recordResearch(
      db,
      fakeBucket().bucket,
      {
        session: SESSION,
        source: "ai",
        items: [],
        none: [],
        notFound: [
          {
            governmentId: "100004",
            searchedAt: "2026-12-09T19:00:00.000Z",
            version: "standard-search-v1",
            queries: QUERIES,
            steps: STEPS,
            note: "all five steps, no official site",
          },
          {
            governmentId: "999999",
            searchedAt: "2026-12-09T19:00:00.000Z",
            version: "standard-search-v1",
            queries: QUERIES,
            steps: STEPS,
            note: null,
          },
        ],
      },
      "{}",
      at,
    );
    expect(r.counts).toMatchObject({ not_found: 1, unknown_government: 1, none_found: 0 });
    const snap = stmts.find((s) => s.sql.includes("INSERT INTO source_snapshots"))!;
    expect(snap.binds[6]).toBe(2); // row_count counts the not founds
    const runs = stmts.filter((s) => s.sql.includes("INSERT INTO flow_runs"));
    expect(runs.map((s) => [s.binds[1], s.binds[2], s.binds[4]])).toEqual([
      ["100004", "not_found", "all five steps, no official site"],
      ["999999", "unknown_government", null],
    ]);
    expect(JSON.parse(runs[0]!.binds[5] as string)).toEqual({
      snapshot_id: 9,
      searched_at: "2026-12-09T19:00:00.000Z",
      version: "standard-search-v1",
      queries: 4,
    });
    expect(stmts.some((s) => s.sql.includes("website_absences"))).toBe(false);
    expect(stmts.some((s) => s.sql.includes("government_websites"))).toBe(false);
  });
});

describe("not_searched: a step 4 cut short (standard-search v2)", () => {
  it("accepts governments whose searches were cut short, alone or beside answers", () => {
    const r = parseResearch(
      {
        session: SESSION,
        not_found: [notFound("100004")],
        not_searched: [
          { government_id: "100005", note: " search limit after 2 queries " },
          { government_id: "100006" },
        ],
      },
      SEARCH_NOW,
    );
    expect(r).toMatchObject({
      ok: true,
      value: {
        notSearched: [
          { governmentId: "100005", note: "search limit after 2 queries" },
          { governmentId: "100006", note: null },
        ],
      },
    });
    const alone = parseResearch({ session: SESSION, not_searched: [{ government_id: "1" }] });
    expect(alone).toMatchObject({ ok: true, value: { notSearched: [{ governmentId: "1" }] } });
    // No not_searched key: the field stays absent.
    const plain = parseResearch({ session: SESSION, not_found: [notFound("1")] }, SEARCH_NOW);
    expect(plain.ok && "notSearched" in plain.value).toBe(false);
  });

  it.each([
    [{ not_searched: "x" }, "must be arrays"],
    [{ not_searched: [{ note: "x" }] }, "government_id"],
    [{ not_found: [notFound("1")], not_searched: [{ government_id: "1" }] }, "another answer"],
    [{ items: [item("1")], not_searched: [{ government_id: "1" }] }, "another answer"],
    [{ not_searched: [{ government_id: "1" }, { government_id: "1" }] }, "another answer"],
    [
      { source: "standard_search", items: [item("2")], not_searched: [{ government_id: "1" }] },
      "only the script's website leads",
    ],
    [
      {
        not_searched: Array.from({ length: MAX_RESEARCH_ITEMS + 1 }, (_, i) => ({
          government_id: String(i + 1),
        })),
      },
      "at most",
    ],
  ])("rejects %j", (body, message) => {
    const r = parseResearch({ session: SESSION, ...body }, SEARCH_NOW);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(message);
  });

  it("stores them raw only: no flow run, so they stay in the queue", async () => {
    const { db, stmts } = fakeDb({ active: ["100005"] });
    const { bucket, puts } = fakeBucket();
    const raw = JSON.stringify({ session: SESSION, not_searched: [{ government_id: "100005" }] });
    const r = await recordResearch(
      db,
      bucket,
      {
        session: SESSION,
        source: "ai",
        items: [],
        none: [],
        notSearched: [{ governmentId: "100005", note: null }],
      },
      raw,
      at,
    );
    expect(r).toMatchObject({ duplicate: false, notSearched: 1, candidateIds: [] });
    expect(puts).toHaveLength(1);
    expect(stmts.some((s) => s.sql.includes("INSERT INTO source_snapshots"))).toBe(true);
    expect(stmts.some((s) => s.sql.includes("INSERT INTO flow_runs"))).toBe(false);
    expect(stmts.some((s) => s.sql.includes("FROM governments"))).toBe(false);
  });
});

describe("researchQueue", () => {
  it("skips recently researched governments and parses what was tried", async () => {
    let bound: unknown[] = [];
    let text = "";
    const db = {
      prepare: (sql: string) => ({
        bind: (...b: unknown[]) => {
          bound = b;
          text = sql;
          return {
            all: () =>
              Promise.resolve({
                results: [
                  {
                    id: "100001",
                    name: "COUNTY OF X",
                    gov_type: "county",
                    state: "AL",
                    county_name: "X",
                    population: 10,
                    candidates:
                      '[{"url":"http://x.org","source":"census","verdict":"unreachable","reason":"network:dns"}]',
                  },
                ],
              }),
          };
        },
      }),
    } as unknown as D1Database;
    const items = await researchQueue(db, { limit: 10_000, offset: 5, now: at });
    expect(items[0]!.candidates).toEqual([
      { url: "http://x.org", source: "census", verdict: "unreachable", reason: "network:dns" },
    ]);
    const since = new Date(at.getTime() - RESEARCH_REPEAT_DAYS * 86_400_000).toISOString();
    const notFoundSince = new Date(at.getTime() - NOT_FOUND_REPEAT_DAYS * 86_400_000).toISOString();
    expect(bound).toEqual([WEBSITE_RESEARCH_FLOW, since, notFoundSince, MAX_RESEARCH_ITEMS, 5]);
    // A not found keeps the government out of the queue for a year, not the 90 days of research.
    expect(text).toMatch(/f\.ran_at > \? OR \(f\.status = 'not_found' AND f\.ran_at > \?\)/);
    expect(text).toContain("COALESCE(w.status, 'unresolved') IN ('unresolved', 'none_found')");
  });
});
