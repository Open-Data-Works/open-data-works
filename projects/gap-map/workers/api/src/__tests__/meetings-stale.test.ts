import { describe, expect, it } from "vitest";
import {
  GOVERNING_STALE_DAYS,
  MAX_GOVERNING_STALE_DAYS,
  MIN_GOVERNING_STALE_DAYS,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}` };
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const ROWS = [
  {
    government_id: "194122",
    name: "Rockport",
    state: "TX",
    population: 4000,
    governing_latest: daysAgo(800),
    other_latest: daysAgo(10),
    reachable: 1,
    holds: 1,
    sources: "agendacenter:https://www.rockporttx.gov",
  },
  {
    government_id: "2",
    name: "Freshtown",
    state: "CO",
    population: 9000,
    governing_latest: daysAgo(3),
    other_latest: null,
    reachable: 1,
    holds: 1,
    sources: "legistar:fresh",
  },
  {
    government_id: "3",
    name: "Planning Only",
    state: "OH",
    population: 100,
    governing_latest: null,
    other_latest: daysAgo(2),
    reachable: 1,
    holds: 1,
    sources: "agendacenter:https://p.gov",
  },
  {
    government_id: "4",
    name: "Emptyville",
    state: "UT",
    population: 50,
    governing_latest: null,
    other_latest: null,
    reachable: 1,
    holds: 0,
    sources: "legistar:empty",
  },
];

/** A D1 stand-in: the aggregate query answers ROWS; the queue's batch answers the website. */
function env(opts: { noSources?: boolean; site?: string; rows?: typeof ROWS } = {}) {
  const binds: unknown[][] = [];
  const stmt = (text: string) => ({
    text, // an unbound statement in a batch (the no_source count)
    bind: (...b: unknown[]) => {
      binds.push(b);
      return {
        text,
        all: () =>
          Promise.resolve({
            results: text.includes("WITH src AS")
              ? (opts.rows ?? ROWS)
              : text.includes("ORDER BY g.population IS NULL")
                ? [{ government_id: "194122", name: "Rockport", state: "TX", population: 4000 }]
                : [],
          }),
      };
    },
  });
  const batch = (stmts: { text: string }[]) =>
    Promise.resolve(
      stmts.map((s) => ({
        results: s.text.includes("COUNT(*) AS n")
          ? [{ n: 5 }]
          : s.text.includes("ORDER BY g.population IS NULL")
            ? [{ government_id: "194122", name: "Rockport", state: "TX", population: 4000 }]
            : s.text.includes("FROM government_websites")
              ? [
                  {
                    government_id: opts.site ?? "194122",
                    website_url: "https://www.rockporttx.gov/",
                    candidate_id: 13615,
                  },
                ]
              : s.text.includes("FROM meeting_sources") && !opts.noSources
                ? [
                    {
                      government_id: "194122",
                      platform: "agendacenter",
                      tenant: "https://www.rockporttx.gov",
                    },
                  ]
                : [],
      })),
    );
  const db = { prepare: stmt, batch } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, binds };
}

describe("GET /admin/meetings/stale", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/meetings/stale", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("counts every government and lists the flagged ones", async () => {
    const e = env();
    const res = await app.request("/admin/meetings/stale", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(e.binds[0]).toEqual([today]);
    expect(body).toMatchObject({
      as_of: today,
      stale_days: GOVERNING_STALE_DAYS,
      counts: { fresh: 1, stale: 1, no_governing_body: 1, no_meetings: 1 },
      reasons: {
        others_fresh: 1,
        governing_missing: 1,
        source_answers: 0,
        source_failing: 0,
        source_empty: 1,
      },
      total: 3,
      next_offset: null,
    });
    expect((body["items"] as { government_id: string }[]).map((i) => i.government_id)).toEqual([
      "194122",
      "3",
      "4",
    ]);
  });

  it("lists every government with all=1, paged", async () => {
    const res = await app.request(
      "/admin/meetings/stale?all=1&limit=2",
      { headers: AUTH },
      env().env,
    );
    const body = await res.json<{ items: { government_id: string }[]; next_offset: number }>();
    expect(body.items.map((i) => i.government_id)).toEqual(["2", "194122"]);
    expect(body.next_offset).toBe(2);
  });

  it("checks days and offset", async () => {
    for (const q of [
      `days=${MIN_GOVERNING_STALE_DAYS - 1}`,
      `days=${MAX_GOVERNING_STALE_DAYS + 1}`,
      "days=abc",
      "offset=-1",
    ]) {
      const res = await app.request(`/admin/meetings/stale?${q}`, { headers: AUTH }, env().env);
      expect(res.status, q).toBe(400);
    }
    const wide = await app.request("/admin/meetings/stale?days=1000", { headers: AUTH }, env().env);
    // Rockport's council (800 days) is within 1000; the town with no governing body stays flagged.
    const flagged = await wide.json<{ items: { government_id: string }[] }>();
    expect(flagged.items.map((i) => i.government_id)).toEqual(["3", "4"]);
  });
});

describe("GET /admin/meetings/rediscover-queue", () => {
  it("lists flagged governments with their website, candidate and sources", async () => {
    const res = await app.request("/admin/meetings/rediscover-queue", { headers: AUTH }, env().env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      scope: "stale",
      as_of: today,
      stale_days: GOVERNING_STALE_DAYS,
      total: 3,
      next_offset: null,
      items: [
        {
          government_id: "194122",
          name: "Rockport",
          state: "TX",
          population: 4000,
          website_url: "https://www.rockporttx.gov/",
          website_candidate_id: 13615,
          sources: [{ platform: "agendacenter", tenant: "https://www.rockporttx.gov" }],
          pages: [],
          governing_latest: daysAgo(800),
          other_latest: daysAgo(10),
          reason: "others_fresh",
        },
      ],
    });
  });

  it("carries a source_empty government into the queue with its reason", async () => {
    const res = await app.request(
      "/admin/meetings/rediscover-queue",
      { headers: AUTH },
      env({ site: "4" }).env,
    );
    const body = await res.json<{ items: { government_id: string; reason: string }[] }>();
    expect(body.items).toMatchObject([{ government_id: "4", reason: "source_empty" }]);
  });

  it("lists every flagged government in one read, past the no_source page size", async () => {
    const rows = Array.from({ length: 450 }, (_, i) => ({
      ...ROWS[0]!,
      government_id: String(1000 + i),
    }));
    const get = async (q: string) =>
      (
        await app.request(
          `/admin/meetings/rediscover-queue?${q}`,
          { headers: AUTH },
          env({ rows }).env,
        )
      ).json<{ total: number; next_offset: number | null }>();
    expect(await get("limit=5000")).toMatchObject({ total: 450, next_offset: null });
    expect(await get("limit=300")).toMatchObject({ total: 450, next_offset: 300 });
  });

  it("lists governments with no source for scope=no_source, paged by cursor", async () => {
    const e = env({ noSources: true });
    const res = await app.request(
      "/admin/meetings/rediscover-queue?scope=no_source&limit=1&after=5000:2",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body).toEqual({
      scope: "no_source",
      as_of: today,
      total: null, // counted on the first page only

      next_cursor: "4000:194122",
      items: [
        {
          government_id: "194122",
          name: "Rockport",
          state: "TX",
          population: 4000,
          website_url: "https://www.rockporttx.gov/",
          website_candidate_id: 13615,
          sources: [],
          pages: [],
          governing_latest: null,
          other_latest: null,
          reason: "no_source",
        },
      ],
    });
    // The keyset (population, population, id) then the limit.
    expect(e.binds).toContainEqual([5000, 5000, "2", 1]);
  });

  it("refuses an unknown scope, a bad cursor, and paging that belongs to the other scope", async () => {
    for (const q of [
      "scope=all",
      "scope=no_source&days=30",
      "scope=no_source&offset=0",
      "scope=no_source&after=abc",
      "scope=no_source&after=5000:1;x",
      "after=5000:2",
    ]) {
      const res = await app.request(
        `/admin/meetings/rediscover-queue?${q}`,
        { headers: AUTH },
        env().env,
      );
      expect(res.status, q).toBe(400);
    }
  });
});
