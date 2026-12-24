import { describe, expect, it } from "vitest";
import {
  MAX_ESSENTIALS_QUEUE,
  MAX_HELD_LOCATIONS,
  MAX_HOST_LOCATIONS,
  MAX_ESSENTIALS_RESEARCH,
  MAX_BLOCKED_LIST,
  MAX_ESSENTIALS_RESEARCH_QUEUE,
  MAX_RECRAWL_GOVERNMENTS,
  MAX_STALE_GOVERNMENTS,
  MAX_STANDARD_QUEUE,
  MAX_STANDARD_REPORTS,
  MAX_VERIFY_QUEUE,
  STANDARD_CHECK_VERSION,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in that records the SQL it was asked to run and returns no rows. */
function env() {
  const sql: { text: string; binds: unknown[] }[] = [];
  const stmt = (text: string) => ({
    bind: (...binds: unknown[]) => {
      sql.push({ text, binds });
      return {
        all: () => Promise.resolve({ results: [] }),
        first: () => Promise.resolve(null),
        run: () => Promise.resolve({ meta: { changes: 0 } }),
      };
    },
  });
  const db = { prepare: stmt, batch: () => Promise.resolve([]) } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql };
}

describe("GET /admin/essentials/queue", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/essentials/queue", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("caps the page size and checks the state", async () => {
    const e = env();
    const res = await app.request(
      "/admin/essentials/queue?limit=5000&state=oh",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(e.sql[0]!.binds).toEqual(["OH", MAX_ESSENTIALS_QUEUE, 0]);
    const bad = await app.request("/admin/essentials/queue?state=Ohio", { headers: AUTH }, e.env);
    expect(bad.status).toBe(400);
  });
});

describe("GET /admin/essentials/queue?retry=partial", () => {
  it("is accepted and still capped", async () => {
    const e = env();
    const res = await app.request(
      "/admin/essentials/queue?retry=partial&limit=9999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(e.sql[0]!.text).toContain("site_access NOT IN ('partial', 'unreachable')");
    expect(e.sql[0]!.binds).toEqual([null, MAX_ESSENTIALS_QUEUE, 0]);
  });
});

describe("POST /admin/essentials/crawls", () => {
  it("refuses a malformed request", async () => {
    const res = await app.request(
      "/admin/essentials/crawls",
      { method: "POST", headers: AUTH, body: JSON.stringify({ via: "container", reports: [] }) },
      env().env,
    );
    expect(res.status).toBe(400);
  });

  it("skips a report whose website is not current", async () => {
    const body = {
      via: "container",
      reports: [
        {
          government_id: "1",
          website_candidate_id: 11,
          site_access: "blocked_waf",
          crawled_at: "2026-10-14T05:00:00Z",
          pages: [],
          sitemap_urls: null,
        },
      ],
    };
    const res = await app.request(
      "/admin/essentials/crawls",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      env().env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ crawls: 0, stale: 1, locations: 0, absences: 0 });
  });
});

describe("GET /admin/essentials/verify-queue", () => {
  it("requires the admin key, checks state and category, caps the page size", async () => {
    expect((await app.request("/admin/essentials/verify-queue", {}, env().env)).status).toBe(401);
    const e = env();
    const res = await app.request(
      "/admin/essentials/verify-queue?limit=5000&state=oh&category=meetings",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    // The first page (offset 0); refused addresses are skipped page by page in core.
    expect(e.sql[0]!.binds).toEqual(["OH", "meetings", MAX_VERIFY_QUEUE, 0]);
    for (const bad of ["state=Ohio", "category=parking"])
      expect(
        (await app.request(`/admin/essentials/verify-queue?${bad}`, { headers: AUTH }, e.env))
          .status,
      ).toBe(400);
  });
});

describe("GET /admin/essentials/locations", () => {
  it("requires the admin key, checks host and verdict, caps the page size", async () => {
    expect(
      (await app.request("/admin/essentials/locations?host=legistar.com", {}, env().env)).status,
    ).toBe(401);
    const e = env();
    const res = await app.request(
      "/admin/essentials/locations?host=Legistar.com&verdict=confirmed&after_id=7&limit=9999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next: null });
    expect(e.sql[0]!.binds).toEqual([7, "legistar.com", "confirmed", MAX_HOST_LOCATIONS]);
    for (const bad of ["", "host=legistar", "host=a.com&verdict=found", "host=a.com&limit=0"])
      expect(
        (await app.request(`/admin/essentials/locations?${bad}`, { headers: AUTH }, e.env)).status,
      ).toBe(400);
  });
});

describe("POST /admin/essentials/verify", () => {
  const post = (body: unknown) =>
    app.request(
      "/admin/essentials/verify",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      env().env,
    );

  it("refuses a malformed request", async () => {
    expect((await post({ via: "container", reports: [] })).status).toBe(400);
    expect((await post({ via: "container", reports: [{ location_id: 1 }] })).status).toBe(400);
  });

  it("skips a report whose location is not pending on a current website", async () => {
    const res = await post({
      via: "container",
      reports: [
        {
          location_id: 7,
          access: "ok",
          fetched_at: "2026-10-14T05:00:00Z",
          status: 200,
          final_url: "https://union.gov/agendas",
          body: "<html></html>",
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      checked: 0,
      skipped: 1,
      confirmed: 0,
      rejected: 0,
      unreadable: 0,
      noAnswer: 0,
    });
  });
});

describe("GET /admin/essentials/stored-pages/:id", () => {
  const path = "/admin/essentials/stored-pages/";
  it("needs the admin key and a location id, and answers 404 for one it does not have", async () => {
    expect((await app.request(`${path}7`, {}, env().env)).status).toBe(401);
    expect((await app.request(`${path}x7`, { headers: AUTH }, env().env)).status).toBe(400);
    expect((await app.request(`${path}7`, { headers: AUTH }, env().env)).status).toBe(404);
  });
});

describe("POST /admin/essentials/requeue", () => {
  const post = (body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/essentials/requeue",
      { method: "POST", headers, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key and a valid request", async () => {
    expect(
      (await post({ reason: "x", location_ids: [1] }, { "Content-Type": "application/json" }))
        .status,
    ).toBe(401);
    expect((await post({ reason: "x", location_ids: [] })).status).toBe(400);
  });

  it("skips locations that are not judged on a current website", async () => {
    const res = await post({ reason: "vendor_rule", location_ids: [7, 8] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ requeued: 0, skipped: 2 });
  });
});

describe("POST /admin/essentials/recrawl", () => {
  /** env() plus a flow_runs insert that returns its id, as D1 does. */
  const post = (body: unknown, headers: Record<string, string> = AUTH) => {
    const e = env();
    const prepare = e.env.GAPMAP_DB.prepare.bind(e.env.GAPMAP_DB);
    e.env.GAPMAP_DB = {
      ...e.env.GAPMAP_DB,
      prepare: (text: string) => {
        const st = prepare(text);
        return {
          bind: (...binds: unknown[]) => {
            const b = st.bind(...binds);
            return text.includes("INSERT INTO flow_runs")
              ? { ...b, first: () => Promise.resolve({ id: 1 }) }
              : b;
          },
        };
      },
    } as unknown as D1Database;
    const res = app.request(
      "/admin/essentials/recrawl",
      { method: "POST", headers, body: JSON.stringify(body) },
      e.env,
    );
    return { res, sql: e.sql };
  };

  it("requires the admin key, a reason slug and 1–200 government ids", async () => {
    const ok = { reason: "scope-fix", government_ids: ["1"] };
    expect((await post(ok, { "Content-Type": "application/json" }).res).status).toBe(401);
    expect((await post({ ...ok, reason: "Bad Reason" }).res).status).toBe(400);
    expect((await post({ ...ok, government_ids: [] }).res).status).toBe(400);
    expect((await post({ ...ok, government_ids: [1] }).res).status).toBe(400);
    const many = Array.from({ length: MAX_RECRAWL_GOVERNMENTS + 1 }, (_, i) => String(i));
    expect((await post({ ...ok, government_ids: many }).res).status).toBe(400);
  });

  it("logs a government without a found website and supersedes nothing", async () => {
    const { res, sql } = post({ reason: "scope-fix", government_ids: ["7", "7"] });
    expect((await res).status).toBe(200);
    expect(await (await res).json()).toEqual({
      requested: 0,
      already_requested: 0,
      not_crawled: 0,
      no_website: 1,
      superseded_absences: 0,
    });
    expect(sql.some((t) => t.text.includes("UPDATE essential_absences"))).toBe(false);
  });
});

describe("GET /admin/essentials/queue?retry=recrawl", () => {
  it("serves the open re-crawl requests, capped", async () => {
    const e = env();
    const res = await app.request(
      "/admin/essentials/queue?retry=recrawl&limit=9999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(e.sql[0]!.text).toContain("f.flow = 'essentials_recrawl'");
    expect(e.sql[0]!.binds).toEqual([null, MAX_ESSENTIALS_QUEUE, 0]);
  });
});

describe("POST /admin/essentials/reject", () => {
  const post = (body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/essentials/reject",
      { method: "POST", headers, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key and a valid request, and skips unknown locations", async () => {
    expect(
      (await post({ reason: "x", location_ids: [1] }, { "Content-Type": "application/json" }))
        .status,
    ).toBe(401);
    expect((await post({ reason: "Bad Reason", location_ids: [1] })).status).toBe(400);
    const res = await post({ reason: "audit_wrong", location_ids: [7] });
    expect(await res.json()).toEqual({ rejected: 0, skipped: 1 });
  });
});

describe("GET /admin/essentials/owner-portals", () => {
  it("lists read-only, paged, behind the admin key", async () => {
    const get = (query: string, e = env(), headers: Record<string, string> = AUTH) =>
      app.request(`/admin/essentials/owner-portals${query}`, { headers }, e.env);
    expect((await get("", env(), {})).status).toBe(401);
    expect((await get("?after=x'")).status).toBe(400);
    const e = env();
    const res = await get("?after=106742", e);
    expect(await res.json()).toEqual({ locations: [], sites: 0, next: null });
    expect(e.sql[0]!.text).toMatch(/^\s*SELECT/);
    expect(e.sql[0]!.binds).toEqual(["106742"]);
  });
});

describe("GET /admin/essentials/held and POST /admin/essentials/release", () => {
  it("lists held locations read-only, paged, behind the admin key", async () => {
    expect((await app.request("/admin/essentials/held", {}, env().env)).status).toBe(401);
    expect(
      (await app.request("/admin/essentials/held?after_id=-1", { headers: AUTH }, env().env))
        .status,
    ).toBe(400);
    expect(
      (await app.request("/admin/essentials/held?limit=x", { headers: AUTH }, env().env)).status,
    ).toBe(400);
    const e = env();
    const res = await app.request(
      "/admin/essentials/held?after_id=5&limit=9999",
      { headers: AUTH },
      e.env,
    );
    expect(await res.json()).toEqual({ items: [], next: null });
    expect(e.sql[0]!.text).toMatch(/^\s*SELECT/);
    expect(e.sql[0]!.text).toContain("other_government");
    expect(e.sql[0]!.binds).toEqual([5, MAX_HELD_LOCATIONS]);
  });

  it("releases only with the admin key and a valid request", async () => {
    const post = (body: unknown, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/essentials/release",
        { method: "POST", headers, body: JSON.stringify(body) },
        env().env,
      );
    expect(
      (await post({ reason: "x", location_ids: [1] }, { "Content-Type": "application/json" }))
        .status,
    ).toBe(401);
    expect((await post({ reason: "x", location_ids: [] })).status).toBe(400);
    const res = await post({ reason: "hand_check", location_ids: [7, 7] });
    expect(await res.json()).toEqual({ released: 0, skipped: 1 });
  });
});

describe("GET /admin/essentials/status", () => {
  it("requires the admin key and returns the scoreboard shape", async () => {
    expect((await app.request("/admin/essentials/status", {}, env().env)).status).toBe(401);
    const res = await app.request("/admin/essentials/status", { headers: AUTH }, env().env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      sites: { total: 0, crawled: 0, population: 0 },
      cells: [],
      crawls: [],
      locations: [],
    });
  });
});

describe("POST /admin/essentials/rejudge-walled", () => {
  const post = (body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/essentials/rejudge-walled",
      { method: "POST", headers, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key and a reason, and reports nothing to do on an empty database", async () => {
    expect((await post({ reason: "x" }, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({ reason: "Bad Reason" })).status).toBe(400);
    expect((await post({ reason: "ok", after_id: "1" })).status).toBe(400);
    const res = await post({ reason: "vendor_wall_rule" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ confirmed: 0, skipped: 0, next: null });
  });
});

describe("GET /admin/essentials/blocked", () => {
  it("requires the admin key, a known category, a USPS state, and caps the page", async () => {
    expect(
      (await app.request("/admin/essentials/blocked?category=meetings", {}, env().env)).status,
    ).toBe(401);
    const e = env();
    const res = await app.request(
      "/admin/essentials/blocked?category=meetings&state=oh&limit=9999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(e.sql[0]!.binds).toEqual(["meetings", "OH", MAX_BLOCKED_LIST, 0]);
    for (const q of ["", "category=parks", "category=meetings&state=Ohio"]) {
      const bad = await app.request(`/admin/essentials/blocked?${q}`, { headers: AUTH }, e.env);
      expect(bad.status).toBe(400);
    }
  });
});

describe("GET /admin/essentials/research-queue", () => {
  it("requires the admin key, caps the page and checks state and category", async () => {
    expect((await app.request("/admin/essentials/research-queue", {}, env().env)).status).toBe(401);
    const e = env();
    const res = await app.request(
      "/admin/essentials/research-queue?limit=9999&state=oh&category=budget_finance",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(e.sql[0]!.binds).toEqual(["OH", "budget_finance", MAX_ESSENTIALS_RESEARCH_QUEUE, 0]);
    for (const q of ["state=Ohio", "category=parks"]) {
      const bad = await app.request(
        `/admin/essentials/research-queue?${q}`,
        { headers: AUTH },
        e.env,
      );
      expect(bad.status).toBe(400);
    }
  });
});

describe("POST /admin/essentials/research", () => {
  const body = {
    session: "https://claude.ai/code/session_redacted05",
    none: [
      {
        government_id: "1",
        website_candidate_id: 11,
        category: "budget_finance",
        queries: ["site:union.gov budget"],
        note: "no budget page",
      },
    ],
  };

  it("requires the admin key and refuses a malformed file", async () => {
    const post = (b: string, headers: Record<string, string> = AUTH) =>
      app.request("/admin/essentials/research", { method: "POST", headers, body: b }, env().env);
    expect((await post(JSON.stringify(body), { "Content-Type": "application/json" })).status).toBe(
      401,
    );
    expect((await post("{not json")).status).toBe(400);
    const res = await post(JSON.stringify({ ...body, none: [{ ...body.none[0], queries: [] }] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/queries/) as unknown,
      max_items: MAX_ESSENTIALS_RESEARCH,
    });
  });

  it("stores the file raw and logs a government it does not know", async () => {
    const e = env();
    const puts: string[] = [];
    const sql: string[] = [];
    const stmt = (text: string) => ({
      bind: () => ({
        all: () => Promise.resolve({ results: [] }),
        // The duplicate check finds nothing; the snapshot insert returns its id.
        first: () =>
          Promise.resolve(text.includes("INSERT INTO source_snapshots") ? { id: 7 } : null),
      }),
    });
    e.env.GAPMAP_DB = {
      prepare: (text: string) => {
        sql.push(text);
        return stmt(text);
      },
      batch: () => Promise.resolve([]),
    } as unknown as D1Database;
    e.env.SOURCES = {
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const raw = JSON.stringify(body);
    const res = await app.request(
      "/admin/essentials/research",
      { method: "POST", headers: AUTH, body: raw },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      snapshotId: 7,
      duplicate: false,
      counts: { unknown_government: 1, absent: 0 },
    });
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatch(/^sources\/essentials_research\//);
    expect(sql.some((t) => t.includes("INSERT INTO essential_absences"))).toBe(false);
  });
});

describe("POST /admin/essentials/county-elections", () => {
  const post = (body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/essentials/county-elections",
      { method: "POST", headers, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key, a reason and a string cursor; nothing to propose on an empty database", async () => {
    expect((await post({ reason: "x" }, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({ reason: "Bad Reason" })).status).toBe(400);
    expect((await post({ reason: "ok", after_id: 12 })).status).toBe(400);
    expect((await post({ reason: "ok", limit: "5" })).status).toBe(400);
    const res = await post({ reason: "county-elections" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ proposed: 0, skipped: 0, next: null });
  });
});

describe("POST /admin/essentials/redetect", () => {
  const post = (body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/essentials/redetect",
      { method: "POST", headers, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key, a reason, a string cursor and a boolean dry_run", async () => {
    expect((await post({ reason: "x" }, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({})).status).toBe(400);
    expect((await post({ reason: "Bad Reason" })).status).toBe(400);
    expect((await post({ reason: "ok", after_id: 12 })).status).toBe(400);
    expect((await post({ reason: "ok", limit: "5" })).status).toBe(400);
    expect((await post({ reason: "ok", dry_run: "yes" })).status).toBe(400);
  });

  it("finds nothing to redetect on an empty database", async () => {
    const res = await post({ reason: "round2", dry_run: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      checked: 0,
      proposed: 0,
      exhausted: 0,
      no_pages: 0,
      proposals: [],
      next: null,
    });
  });
});

describe("POST /admin/essentials/stale", () => {
  const post = (body: unknown, headers: Record<string, string> = AUTH) => {
    const e = env();
    const res = app.request(
      "/admin/essentials/stale",
      { method: "POST", headers, body: JSON.stringify(body) },
      e.env,
    );
    return { res, sql: e.sql };
  };

  it("requires the admin key, a reason slug and a limit in range", async () => {
    const ok = { reason: "takeover-audit" };
    expect((await post(ok, { "Content-Type": "application/json" }).res).status).toBe(401);
    expect((await post({ reason: "Bad Reason" }).res).status).toBe(400);
    expect((await post({ ...ok, limit: 0 }).res).status).toBe(400);
    expect((await post({ ...ok, limit: MAX_STALE_GOVERNMENTS + 1 }).res).status).toBe(400);
  });

  it("sweeps one page and reports nothing to do on an empty table", async () => {
    const { res, sql } = post({ reason: "takeover-audit", limit: 50 });
    expect((await res).status).toBe(200);
    expect(await (await res).json()).toEqual({
      stale_governments: 0,
      stale_cells: 0,
      stale_found: 0,
      restored_governments: 0,
      more: false,
    });
    // Both reads are bounded by the limit, and lane A's table is only read.
    expect(sql.map((q) => q.binds)).toEqual([[50], [50]]);
    expect(sql.every((q) => !/(UPDATE|INSERT INTO) government_websites/.test(q.text))).toBe(true);
  });
});

describe("GET /admin/essentials/standard-queue", () => {
  it("requires the admin key, caps the page, checks the state and the cursor", async () => {
    expect((await app.request("/admin/essentials/standard-queue", {}, env().env)).status).toBe(401);
    const e = env();
    const res = await app.request(
      "/admin/essentials/standard-queue?limit=9999&state=oh&after=39001",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next: null });
    expect(e.sql[0]!.binds).toEqual(["OH", "39001", MAX_STANDARD_QUEUE]);
    for (const q of ["state=Ohio", "after=1;drop"]) {
      const bad = await app.request(
        `/admin/essentials/standard-queue?${q}`,
        { headers: AUTH },
        e.env,
      );
      expect(bad.status).toBe(400);
    }
  });
});

describe("POST /admin/essentials/standard-check", () => {
  const body = {
    version: STANDARD_CHECK_VERSION,
    via: "container",
    reports: [
      {
        government_id: "1",
        website_candidate_id: 11,
        checked_at: "2026-12-09T12:00:00Z",
        outcome: "unreachable",
        categories: [{ category: "budget_finance" }],
      },
    ],
  };

  it("requires the admin key and refuses a malformed report", async () => {
    const post = (b: string, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/essentials/standard-check",
        { method: "POST", headers, body: b },
        env().env,
      );
    expect((await post(JSON.stringify(body), { "Content-Type": "application/json" })).status).toBe(
      401,
    );
    expect((await post("{not json")).status).toBe(400);
    const res = await post(JSON.stringify({ ...body, version: "standard-v0" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ max_reports: MAX_STANDARD_REPORTS });
  });

  it("stores the report raw and logs a government it does not know", async () => {
    const e = env();
    const puts: string[] = [];
    const batches: number[] = [];
    e.env.GAPMAP_DB = {
      prepare: (text: string) => ({
        bind: () => ({
          all: () => Promise.resolve({ results: [] }),
          first: () =>
            Promise.resolve(text.includes("INSERT INTO source_snapshots") ? { id: 7 } : null),
        }),
      }),
      batch: (list: unknown[]) => {
        batches.push(list.length);
        return Promise.resolve([]);
      },
    } as unknown as D1Database;
    e.env.SOURCES = {
      put: (key: string) => {
        puts.push(key);
        return Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const res = await app.request(
      "/admin/essentials/standard-check",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ snapshotId: 7, counts: { unknown_government: 1 } });
    expect(puts[0]).toMatch(
      /^sources\/essentials_standard_check\/\d{4}-\d\d-\d\d\/[0-9a-f]{16}\.json$/,
    );
  });
});
