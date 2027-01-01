import { describe, it, expect } from "vitest";
import { app } from "../index.js";
import { MAX_UPSERT_ROWS } from "../routes/admin.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

function env(snapshotSource: string | null = "census_gus") {
  const batches: unknown[][] = [];
  const db = {
    prepare: () => ({
      bind: () => ({
        first: () => Promise.resolve(snapshotSource ? { source: snapshotSource } : null),
        all: () => Promise.resolve({ results: [] }),
        run: () => Promise.resolve({ meta: { changes: 1 } }),
      }),
    }),
    batch: (stmts: unknown[]) => {
      batches.push(stmts);
      return Promise.resolve([]);
    },
  } as unknown as D1Database;
  return {
    env: { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: {} as R2Bucket },
    batches,
  };
}

const row = {
  id: "100001",
  census_gid: "01100100100000",
  name: "COUNTY OF AUTAUGA",
  gov_type: "county",
  state: "AL",
  fips_state: "01",
  fips_county: "001",
  fips_place: "99001",
  county_name: "AUTAUGA",
  population: 59095,
  census_website: "http://www.autaugaco.org",
  is_active: true,
};

function post(path: string, body: unknown, headers: Record<string, string> = AUTH) {
  return { method: "POST", headers, body: JSON.stringify(body) };
}

describe("admin routes", () => {
  it("rejects requests without the bearer token", async () => {
    const { env: e } = env();
    const res = await app.request("/admin/sources", {}, e);
    expect(res.status).toBe(401);
  });

  it("repairs website dates only when told to apply", async () => {
    const { env: e } = env();
    const run = (body: unknown) =>
      app.request("/admin/websites/repair-dates", post("", body), {
        ...e,
        GAPMAP_DB: { prepare: () => ({ all: () => Promise.resolve({ results: [] }) }) },
      });
    expect(await (await run({})).json()).toEqual({ applied: false, count: 0, rows: [] });
    expect(await (await run({ apply: true })).json()).toMatchObject({ applied: true });
    expect((await run({ apply: "yes" })).status).toBe(400);
  });

  it("logs past website moves for named governments only", async () => {
    const { env: e } = env();
    const none = { bind: () => none, all: async () => ({ results: [] }), first: async () => null };
    const run = (body: unknown) =>
      app.request("/admin/websites/moves", post("", body), {
        ...e,
        GAPMAP_DB: { prepare: () => none },
      });
    expect(await (await run({ government_ids: ["12"] })).json()).toEqual({
      logged: 0,
      moves: [{ governmentId: "12", status: "no_move" }],
    });
    for (const bad of [
      {},
      { government_ids: [] },
      { government_ids: [12] },
      { government_ids: ["x"] },
    ])
      expect((await run(bad)).status).toBe(400);
  });

  it("rejects an unknown source name and lists the known ones", async () => {
    const { env: e } = env();
    const res = await app.request("/admin/sources/nope/snapshot", post("", {}), e);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("census_gus");
  });

  it("upserts valid governments and seeds website candidates", async () => {
    const { env: e, batches } = env();
    const res = await app.request(
      "/admin/governments/upsert",
      post("", { snapshot_id: 1, rows: [row] }),
      e,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, upserted: 1, candidates: 1 });
    expect(batches).toHaveLength(1);
  });

  it("refuses the whole batch when any row is invalid", async () => {
    const { env: e, batches } = env();
    const bad = { ...row, id: "12" };
    const res = await app.request(
      "/admin/governments/upsert",
      post("", { snapshot_id: 1, rows: [row, bad] }),
      e,
    );
    expect(res.status).toBe(400);
    expect(batches).toHaveLength(0);
  });

  it("refuses rows shaped from a snapshot that is not census_gus", async () => {
    const { env: e } = env("cisa_dotgov");
    const res = await app.request(
      "/admin/governments/upsert",
      post("", { snapshot_id: 1, rows: [row] }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("not census_gus");
  });

  it("caps rows per request", async () => {
    const { env: e } = env();
    const rows = Array.from({ length: MAX_UPSERT_ROWS + 1 }, () => row);
    const res = await app.request(
      "/admin/governments/upsert",
      post("", { snapshot_id: 1, rows }),
      e,
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /admin/sources/:source/load", () => {
  it("only runs sources a Worker can shape", async () => {
    const { env: e } = env();
    const res = await app.request(
      "/admin/sources/census_gus/load",
      post("", { snapshot_id: 1 }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("cisa_dotgov");
  });

  it("requires a snapshot id", async () => {
    const { env: e } = env();
    const res = await app.request("/admin/sources/cisa_dotgov/load", post("", {}), e);
    expect(res.status).toBe(400);
  });

  it("refuses a snapshot of another source", async () => {
    const { env: e } = env("census_gus");
    const res = await app.request(
      "/admin/sources/cisa_dotgov/load",
      post("", { snapshot_id: 1 }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("not cisa_dotgov");
  });

  it("routes wikidata to its loader", async () => {
    const { env: e } = env("census_gus");
    const res = await app.request("/admin/sources/wikidata/load", post("", { snapshot_id: 1 }), e);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("not wikidata");
  });

  it("refuses research results without evidence, before writing anything", async () => {
    const { env: e, batches } = env();
    const res = await app.request(
      "/admin/websites/research",
      post("", {
        session: "https://claude.ai/code/session_redacted03",
        items: [{ government_id: "100001", url: "https://x.gov/", evidence: [] }],
      }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("evidence");
    expect(batches).toHaveLength(0);
  });

  it("lists governments and refuses unknown filters", async () => {
    const { env: e } = env();
    const ok = await app.request(
      "/admin/governments?state=oh&gov_type=township&status=unresolved,none_found&limit=5",
      { headers: AUTH },
      e,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ governments: [], max_limit: 500 });
    const bad = await app.request("/admin/governments?status=missing", { headers: AUTH }, e);
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("confirmed_none");
    const badType = await app.request("/admin/governments?gov_type=city", { headers: AUTH }, e);
    expect(await badType.text()).toContain("township");
  });

  it("lists stored pages for the rules replay, and refuses a malformed cursor or id", async () => {
    const { env: e } = env(null);
    const ok = await app.request("/admin/websites/stored-pages?after=5", { headers: AUTH }, e);
    expect(await ok.json()).toEqual({ items: [], next_after: null, max_limit: 1000 });
    for (const [path, status] of [
      ["?after=x", 400],
      ["?limit=0", 400],
      ["/x", 400],
      ["/7", 404],
    ] as const) {
      const res = await app.request(`/admin/websites/stored-pages${path}`, { headers: AUTH }, e);
      expect(res.status, path).toBe(status);
    }
    expect((await app.request("/admin/websites/stored-pages/7", {}, e)).status).toBe(401);
    const page = {
      ...e,
      GAPMAP_DB: {
        prepare: () => ({ bind: () => ({ first: () => Promise.resolve({ key: "k7" }) }) }),
      } as unknown as D1Database,
      SOURCES: {
        get: (key: string) => Promise.resolve({ text: () => Promise.resolve(`stored at ${key}`) }),
      } as unknown as R2Bucket,
    };
    const one = await app.request("/admin/websites/stored-pages/7", { headers: AUTH }, page);
    expect(await one.json()).toEqual({ id: 7, body: "stored at k7" });
  });

  it("lists .gov addresses beside other websites, and refuses a malformed cursor", async () => {
    const { env: e } = env(null);
    const path = "/admin/websites/gov-beside";
    const ok = await app.request(`${path}?after=100006:7`, { headers: AUTH }, e);
    expect(await ok.json()).toEqual({ items: [], next_after: null });
    for (const q of ["?after=7", "?after=x:1", "?limit=0"])
      expect((await app.request(path + q, { headers: AUTH }, e)).status, q).toBe(400);
    expect((await app.request(path, {}, e)).status).toBe(401);
  });

  it("switches to a .gov only for ids it is given, and never by a misspelt flag", async () => {
    const { env: e } = env(null);
    const send = async (body: unknown) =>
      (await app.request("/admin/websites/gov-switches", post("", body), e)).status;
    for (const body of [
      {},
      { candidate_ids: [] },
      { candidate_ids: ["7"] },
      { candidate_ids: Array.from({ length: 26 }, (_, i) => i + 1) },
      { candidate_ids: [7], apply: "false" },
      { candidate_ids: [7], aply: true },
      { undo: [7] },
      { undo: ["7"], apply: false },
    ])
      expect(await send(body), JSON.stringify(body)).toBe(400);
    const res = await app.request(
      "/admin/websites/gov-switches",
      post("", { candidate_ids: [7] }),
      e,
    );
    expect(await res.json()).toEqual({
      applied: false,
      items: [{ candidate_id: 7, reason: "not_beside" }],
    });
    expect((await app.request("/admin/websites/gov-switches", { method: "POST" }, e)).status).toBe(
      401,
    );
  });

  it("lists vendor-origin websites and refuses a malformed state", async () => {
    const { env: e } = env();
    const ok = await app.request(
      "/admin/websites/vendor-origins?state=ky&limit=5",
      { headers: AUTH },
      e,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ items: [], done: true, limit: 5, max_limit: 500 });
    const bad = await app.request(
      "/admin/websites/vendor-origins?state=Kentucky",
      { headers: AUTH },
      e,
    );
    expect(bad.status).toBe(400);
    const noAuth = await app.request("/admin/websites/vendor-origins", {}, e);
    expect(noAuth.status).toBe(401);
  });

  it("refuses a malformed probe report", async () => {
    const { env: e } = env();
    const res = await app.request(
      "/admin/websites/probe",
      post("", { ran_by: "x", results: [{ government_id: "1" }] }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ max_results: 100 });
  });

  it("re-derives a state's statuses, and refuses a malformed state", async () => {
    const { env: e } = env();
    const ok = await app.request("/admin/websites/refresh-status?state=pa", post("", {}), e);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ state: "PA", statusChanged: 1 });
    const bad = await app.request("/admin/websites/refresh-status?state=Penn", post("", {}), e);
    expect(bad.status).toBe(400);
  });

  it("serves a release export page, read-only, and validates limit", async () => {
    const { env: e, batches } = env();
    const res = await app.request("/admin/export/page?after=&limit=5", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      rows: [],
      warnings: { found_not_accepted: [], essential_found_without_location: [] },
      next_after: null,
      max_limit: 1000,
    });
    expect(batches).toHaveLength(0);
    for (const limit of ["zero", "5abc", "1e3", "0", "1001", "-1"]) {
      const bad = await app.request(`/admin/export/page?limit=${limit}`, { headers: AUTH }, e);
      expect(bad.status).toBe(400);
    }
    const noAuth = await app.request("/admin/export/page", {}, e);
    expect(noAuth.status).toBe(401);
  });

  it("serves v1 export pages and counts, read-only, and validates table, after and limit", async () => {
    const seen: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare: (sql: string) => {
        const stmt = (args: unknown[]) => ({
          first: () => {
            seen.push({ sql, args });
            return Promise.resolve({ n: 3, governments: 2 });
          },
          all: () => {
            seen.push({ sql, args });
            return Promise.resolve({
              results: [{ vote_id: 7, item_id: 5, government_id: "1", vote: "yes" }],
            });
          },
        });
        return { ...stmt([]), bind: (...args: unknown[]) => stmt(args) };
      },
      batch: () => Promise.reject(new Error("no writes")),
    } as unknown as D1Database;
    const e = { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: {} as R2Bucket };
    const res = await app.request(
      "/admin/export-v1/page?table=agenda_item_votes&after=6&limit=1",
      { headers: AUTH },
      e,
    );
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    expect(body).toMatchObject({ table: "agenda_item_votes", next_after: 7, max_limit: 1000 });
    expect(seen[0]!.args).toEqual([6, 1]);
    expect(seen[0]!.sql).toContain("misattributed");

    const count = await app.request(
      "/admin/export-v1/count?table=agenda_item_votes",
      { headers: AUTH },
      e,
    );
    expect(count.status).toBe(200);
    expect(await count.json()).toMatchObject({ rows: 3, governments: 2, sample: [{ vote_id: 7 }] });

    for (const q of [
      "table=governments",
      "table=meeting_pages",
      "table=meetings&after=-1",
      "table=meetings&after=1.5",
      "table=meetings&limit=0",
      "table=meetings&limit=1001",
    ]) {
      const bad = await app.request(`/admin/export-v1/page?${q}`, { headers: AUTH }, e);
      expect(bad.status, q).toBe(400);
    }
    expect((await app.request("/admin/export-v1/count?table=x", { headers: AUTH }, e)).status).toBe(
      400,
    );
    expect((await app.request("/admin/export-v1/page?table=meetings", {}, e)).status).toBe(401);
    expect((await app.request("/admin/export-v1/count?table=meetings", {}, e)).status).toBe(401);
  });

  it("serves the nightly change-check fingerprint, aggregates only, behind the admin key", async () => {
    const seen: string[] = [];
    const db = {
      prepare: (sql: string) => {
        seen.push(sql);
        return { first: () => Promise.resolve({ n: 4, latest: "2026-12-01T00:00:00Z" }) };
      },
    } as unknown as D1Database;
    const e = { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: {} as R2Bucket };
    const res = await app.request("/admin/export-nightly/fingerprint", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      directory: { governments: { rows: 4, latest: "2026-12-01T00:00:00Z" } },
      meetings: { takedowns: { rows: 4 } },
      finance: { src_census_finance: { rows: 4 } },
    });
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.every((q) => q.startsWith("SELECT "))).toBe(true);
    expect((await app.request("/admin/export-nightly/fingerprint", {}, e)).status).toBe(401);
  });

  it("answers 422 naming the row when a stored row may not be exported", async () => {
    const db = {
      prepare: () => ({
        bind: () => ({
          all: () =>
            Promise.resolve({
              results: [{ meeting_id: 9, government_id: "1", agenda_url: "mailto:x@example.gov" }],
            }),
        }),
      }),
    } as unknown as D1Database;
    const e = { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: {} as R2Bucket };
    const res = await app.request("/admin/export-v1/page?table=meetings", { headers: AUTH }, e);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("meetings 9");
  });

  it("refuses a dissolution without its source", async () => {
    const { env: e } = env();
    const res = await app.request(
      "/admin/governments/dissolve",
      post("", {
        ran_by: "https://claude.ai/code/session_redacted03",
        items: [{ government_id: "1", successor_name: "City of X", effective_date: "2024" }],
      }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ max_items: 50 });
  });

  it("lists the research queue", async () => {
    const { env: e } = env();
    const res = await app.request("/admin/websites/research-queue?limit=5", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });

  it("lists named governments for a replay (directory pre-pass), and refuses bad ids", async () => {
    const { env: e } = env();
    const ok = await app.request(
      "/admin/websites/research-queue?ids=100001,100002&before=2026-12-09T00:25:00Z",
      { headers: AUTH },
      e,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ items: [] });
    const bad = await app.request("/admin/websites/research-queue?ids=1,x;2", { headers: AUTH }, e);
    expect(bad.status).toBe(400);
    const badTime = await app.request(
      "/admin/websites/research-queue?ids=1&before=yesterday",
      { headers: AUTH },
      e,
    );
    expect(badTime.status).toBe(400);
    const many = Array.from({ length: 91 }, (_, i) => String(i + 1)).join(",");
    const tooMany = await app.request(
      `/admin/websites/research-queue?ids=${many}`,
      { headers: AUTH },
      e,
    );
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json()).toMatchObject({ max_items: 90 });
  });

  it("refuses an upload that is not a directory source", async () => {
    const { env: e } = env();
    const res = await app.request(
      "/admin/sources/upload?source=cisa_dotgov&source_url=https://x.org/&filename=a.html",
      { method: "POST", headers: AUTH, body: "<html></html>" },
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("directory_");
  });

  it("refuses directory rows without a website", async () => {
    const { env: e } = env();
    const res = await app.request(
      "/admin/directories/load",
      post("", { snapshot_id: 1, rows: [{ name: "A Township", county: "Kent" }] }),
      e,
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("website");
  });
});
