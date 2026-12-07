import { describe, it, expect } from "vitest";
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
    await recordResearch(db, fakeBucket().bucket, input, "{}", at);
    const emitted = stmts
      .filter((s) => s.sql.includes("INSERT INTO flow_runs"))
      .map((s) => s.binds[2]);
    // This fixture reaches every status; a new status must be added to RESEARCH_STATUSES.
    expect([...new Set(emitted)].sort()).toEqual([...RESEARCH_STATUSES].sort());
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
    expect(bound).toEqual([WEBSITE_RESEARCH_FLOW, since, MAX_RESEARCH_ITEMS, 5]);
    expect(text).toContain("COALESCE(w.status, 'unresolved') IN ('unresolved', 'none_found')");
  });
});
