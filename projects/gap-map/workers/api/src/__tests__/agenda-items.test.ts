import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AGENDA_BUSY_MINUTES,
  AGENDA_ITEMS_FLOW,
  AGENDA_ITEM_PLATFORMS,
  AGENDA_SNAPSHOT_SOURCES,
  MAX_AGENDA_MEETINGS_PAGE,
  MAX_AGENDA_SNAPSHOT_BYTES,
  MAX_CROSSCHECK_PAGE,
  MAX_REATTRIBUTE_PAGE,
  MAX_RESHAPE_PAGE,
  MAX_ROLLCALLS_PAGE,
  NAME_SCREEN_VERSION,
  SCREEN_MODE,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in that records the SQL it was asked to run and returns no rows. */
function env() {
  const sql: { text: string; binds: unknown[] }[] = [];
  const result = {
    all: () => Promise.resolve({ results: [] }),
    first: () => Promise.resolve(null),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  };
  const stmt = (text: string) => ({
    ...result,
    bind: (...binds: unknown[]) => {
      sql.push({ text, binds });
      return result;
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

describe("GET /admin/agenda-items/meetings", () => {
  it("requires the admin key", async () => {
    const res = await app.request(
      "/admin/agenda-items/meetings?since=2026-10-01&until=2026-12-31",
      {},
      env().env,
    );
    expect(res.status).toBe(401);
  });

  it("caps the page and passes the filters", async () => {
    const e = env();
    const res = await app.request(
      "/admin/agenda-items/meetings?since=2026-10-01&until=2026-12-31&platform=escribe&state=co&pending=1&after_id=7&limit=99999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next_after_id: null });
    expect(e.sql[0]!.binds).toEqual([
      AGENDA_ITEMS_FLOW,
      "2026-10-01",
      "2026-12-31",
      "CO",
      7,
      1,
      MAX_AGENDA_MEETINGS_PAGE,
      "escribe",
    ]);
  });

  it("passes the parser, the size limit and without_items", async () => {
    const e = env();
    const res = await app.request(
      "/admin/agenda-items/meetings?since=2026-10-01&until=2026-12-31&platform=agendacenter&pending=1&parser=agenda-pdf%2F2026-12-23.2&max_population=9999&without_items=1",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(e.sql[0]!.binds.slice(7)).toEqual([
      "agendacenter",
      "agenda-pdf/2026-12-23.2",
      expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      9999,
    ]);
    expect(e.sql[0]!.text).toMatch(/superseded_at IS NULL/);
  });

  it("passes never_asked", async () => {
    const e = env();
    const res = await app.request(
      "/admin/agenda-items/meetings?since=2026-01-01&until=2026-11-11&platform=civicclerk&never_asked=1",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(e.sql[0]!.text).toMatch(/agenda_url IS NOT NULL AND s\.status = .active./);
  });

  it.each([
    "",
    "since=2026-10-01",
    "since=2026-12-31&until=2026-10-01",
    "since=2026-10-01&until=2026-12-31&platform=civicplus",
    "since=2026-10-01&until=2026-12-31&state=Colorado",
    "since=2026-10-01&until=2026-12-31&pending=yes",
    "since=2026-10-01&until=2026-12-31&after_id=-1",
    "since=2026-10-01&until=2026-12-31&pending=1&parser=ai:x",
    "since=2026-10-01&until=2026-12-31&parser=agenda-pdf/2026-12-23.2",
    "since=2026-10-01&until=2026-12-31&max_population=0",
    "since=2026-10-01&until=2026-12-31&without_items=yes",
    "since=2026-10-01&until=2026-12-31&never_asked=yes",
  ])("refuses %s", async (q) => {
    const res = await app.request(
      `/admin/agenda-items/meetings?${q}`,
      { headers: AUTH },
      env().env,
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /admin/agenda-items/meetings in slices of ids", () => {
  const get = (q: string, e = env()) =>
    app.request(
      `/admin/agenda-items/meetings?since=2026-10-01&until=2026-12-31&${q}`,
      { headers: AUTH },
      e.env,
    );
  /** The stand-in, with a last meeting id. */
  const withLastId = (id: number | null) => {
    const e = env();
    const prepare = e.env.GAPMAP_DB.prepare.bind(e.env.GAPMAP_DB);
    e.env.GAPMAP_DB.prepare = ((text: string) =>
      /MAX\(id\)/.test(text)
        ? { first: () => Promise.resolve({ id }) }
        : prepare(text)) as unknown as D1Database["prepare"];
    return e;
  };

  it("an empty slice goes on to the next one until the last meeting id", async () => {
    const e = withLastId(120_000);
    const next = async (after: number) => {
      const res = await get(`span=50000&after_id=${after}`, e);
      return (await res.json<{ next_after_id: number | null }>()).next_after_id;
    };
    expect(await next(0)).toBe(50_000);
    expect(await next(50_000)).toBe(100_000);
    expect(await next(100_000)).toBeNull();
    expect(e.sql[0]!.binds.at(-1)).toBe(50_000);
    expect(await (await get("span=50000", withLastId(null))).json()).toMatchObject({
      next_after_id: null,
    });
  });

  it("backoff passes today", async () => {
    const e = env();
    await get("pending=1&backoff=1", e);
    expect(e.sql[0]!.binds.at(-1)).toBe(new Date().toISOString().slice(0, 10));
  });

  it.each(["span=0", "span=x", "backoff=yes"])("refuses %s", async (q) => {
    expect((await get(q)).status).toBe(400);
  });
});

describe("GET /admin/agenda-items/busy", () => {
  it("requires the admin key and answers from the last few minutes only", async () => {
    expect((await app.request("/admin/agenda-items/busy", {}, env().env)).status).toBe(401);
    const e = env();
    const before = Date.now();
    const res = await app.request("/admin/agenda-items/busy", { headers: AUTH }, e.env);
    expect(await res.json()).toEqual({ busy: false, last: null, minutes: AGENDA_BUSY_MINUTES });
    const [since, flow] = e.sql[0]!.binds as [string, string];
    expect(flow).toBe(JSON.stringify([AGENDA_ITEMS_FLOW, "meetings_load"]));
    const age = before - Date.parse(since);
    expect(Math.abs(age - AGENDA_BUSY_MINUTES * 60_000)).toBeLessThan(5_000);
  });
});

describe("GET /admin/agenda-items/rollcalls", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/agenda-items/rollcalls", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("caps the page and passes the filters; no filter means no bound", async () => {
    const e = env();
    const res = await app.request(
      "/admin/agenda-items/rollcalls?state=tx&since=2026-10-01&until=2026-12-31&after_id=7&limit=99999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next_after_id: null });
    const binds = e.sql[0]!.binds;
    expect(binds.slice(0, 5)).toEqual([AGENDA_ITEMS_FLOW, 7, "TX", "2026-10-01", "2026-12-31"]);
    expect(binds.at(-1)).toBe(MAX_ROLLCALLS_PAGE);
    const bare = env();
    await app.request("/admin/agenda-items/rollcalls", { headers: AUTH }, bare.env);
    expect(bare.sql[0]!.binds.slice(0, 5)).toEqual([AGENDA_ITEMS_FLOW, 0, null, null, null]);
    expect(bare.sql[0]!.binds.at(-1)).toBe(100);
    const zero = env();
    await app.request("/admin/agenda-items/rollcalls?limit=0", { headers: AUTH }, zero.env);
    expect(zero.sql[0]!.binds.at(-1)).toBe(1);
  });

  it.each([
    "since=2026-1-01",
    "until=tomorrow",
    "since=2026-12-31&until=2026-10-01",
    "state=Texas",
    "after_id=-1",
  ])("refuses %s", async (q) => {
    const res = await app.request(
      `/admin/agenda-items/rollcalls?${q}`,
      { headers: AUTH },
      env().env,
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /admin/agenda-items/responses", () => {
  const post = (body: unknown) =>
    app.request(
      "/admin/agenda-items/responses",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      env().env,
    );

  it("refuses bad bodies and unknown meetings with 400", async () => {
    expect((await post({ url: "https://x", body: "[]" })).status).toBe(400);
    expect(
      (await post({ meeting_id: 1, kind: "minutes", url: "https://x", body: "" })).status,
    ).toBe(400);
    // The stand-in D1 knows no meeting: the core's input error is a 400, not a 500.
    const unknown = await post({ meeting_id: 5, url: "https://x", body: "[]" });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown meeting_id 5" });
    expect((await post({ meeting_id: 5, url: "https://x", failure: "http_404" })).status).toBe(400);
  });

  it("requires the admin key", async () => {
    const res = await app.request(
      "/admin/agenda-items/responses",
      { method: "POST", body: "{}" },
      env().env,
    );
    expect(res.status).toBe(401);
  });
});

describe("AgendaCenter agenda PDFs", () => {
  // The api never reads a PDF (pdf.js would grow its bundle ~0.6 MB gzipped): the loader reads the
  // PDF in the container and posts its reading to POST /responses like any other platform's answer.
  it("has no PDF route", async () => {
    const res = await app.request(
      "/admin/agenda-items/pdf?meeting_id=1&url=x",
      { method: "POST", headers: AUTH, body: "%PDF-1.4" },
      env().env,
    );
    expect(res.status).toBe(404);
  });

  it("imports no PDF reader: no api source names a core PDF entry point or pdf.js", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "__tests__") walk(path);
        } else if (/\.tsx?$/.test(e.name)) {
          const text = readFileSync(path, "utf8");
          // Any quoted module path naming a PDF reader: static, side-effect, dynamic or dist.
          if (/["'][^"'\n]*(?:\/agenda-pdf|\/pdf-text|unpdf|pdfjs)[^"'\n]*["']/.test(text))
            offenders.push(path);
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });
});

describe("GET /admin/agenda-items/status", () => {
  // One part a request (tasks/odw-agenda-status-500): asked whole, the status took ~10 s of D1
  // time and answered 500 in production.
  /** Counts D1 round trips and statements per request. */
  function counted() {
    const e = env();
    const seen = { calls: 0, sql: [] as string[] };
    const result = {
      all: () => (seen.calls++, Promise.resolve({ results: [] })),
      first: () => (seen.calls++, Promise.resolve(null)),
    };
    const stmt = (text: string) => {
      seen.sql.push(text);
      return { ...result, bind: () => result };
    };
    e.env.GAPMAP_DB = {
      prepare: stmt,
      batch: () => (seen.calls++, Promise.resolve([])),
    } as unknown as D1Database;
    return { env: e.env, seen };
  }

  it("requires the admin key", async () => {
    const res = await app.request("/admin/agenda-items/status", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("bare, answers the list of parts without touching D1", async () => {
    const { env: e, seen } = counted();
    const res = await app.request("/admin/agenda-items/status", { headers: AUTH }, e);
    expect(res.status).toBe(200);
    const body: { parts: string[] } = await res.json();
    expect(body.parts).toEqual([
      ...AGENDA_ITEM_PLATFORMS.map((p) => `/admin/agenda-items/status?part=platform&platform=${p}`),
      "/admin/agenda-items/status?part=totals",
      "/admin/agenda-items/status?part=tags",
      "/admin/agenda-items/status?part=loads",
      "/admin/agenda-items/status?part=crosscheck",
    ]);
    expect(seen.calls).toBe(0);
  });

  it("every listed part answers 200 in one D1 round trip of read-only statements", async () => {
    const { env: e0 } = counted();
    const index: { parts: string[] } = await (
      await app.request("/admin/agenda-items/status", { headers: AUTH }, e0)
    ).json();
    for (const url of index.parts) {
      const { env: e, seen } = counted();
      const res = await app.request(url, { headers: AUTH }, e);
      expect(res.status, url).toBe(200);
      expect(seen.calls, url).toBe(1);
      expect(seen.sql.length, url).toBeLessThanOrEqual(3);
      for (const q of seen.sql) expect(q).toMatch(/^\s*SELECT/);
    }
  });

  it("answers each part's counts", async () => {
    const { env: e } = counted();
    const get = async (q: string) =>
      (await app.request(`/admin/agenda-items/status?${q}`, { headers: AUTH }, e)).json();
    expect(await get("part=platform&platform=legistar")).toMatchObject({
      part: "platform",
      platform: { platform: "legistar", items: 0 },
    });
    expect(await get("part=totals")).toMatchObject({ part: "totals", totals: { items: 0 } });
    expect(await get("part=tags")).toEqual({ part: "tags", byType: {}, byTopic: {} });
    expect(await get("part=loads")).toMatchObject({ part: "loads", recentLoads: [] });
    expect(await get("part=crosscheck")).toMatchObject({
      part: "crosscheck",
      crosscheck: { meetings: 0 },
    });
  });

  it("rejects an unknown part or platform", async () => {
    const { env: e } = counted();
    for (const q of ["part=everything", "part=platform", "part=platform&platform=granicus"]) {
      const res = await app.request(`/admin/agenda-items/status?${q}`, { headers: AUTH }, e);
      expect(res.status, q).toBe(400);
      const body: { error: string } = await res.json();
      expect(body.error).toMatch(/part|platform/);
    }
  });
});

describe("GET /admin/agenda-items/crosscheck", () => {
  it("requires the admin key", async () => {
    const res = await app.request("/admin/agenda-items/crosscheck", {}, env().env);
    expect(res.status).toBe(401);
  });

  it("caps the page, passes the filters and checks them", async () => {
    const e = env();
    const res = await app.request(
      "/admin/agenda-items/crosscheck?tenant=amarillotx&after_id=7&limit=99999",
      { headers: AUTH },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], next_after_id: null });
    const q = e.sql[0]!;
    expect(q.text).toMatch(/^\s*SELECT/);
    expect(q.text).toContain(`LIMIT ${MAX_CROSSCHECK_PAGE}`);
    // pending is the default: its retry bound is the fourth parameter.
    expect(q.binds.slice(0, 3)).toEqual([
      7,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      "amarillotx",
    ]);
    expect(q.binds).toHaveLength(5);
    expect(q.binds[4]).toBeNull();
    const byVerdict = await app.request(
      "/admin/agenda-items/crosscheck?pending=0&verdict=mismatch",
      { headers: AUTH },
      e.env,
    );
    expect(byVerdict.status).toBe(200);
    expect(e.sql[1]!.binds.slice(3)).toEqual([null, "mismatch"]);
    for (const bad of ["pending=2", "tenant=a%20b", "after_id=-1", "verdict=stale"]) {
      const r = await app.request(
        `/admin/agenda-items/crosscheck?${bad}`,
        { headers: AUTH },
        e.env,
      );
      expect(r.status, bad).toBe(400);
    }
  });
});

describe("POST /admin/agenda-items/crosscheck", () => {
  const post = (body: unknown, auth = true) =>
    app.request(
      "/admin/agenda-items/crosscheck",
      { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key; refuses bad bodies and unknown meetings with 400", async () => {
    expect((await post({}, false)).status).toBe(401);
    expect((await post({ meeting_id: 1, url: "https://x" })).status).toBe(400);
    const unknown = await post({ meeting_id: 5, url: "https://x", failure: "robots" });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown meeting_id 5" });
    const pdf = await post({ meeting_id: 5, url: "https://x", pdf_base64: "JVBERi0=", text: "" });
    expect(pdf.status).toBe(400);
  });
});

describe("POST /admin/agenda-items/backfill", () => {
  const post = (body: unknown, auth = true) =>
    app.request(
      "/admin/agenda-items/backfill",
      { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
      env().env,
    );

  it("requires the admin key and checks its inputs", async () => {
    expect((await post({}, false)).status).toBe(401);
    expect((await post({ after_id: -1 })).status).toBe(400);
    expect((await post({ limit: "x" })).status).toBe(400);
    expect((await post({ dry_run: "yes" })).status).toBe(400);
  });

  it("answers a dry run with counts and no next page on an empty table", async () => {
    const res = await post({ dry_run: true });
    expect(res.status).toBe(200);
    const body: { scanned: number; dryRun: boolean; nextAfterId: number | null } = await res.json();
    expect(body).toMatchObject({ scanned: 0, dryRun: true, nextAfterId: null });
  });
});

describe("POST /admin/agenda-items/votes-attribution", () => {
  const post = (body: unknown, auth = true) => {
    const e = env();
    return {
      e,
      res: app.request(
        "/admin/agenda-items/votes-attribution",
        { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
        e.env,
      ),
    };
  };

  it("requires the admin key and checks its inputs", async () => {
    expect((await post({}, false).res).status).toBe(401);
    expect((await post({ after_id: -1 }).res).status).toBe(400);
    expect((await post({ limit: 1.5 }).res).status).toBe(400);
    expect((await post({ dry_run: "no" }).res).status).toBe(400);
  });

  it("is a dry run unless told otherwise, and caps the page", async () => {
    const { e, res } = post({ after_id: 7, limit: 99999 });
    const r = await res;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      scanned: 0,
      dryRun: true,
      nextAfterId: null,
      changed: 0,
    });
    expect(e.sql[0]!.binds).toEqual([7, MAX_REATTRIBUTE_PAGE]);
    const applied = await post({ dry_run: false }).res;
    expect(await applied.json()).toMatchObject({ dryRun: false });
  });
});

describe("GET /admin/agenda-items/snapshot/:id", () => {
  const withSnapshot = (
    row: Record<string, unknown> | null,
    body: string | null,
    size = body?.length ?? 0,
  ) => {
    const sql: { text: string; binds: unknown[] }[] = [];
    const db = {
      prepare: (text: string) => ({
        bind: (...binds: unknown[]) => {
          sql.push({ text, binds });
          return { first: () => Promise.resolve(row) };
        },
      }),
    } as unknown as D1Database;
    const keys: string[] = [];
    const bucket = {
      get: (key: string) => {
        keys.push(key);
        return Promise.resolve(body === null ? null : { size, text: () => Promise.resolve(body) });
      },
    } as unknown as R2Bucket;
    const e: Env = { ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256, GAPMAP_DB: db, SOURCES: bucket };
    return { env: e, sql, keys };
  };
  const ROW = {
    id: 23605,
    source: "agenda_items_legistar",
    source_url: "https://webapi.legistar.com/v1/sitka/events/7730/eventitems?Attachments=1",
    r2_key: "sources/agenda_items_legistar/2026-12-02/sitka-7730-085652.json",
    bytes: 2,
    fetched_at: "2026-12-02T08:56:52Z",
  };
  const get = (id: string, e: Env, headers: Record<string, string> = AUTH) =>
    app.request(`/admin/agenda-items/snapshot/${id}`, { headers }, e);

  it("requires the admin key", async () => {
    const e = withSnapshot(ROW, "[]");
    expect((await get("23605", e.env, {})).status).toBe(401);
    expect(e.keys).toEqual([]);
  });

  it("returns a stored agenda answer byte for byte, asking only for agenda-items sources", async () => {
    const e = withSnapshot(ROW, "[]");
    const res = await get("23605", e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      snapshot_id: 23605,
      source: "agenda_items_legistar",
      source_url: ROW.source_url,
      fetched_at: ROW.fetched_at,
      body: "[]",
    });
    expect(e.sql[0]!.binds).toEqual([23605]);
    expect(e.sql[0]!.text).toContain("'agenda_items_legistar'");
    expect(e.sql[0]!.text).not.toContain("census");
    expect(e.keys).toEqual([ROW.r2_key]);
  });

  it("serves a stored Legistar votes answer too (VotePersonId for the officials roster)", async () => {
    const votes = '[{"VotePersonId":2701,"VotePersonName":"Rene Flores","VoteValueName":"Aye"}]';
    const row = {
      ...ROW,
      id: 31002,
      source: "agenda_votes_legistar",
      source_url: "https://webapi.legistar.com/v1/sitka/eventitems/57091/votes",
      r2_key: "sources/agenda_votes_legistar/2026-12-02/sitka-57091-090000.json",
    };
    const e = withSnapshot(row, votes);
    const res = await get("31002", e.env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ source: "agenda_votes_legistar", body: votes });
    // The read asks for exactly the text agenda sources: every platform's items (AgendaCenter's
    // are the loader's JSON reading of the PDF, never the PDF) and Legistar's votes.
    const text = e.sql[0]!.text;
    for (const s of AGENDA_SNAPSHOT_SOURCES) expect(text).toContain(`'${s}'`);
    expect(AGENDA_SNAPSHOT_SOURCES).toEqual([
      ...AGENDA_ITEM_PLATFORMS.map((p) => `agenda_items_${p}`),
      "agenda_votes_legistar",
    ]);
    expect(text).not.toMatch(/'meetings_|'census|'agenda_crosscheck/);
  });

  it("404s on another source's snapshot or a missing object; 413 when too large; 400 on a bad id", async () => {
    expect((await get("5", withSnapshot(null, "x").env)).status).toBe(404);
    expect((await get("5", withSnapshot(ROW, null).env)).status).toBe(404);
    const big = withSnapshot({ ...ROW, bytes: MAX_AGENDA_SNAPSHOT_BYTES + 1 }, "x");
    expect((await get("5", big.env)).status).toBe(413);
    expect(big.keys).toEqual([]);
    // No stored size: R2's decides, before the body is read.
    const unsized = withSnapshot({ ...ROW, bytes: null }, "x", MAX_AGENDA_SNAPSHOT_BYTES + 1);
    expect((await get("5", unsized.env)).status).toBe(413);
    for (const id of ["x", "-1", "1.5", "12345678901"]) {
      expect((await get(id, env().env)).status).toBe(400);
    }
  });
});

describe("POST /admin/agenda-items/reshape", () => {
  const post = (body: unknown, auth = true) => {
    const e = env();
    return {
      e,
      res: app.request(
        "/admin/agenda-items/reshape",
        { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
        e.env,
      ),
    };
  };

  it("requires the admin key and checks its inputs", async () => {
    expect((await post({}, false).res).status).toBe(401);
    expect((await post({ after_id: -1 }).res).status).toBe(400);
    expect((await post({ limit: 0 }).res).status).toBe(400);
    expect((await post({ limit: 1.5 }).res).status).toBe(400);
    expect((await post({ dry_run: "no" }).res).status).toBe(400);
    expect((await post({ platform: "escribe" }).res).status).toBe(200);
    // AgendaCenter items are read from PDFs by another route: not re-shaped here.
    expect((await post({ platform: "agendacenter" }).res).status).toBe(400);
    expect((await post({ platform: 1 }).res).status).toBe(400);
  });

  it("is a dry run unless told otherwise, and caps the page", async () => {
    const { e, res } = post({ after_id: 7, limit: 99999 });
    const r = await res;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      dryRun: true,
      scanned: 0,
      meetingsChanged: 0,
      nextAfterId: null,
    });
    expect(e.sql[0]!.binds).toEqual([7, MAX_RESHAPE_PAGE, "legistar"]);
    expect(e.sql[0]!.text).toContain("m.platform = ?3");
  });

  it("takes keep_dropped as a boolean", async () => {
    expect((await post({ keep_dropped: "yes" }).res).status).toBe(400);
    const { res } = post({ keep_dropped: true });
    const r = await res;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ rowsKept: 0, keptIds: [] });
  });

  it("writes nothing without a stored gate that passed", async () => {
    const none = post({ dry_run: false });
    expect((await none.res).status).toBe(400);
    expect(await (await none.res).json()).toMatchObject({
      error: expect.stringContaining("needs gate_id") as string,
    });
    expect(none.e.sql).toEqual([]);
    const e = env();
    e.env.SOURCES = { get: () => Promise.resolve(null) } as unknown as R2Bucket;
    const unknown = await app.request(
      "/admin/agenda-items/reshape",
      {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ dry_run: false, gate_id: "a".repeat(64) }),
      },
      e.env,
    );
    expect(unknown.status).toBe(400);
    expect(e.sql).toEqual([]);
  });

  it("re-shapes the platform it is asked for", async () => {
    const { e, res } = post({ platform: "civicclerk" });
    expect((await res).status).toBe(200);
    expect(e.sql[0]!.binds).toEqual([0, MAX_RESHAPE_PAGE, "civicclerk"]);
  });
});

describe("/admin/agenda-items/name-screen", () => {
  it("requires the admin key", async () => {
    expect(
      (await app.request("/admin/agenda-items/name-screen", { method: "POST" }, env().env)).status,
    ).toBe(401);
    expect((await app.request("/admin/agenda-items/name-screen", {}, env().env)).status).toBe(401);
  });

  it("screens a page (no rows: complete) and refuses bad input", async () => {
    const e = env();
    const res = await app.request(
      "/admin/agenda-items/name-screen",
      {
        method: "POST",
        headers: AUTH,
        body: JSON.stringify({ after_id: 5, limit: 10, dry_run: true }),
      },
      e.env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ screened: 0, nextAfterId: null, dryRun: true });
    // "full" has nothing to screen, so it reads nothing (core/src/screen-mode.ts).
    if (SCREEN_MODE === "names") expect(e.sql[0]!.binds).toEqual([5, NAME_SCREEN_VERSION, 10]);
    else expect(e.sql).toEqual([]);
    for (const body of [{ limit: 0 }, { limit: 100000 }, { after_id: -1 }, { dry_run: "yes" }]) {
      const bad = await app.request(
        "/admin/agenda-items/name-screen",
        { method: "POST", headers: AUTH, body: JSON.stringify(body) },
        env().env,
      );
      expect(bad.status).toBe(400);
    }
  });

  it("GET reports how many items are screened", async () => {
    const res = await app.request("/admin/agenda-items/name-screen", { headers: AUTH }, env().env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ version: NAME_SCREEN_VERSION, items: 0, pending: 0 });
  });
});
