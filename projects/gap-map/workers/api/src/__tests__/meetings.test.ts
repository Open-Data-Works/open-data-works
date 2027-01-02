import { describe, expect, it } from "vitest";
import {
  MAX_MEETING_RESHAPE_PAGE,
  MAX_MEETING_SOURCES_PAGE,
  MEETING_PLATFORMS,
  MEETING_REFRESH_PAGE,
  MEETINGS_DOC_TEXT_FLOW,
  MEETINGS_LINK_CHECK_FLOW,
  PAGE_EXTRACTOR_VERSION,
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
        first: () => Promise.resolve(text.includes("INSERT INTO flow_runs") ? { id: 1 } : null),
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

describe("GET /admin/meetings/sources", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/meetings/sources", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("caps the page and checks the platform", async () => {
    const e = env();
    const res = await app.request(
      "/admin/meetings/sources?platform=legistar&limit=99999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next_offset: null });
    expect(e.sql[0]!.binds).toEqual(["legistar", null, MAX_MEETING_SOURCES_PAGE, 0]);
    const bad = await app.request(
      "/admin/meetings/sources?platform=boarddocs",
      { headers: AUTH },
      e.env,
    );
    expect(bad.status).toBe(400);
  });
});

describe("GET /admin/meetings/sources: state and offset", () => {
  it("passes the state and offset, and refuses bad ones", async () => {
    const e = env();
    const ok = await app.request(
      "/admin/meetings/sources?state=co&offset=500&limit=10",
      { headers: AUTH },
      e.env,
    );
    expect(ok.status).toBe(200);
    expect(e.sql[0]!.text).toContain("g.state = ?2");
    expect(e.sql[0]!.binds).toEqual([null, "CO", 10, 500]);
    for (const q of ["state=Colorado", "state=C1", "offset=-1", "offset=1e3", "offset=x"]) {
      const bad = await app.request(`/admin/meetings/sources?${q}`, { headers: AUTH }, e.env);
      expect(bad.status, q).toBe(400);
    }
  });
});

describe("POST /admin/meetings/sources/refresh", () => {
  it("pages from after_id and refuses non-integers", async () => {
    const e = env();
    const res = await app.request(
      "/admin/meetings/sources/refresh",
      { method: "POST", headers: AUTH, body: JSON.stringify({ after_id: 7, limit: 10 }) },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      scanned: 0,
      changed: 0,
      noTenant: 0,
      unchecked: 0,
      offSite: 0,
      shared: 0,
      held: 0,
      holds: [],
      nextAfterId: null,
    });
    expect(e.sql[0]!.binds).toEqual([7, 10]);
    const deflt = env();
    await app.request(
      "/admin/meetings/sources/refresh",
      { method: "POST", headers: AUTH, body: JSON.stringify({ after_id: 7, limit: 500 }) },
      deflt.env,
    );
    // A 500-location page failed in production: the page is capped at MEETING_REFRESH_PAGE.
    expect(deflt.sql[0]!.binds).toEqual([7, MEETING_REFRESH_PAGE]);
    const bad = await app.request(
      "/admin/meetings/sources/refresh",
      { method: "POST", headers: AUTH, body: JSON.stringify({ after_id: "x" }) },
      e.env,
    );
    expect(bad.status).toBe(400);
  });

  it("reads only locations confirmed since `since`, and refuses one that is not a timestamp", async () => {
    const e = env();
    const res = await app.request(
      "/admin/meetings/sources/refresh",
      {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ after_id: 0, since: "2026-12-21T08:20:22.000Z" }),
      },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(e.sql[0]!.text).toContain("el.verified_at >= ?");
    expect(e.sql[0]!.binds).toEqual([0, "2026-12-21T08:20:22.000Z", MEETING_REFRESH_PAGE]);
    const bad = await app.request(
      "/admin/meetings/sources/refresh",
      { method: "POST", headers: AUTH, body: JSON.stringify({ since: "last week" }) },
      e.env,
    );
    expect(bad.status).toBe(400);
  });
});

describe("POST /admin/meetings/responses", () => {
  it("refuses a malformed body or an unknown source with 400", async () => {
    const e = env();
    const post = (body: unknown) =>
      app.request(
        "/admin/meetings/responses",
        { method: "POST", headers: AUTH, body: JSON.stringify(body) },
        e.env,
      );
    expect((await post({ url: "https://x" })).status).toBe(400);
    const unknown = await post({
      meeting_source_id: 5,
      url: "https://webapi.legistar.com/v1/x/events",
      body: "[]",
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown meeting_source_id 5" });
    const failure = await post({ meeting_source_id: 5, url: "https://x", failure: "http_404" });
    expect(failure.status).toBe(400);
  });
});

describe("POST /admin/meetings/responses: R2's transient internal error", () => {
  const internal = () =>
    new Error("put: We encountered an internal error. Please try again. (10001)");

  /** env() whose D1 knows source 5 (Legistar client "denver") and whose R2 put fails `fails` times. */
  function r2Env(fails: Error[]) {
    const e = env();
    const puts: string[] = [];
    e.env.SOURCES = {
      put: (k: string) => {
        puts.push(k);
        const err = fails.shift();
        return err ? Promise.reject(err) : Promise.resolve(null);
      },
    } as unknown as R2Bucket;
    const prepare = e.env.GAPMAP_DB.prepare.bind(e.env.GAPMAP_DB);
    e.env.GAPMAP_DB = {
      ...e.env.GAPMAP_DB,
      prepare: (text: string) => {
        const s = prepare(text);
        const row = text.includes("FROM meeting_sources WHERE id")
          ? { id: 5, government_id: 1, platform: "legistar", tenant: "denver", status: "active" }
          : text.includes("RETURNING id")
            ? { id: 7 }
            : null;
        if (!row) return s;
        return {
          bind: (...b: unknown[]) => ({ ...s.bind(...b), first: () => Promise.resolve(row) }),
        };
      },
    } as unknown as D1Database;
    const post = () =>
      app.request(
        "/admin/meetings/responses",
        {
          method: "POST",
          headers: AUTH,
          body: JSON.stringify({
            meeting_source_id: 5,
            url: "https://webapi.legistar.com/v1/denver/events",
            content_type: "application/json",
            body: "[]",
          }),
        },
        e.env,
      );
    return { e, puts, post };
  }

  it("retries the put once and answers normally when the retry lands", async () => {
    const { e, puts, post } = r2Env([internal()]);
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ outcome: "loaded", snapshotId: 7 });
    expect(puts).toHaveLength(2);
    expect(puts[0]).toBe(puts[1]);
    // The snapshot was registered once, after the put that landed.
    expect(e.sql.filter((q) => q.text.includes("INSERT INTO source_snapshots"))).toHaveLength(1);
  });

  it("answers a clean 503 r2_transient after the second failure, with nothing registered", async () => {
    const { e, puts, post } = r2Env([internal(), internal()]);
    const res = await post();
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("30");
    expect(await res.json()).toEqual({
      error: "storage is briefly unavailable; try again",
      error_kind: "r2_transient",
    });
    expect(puts).toHaveLength(2);
    expect(e.sql.some((q) => q.text.includes("INSERT INTO source_snapshots"))).toBe(false);
  });

  it("still answers any other R2 error with a 500", async () => {
    const { post } = r2Env([new Error("put: Unauthorized (10002)")]);
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
  });
});

describe("POST /admin/meetings/complete", () => {
  it("requires the admin key, and refuses a malformed body or an unknown source with 400", async () => {
    const e = env();
    const post = (body: unknown, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/meetings/complete",
        { method: "POST", headers, body: JSON.stringify(body) },
        e.env,
      );
    const ok = {
      meeting_source_id: 5,
      since: "2025-12-01",
      until: null,
      loaded_from: "2026-11-27T10:00:00.000Z",
      loaded_through: "2026-11-27T10:00:00.000Z",
      listed_ids: ["1"],
      snapshot_id: 9,
    };
    expect((await post(ok, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({ ...ok, snapshot_id: "9" })).status).toBe(400);
    expect((await post({ ...ok, lookup: [{ id: "1", status: 404 }] })).status).toBe(400);
    const unknown = await post(ok);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown meeting_source_id 5" });
    // Nothing was written: the only statement read the source.
    expect(e.sql.map((s) => s.text.trim().split(/\s+/)[0])).toEqual(["SELECT"]);
  });
});

describe("POST /admin/meetings/platform-refusal", () => {
  it("needs the admin key and a proper body, and writes one flow_runs row and nothing else", async () => {
    const e = env();
    const post = (body: unknown, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/meetings/platform-refusal",
        { method: "POST", headers, body: JSON.stringify(body) },
        e.env,
      );
    const ok = {
      platform: "legistar",
      script: "meetings-load.mjs",
      refusals: [{ tenant: "a", reason: "wall_403" }],
    };
    expect((await post(ok, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({ ...ok, refusals: [] })).status).toBe(400);
    expect(e.sql).toEqual([]);
    await post(ok);
    expect(e.sql.map((s) => s.text.trim().split(/\s+/).slice(0, 3).join(" "))).toEqual([
      "INSERT INTO flow_runs",
    ]);
  });
});

describe("POST /admin/meetings/platform-reopen", () => {
  it("needs the admin key and a reason, and writes nothing when the platform is open", async () => {
    const e = env();
    const post = (body: unknown, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/meetings/platform-reopen",
        { method: "POST", headers, body: JSON.stringify(body) },
        e.env,
      );
    const ok = { platform: "legistar", reason: "The principal has the vendor's permission" };
    expect((await post(ok, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({ platform: "legistar" })).status).toBe(400);
    expect(e.sql).toEqual([]);
    expect(await (await post(ok)).json()).toEqual({ reopened: false });
    for (const s of e.sql) expect(s.text.trim()).toMatch(/^SELECT/);
  });
});

describe("the clients of a shared host that refused us", () => {
  it("are read with the admin key", async () => {
    const e = env();
    const get = (headers: Record<string, string>) =>
      app.request("/admin/meetings/client-refusals", { headers }, e.env);
    expect((await get({})).status).toBe(401);
    expect(await (await get(AUTH)).json()).toEqual({ closed: [], clients: [], again: [] });
    for (const s of e.sql) expect(s.text.trim()).toMatch(/^SELECT/);
  });

  it("are written down one at a time, as one flow_runs row", async () => {
    const e = env();
    const post = (body: unknown, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/meetings/client-refusal",
        { method: "POST", headers, body: JSON.stringify(body) },
        e.env,
      );
    const ok = { platform: "legistar", client: "a", reason: "wall_403", script: "x.mjs" };
    expect((await post(ok, { "Content-Type": "application/json" })).status).toBe(401);
    expect((await post({ ...ok, platform: "civicclerk" })).status).toBe(400);
    expect(e.sql).toEqual([]);
    expect(await (await post(ok)).json()).toEqual({ recorded: true });
    expect(e.sql.map((s) => s.text.trim().split(/\s+/).slice(0, 3).join(" "))).toEqual([
      "INSERT INTO flow_runs",
    ]);
    expect(e.sql[0]!.binds).toContain("legistar:a");
  });
});

describe("GET /admin/meetings/due and /busy", () => {
  it("requires the admin key, refuses a bad query, and only reads", async () => {
    const e = env();
    const get = (path: string, headers: Record<string, string> = AUTH) =>
      app.request(`/admin/meetings/${path}`, { headers }, e.env);
    expect((await get("due", {})).status).toBe(401);
    expect((await get("due?platform=x")).status).toBe(400);
    expect((await get("due?after_id=-1")).status).toBe(400);
    expect(await (await get("due?platform=legistar")).json()).toEqual({
      items: [],
      next_after_id: null,
    });
    expect((await get("late?platform=x")).status).toBe(400);
    expect(await (await get("late")).json()).toEqual({ sources: 0, late: 0, held: 0 });
    expect(await (await get("busy")).json()).toMatchObject({ busy: false });
    for (const s of e.sql) expect(s.text.trim()).toMatch(/^(SELECT|WITH)/);
  });
});

describe("GET /admin/meetings/status", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/meetings/status", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("answers with every platform and only reads", async () => {
    const e = env();
    const res = await app.request("/admin/meetings/status", { headers: AUTH }, e.env);
    expect(res.status).toBe(200);
    const body: { platforms: { platform: string }[]; checks: unknown[] } = await res.json();
    expect(body.platforms.map((p) => p.platform)).toEqual([...MEETING_PLATFORMS]);
    expect(body.checks).toEqual([]);
    for (const s of e.sql) expect(s.text.trim()).toMatch(/^SELECT/);
  });
});

describe("POST /admin/meetings/checks", () => {
  const post = (e: Env, body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/meetings/checks",
      { method: "POST", headers, body: JSON.stringify(body) },
      e,
    );

  it("requires the admin key and refuses a bad body", async () => {
    expect((await post(env().env, {}, { "Content-Type": "application/json" })).status).toBe(401);
    const bad = await post(env().env, { sample: "s", checks: [] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "checks must be a non-empty array" });
  });

  it("answers 400 naming targets that do not exist", async () => {
    const e = env();
    const res = await post(e.env, {
      sample: "trial",
      checked_by: "session_x",
      checks: [{ meeting_id: 4, checked_url: "https://x.gov/m", verdict: "correct" }],
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unknown meeting 4" });
    expect(e.sql[0]!.text).toContain("FROM meetings WHERE id IN");
  });
});

describe("POST /admin/meetings/extract", () => {
  const post = (e: Env, body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/meetings/extract",
      { method: "POST", headers, body: JSON.stringify(body) },
      e,
    );

  it("requires the admin key and a state", async () => {
    expect(
      (await post(env().env, { state: "CO" }, { "Content-Type": "application/json" })).status,
    ).toBe(401);
    const bad = await post(env().env, { state: "Colorado" });
    expect(bad.status).toBe(400);
    expect((await post(env().env, { state: "CO", limit: 1000 })).status).toBe(400);
  });

  it("reads one state's own-site meetings locations from after_id", async () => {
    const e = env();
    const res = await post(e.env, { state: "co", after_id: 7, limit: 5, dry_run: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      state: "CO",
      dryRun: true,
      scanned: 0,
      locations: [],
      nextAfterId: null,
    });
    expect(e.sql[0]!.text).toContain("el.host_kind = 'own_site'");
    expect(e.sql[0]!.binds.slice(0, 3)).toEqual(["CO", 7, 5]);
  });
});

describe("POST /admin/meetings/reshape", () => {
  const post = (e: Env, body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/meetings/reshape",
      { method: "POST", headers, body: JSON.stringify(body) },
      e,
    );

  it("requires the admin key, a platform and sane paging", async () => {
    expect(
      (await post(env().env, { platform: "civicclerk" }, { "Content-Type": "application/json" }))
        .status,
    ).toBe(401);
    expect((await post(env().env, {})).status).toBe(400);
    expect((await post(env().env, { platform: "granicus" })).status).toBe(400);
    expect((await post(env().env, { platform: "escribe", after_id: -1 })).status).toBe(400);
    expect((await post(env().env, { platform: "escribe", limit: 0 })).status).toBe(400);
    expect((await post(env().env, { platform: "escribe", dry_run: "no" })).status).toBe(400);
    expect((await post(env().env, { platform: "escribe", field: "title" })).status).toBe(400);
    expect((await post(env().env, { platform: "escribe", field: "cancelled" })).status).toBe(200);
  });

  it("is a dry run unless told otherwise, and caps the page", async () => {
    const e = env();
    const res = await post(e.env, { platform: "escribe", after_id: 7, limit: 99999 });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      platform: "escribe",
      dryRun: true,
      scanned: 0,
      written: 0,
      nextAfterId: null,
    });
    expect(e.sql[0]!.binds).toEqual([7, MAX_MEETING_RESHAPE_PAGE, "meetings_escribe", "escribe"]);
  });
});

describe("GET /admin/meetings/extractions", () => {
  it("reads one state's rows from after_id and refuses bad input", async () => {
    const e = env();
    const res = await app.request(
      "/admin/meetings/extractions?state=co&after_id=12&limit=9999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
    expect(e.sql[0]!.binds).toEqual(["CO", 12, 500]);
    expect(e.sql[0]!.text).toContain(`'${PAGE_EXTRACTOR_VERSION}'`);
    for (const q of ["state=x", "state=CO&after_id=-1", "state=CO&version=DROP%20TABLE"]) {
      const bad = await app.request(`/admin/meetings/extractions?${q}`, { headers: AUTH }, e.env);
      expect(bad.status, q).toBe(400);
    }
  });
});

describe("POST /admin/meetings/link-checks", () => {
  const post = (e: Env, body: unknown, headers: Record<string, string> = AUTH) =>
    app.request(
      "/admin/meetings/link-checks",
      { method: "POST", headers, body: JSON.stringify(body) },
      e,
    );
  const check = {
    url: "https://t.gov/a.pdf",
    status: "dead",
    reason: "not_found",
    http_status: 404,
  };

  it("requires the admin key and refuses a bad body", async () => {
    expect(
      (await post(env().env, { checks: [check] }, { "Content-Type": "application/json" })).status,
    ).toBe(401);
    const bad = await post(env().env, { checks: [{ ...check, status: "fine" }] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({
      error: "checks[0].status must be one of live, dead, unknown",
    });
  });

  it("appends each check to flow_runs under the link-check flow", async () => {
    const e = env();
    const res = await post(e.env, { checks: [check] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ inserted: 0, byStatus: { live: 0, dead: 1, unknown: 0 } });
    expect(e.sql[0]!.text).toContain("INSERT INTO flow_runs");
    expect(e.sql[0]!.binds.slice(0, 4)).toEqual([
      MEETINGS_LINK_CHECK_FLOW,
      "https://t.gov/a.pdf",
      "dead",
      "not_found",
    ]);
  });
});

describe("PUT /admin/meetings/documents", () => {
  const put = (e: Env, body: BodyInit, url = "https://t.gov/a.pdf", auth = true) =>
    app.request(
      `/admin/meetings/documents?url=${encodeURIComponent(url)}`,
      {
        method: "PUT",
        headers: auth ? { Authorization: AUTH.Authorization } : {},
        body,
      },
      e,
    );

  it("requires the admin key and refuses what is not a PDF", async () => {
    expect((await put(env().env, "%PDF-1.4", undefined, false)).status).toBe(401);
    const html = await put(env().env, "<html></html>");
    expect(html.status).toBe(400);
    expect(await html.json()).toEqual({ error: "body must be a PDF or a Word file" });
    expect((await put(env().env, "%PDF-1.4", "ftp://t.gov/a.pdf")).status).toBe(400);
    const big = await app.request(
      "/admin/meetings/documents?url=https%3A%2F%2Ft.gov%2Fa.pdf",
      {
        method: "PUT",
        headers: { Authorization: AUTH.Authorization, "Content-Length": String(11 * 1024 * 1024) },
        body: "%PDF-1.4",
      },
      env().env,
    );
    expect(big.status).toBe(400);
  });

  it("stores a PDF in R2 and registers it", async () => {
    const e = env();
    const keys: string[] = [];
    e.env.SOURCES = {
      put: (k: string) => (keys.push(k), Promise.resolve(null)),
    } as unknown as R2Bucket;
    // The stand-in D1 answers no rows; the snapshot INSERT ... RETURNING answers its new id.
    const prepare = e.env.GAPMAP_DB.prepare.bind(e.env.GAPMAP_DB);
    e.env.GAPMAP_DB = {
      ...e.env.GAPMAP_DB,
      prepare: (text: string) => {
        const s = prepare(text);
        if (!text.includes("RETURNING id")) return s;
        return {
          bind: (...b: unknown[]) => ({ ...s.bind(...b), first: () => Promise.resolve({ id: 7 }) }),
        };
      },
    } as unknown as D1Database;
    const res = await put(e.env, "%PDF-1.4\n%%EOF", "https://t.gov/Agenda%202-3-25.pdf");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ snapshotId: 7, duplicate: false, bytes: 14 });
    expect(keys).toEqual([
      expect.stringMatching(
        /^sources\/meeting_pdfs\/\d{4}-\d\d-\d\d\/[0-9a-f]{12}-Agenda-2-3-25\.pdf$/,
      ),
    ]);
  });
});

describe("/admin/meetings/packet-minutes", () => {
  const ask = (e: Env, init?: RequestInit, query = "") =>
    app.request(`/admin/meetings/packet-minutes${query}`, { headers: AUTH, ...init }, e);

  it("requires the admin key, refuses a bad file or page, lists what was read", async () => {
    expect((await ask(env().env, { headers: {} })).status).toBe(401);
    const bad = await ask(env().env, { method: "POST", body: "{}" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "rules must be the sha256 of the rules file" });
    expect((await ask(env().env, undefined, "?after_id=x")).status).toBe(400);
    const ok = await ask(env().env, undefined, "?after_id=5&limit=10");
    expect(await ok.json()).toEqual({ items: [], nextAfterId: null });
  });
});

describe("POST /admin/meetings/doc-texts", () => {
  const post = (e: Env, body: unknown) =>
    app.request(
      "/admin/meetings/doc-texts",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e,
    );

  it("refuses a bad body, records a good one under the doc-text flow", async () => {
    const bad = await post(env().env, { texts: [{ url: "https://t.gov/a.pdf", status: "read" }] });
    expect(bad.status).toBe(400);
    const e = env();
    const ok = await post(e.env, {
      texts: [{ url: "https://t.gov/a.pdf", status: "not_read", reason: "blocked_robots" }],
    });
    expect(ok.status).toBe(200);
    expect(e.sql[0]!.text).toContain("INSERT INTO flow_runs");
    expect(e.sql[0]!.binds.slice(0, 4)).toEqual([
      MEETINGS_DOC_TEXT_FLOW,
      "https://t.gov/a.pdf",
      "not_read",
      "blocked_robots",
    ]);
  });

  it("refuses a snapshot that is no stored meeting document", async () => {
    const res = await post(env().env, {
      texts: [
        { url: "https://t.gov/a.pdf", status: "read", reason: "ok", snapshot_id: 4, text: "x" },
      ],
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "snapshot 4 is not a stored meeting document" });
  });
});

describe("GET /admin/meetings/extractions?with_links=1", () => {
  it("accepts with_links=1|0 only", async () => {
    const e = env();
    const ok = await app.request(
      "/admin/meetings/extractions?state=WI&with_links=1",
      { headers: AUTH },
      e.env,
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ items: [] });
    const bad = await app.request(
      "/admin/meetings/extractions?state=WI&with_links=yes",
      { headers: AUTH },
      e.env,
    );
    expect(bad.status).toBe(400);
  });
});

describe("GET /admin/meetings/extraction-links", () => {
  it("takes 1 to 90 row ids", async () => {
    const e = env();
    const get = (ids: string) =>
      app.request(`/admin/meetings/extraction-links?ids=${ids}`, { headers: AUTH }, e.env);
    const ok = await get("3,5");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ items: [] });
    for (const bad of ["", "0", "3,x", "3,", Array(91).fill("1").join(",")])
      expect((await get(bad)).status).toBe(400);
  });
});

describe("POST /admin/meetings/subpages", () => {
  it("needs the admin key and a whole visit", async () => {
    const e = env();
    const post = (body: unknown, headers: Record<string, string> = AUTH) =>
      app.request(
        "/admin/meetings/subpages",
        { method: "POST", headers, body: JSON.stringify(body) },
        e.env,
      );
    expect((await post({}, {})).status).toBe(401);
    expect((await post({ location_id: 1 })).status).toBe(400);
    const page = (url: string) => ({ url, html: "<p>x</p>" });
    const ok = await post({
      location_id: 999,
      fetched_at: "2026-12-23T10:00:00Z",
      pages: [page("https://t.gov/m"), page("https://t.gov/m/2026")],
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "stale_location", inserted: 0 });
  });
});

describe("GET /admin/meetings/undated-pages", () => {
  it("takes a state, an id to go on from and a limit", async () => {
    const e = env();
    const get = (q: string) =>
      app.request(`/admin/meetings/undated-pages?${q}`, { headers: AUTH }, e.env);
    const ok = await get("state=wi&after_id=7&limit=50");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ items: [] });
    for (const bad of ["", "state=XYZ", "state=WI&after_id=x", "state=WI&limit=-1"])
      expect((await get(bad)).status).toBe(400);
  });
});

describe("GET /admin/meetings/unchecked-links", () => {
  it("answers a page, refuses a mistyped place, and needs the key", async () => {
    const e = env();
    const get = (q: string, headers: Record<string, string> = AUTH) =>
      app.request(`/admin/meetings/unchecked-links${q}`, { headers }, e.env);
    for (const q of ["", "?gov=&id=0", "?gov=191750&id=12"]) {
      const ok = await get(q);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ links: [], asked: [], next: null });
    }
    for (const bad of ["?gov=a%20b&id=1", "?gov=1&id=x"]) expect((await get(bad)).status).toBe(400);
    expect((await get("", {})).status).toBe(401);
  });
});

describe("GET /admin/meetings/reread", () => {
  it("answers what is due, and needs the key", async () => {
    const e = env();
    const ok = await app.request("/admin/meetings/reread", { headers: AUTH }, e.env);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ due: 0, send: [], read: [] });
    expect((await app.request("/admin/meetings/reread", {}, e.env)).status).toBe(401);
  });
});
