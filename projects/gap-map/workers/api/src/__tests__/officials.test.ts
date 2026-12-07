import { describe, expect, it } from "vitest";
import {
  MAX_OFFICIALS_LOAD_PAGE,
  MAX_OFFICIALS_VERIFY_PAGE,
  OFFICIALS_LOAD_PHASES,
  legistarRosterUrl,
  rosterPageFor,
} from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const AUTH = { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" };

/** A D1 stand-in that records the SQL it was asked to run and returns no rows; R2 is never read. */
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
  const writes: unknown[] = [];
  const db = {
    prepare: stmt,
    batch: (s: unknown[]) => {
      writes.push(...s);
      return Promise.resolve([]);
    },
  } as unknown as D1Database;
  const e: Env = {
    ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
    GAPMAP_DB: db,
    SOURCES: {} as R2Bucket,
  };
  return { env: e, sql, writes };
}

const post = (body: unknown, e = env(), auth = true) => ({
  e,
  res: app.request(
    "/admin/officials/load",
    { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
    e.env,
  ),
});

describe("POST /admin/officials/load", () => {
  it("requires the admin key", async () => {
    const { e, res } = post({ phase: "civicclerk" }, env(), false);
    expect((await res).status).toBe(401);
    expect(e.sql).toEqual([]);
  });

  it("checks its inputs", async () => {
    for (const body of [
      {},
      { phase: "escribe" },
      { phase: "civicclerk", after_id: -1 },
      { phase: "civicclerk", after_id: 1.5 },
      { phase: "civicclerk", limit: 0 },
      { phase: "civicclerk", dry_run: "no" },
    ]) {
      const { e, res } = post(body);
      expect((await res).status, JSON.stringify(body)).toBe(400);
      expect(e.sql).toEqual([]);
    }
    const r = await post({}).res;
    expect(await r.json()).toEqual({
      error: `phase must be one of ${OFFICIALS_LOAD_PHASES.join(", ")}`,
    });
  });

  it("is a dry run unless told otherwise, caps the page and passes the cursor", async () => {
    for (const phase of OFFICIALS_LOAD_PHASES) {
      const { e, res } = post({ phase, after_id: 7, limit: 99999 });
      const r = await res;
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ phase, dryRun: true, scanned: 0, nextAfterId: null });
      expect(e.sql[0]!.binds).toEqual([7, MAX_OFFICIALS_LOAD_PAGE]);
      expect(e.writes).toEqual([]);
    }
  });

  it("dry_run false is passed through", async () => {
    const { res } = post({ phase: "legistar_votes", dry_run: false });
    expect(await (await res).json()).toMatchObject({ dryRun: false });
  });
});

describe("POST /admin/officials/roster-answer", () => {
  const url = legistarRosterUrl("roundrock", "officerecords", 0);
  const send = (body: unknown, e = env(), auth = true) => ({
    e,
    res: app.request(
      "/admin/officials/roster-answer",
      { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
      e.env,
    ),
  });

  it("requires the admin key", async () => {
    const { e, res } = send({ client: "roundrock", kind: "bodies", url, body: "[]" }, env(), false);
    expect((await res).status).toBe(401);
    expect(e.sql).toEqual([]);
  });

  it("refuses a URL without $select or with a contact field, before touching D1 or R2", async () => {
    for (const u of [
      "https://webapi.legistar.com/v1/roundrock/officerecords",
      "https://webapi.legistar.com/v1/roundrock/officerecords?$top=1000&$skip=0",
      url.replace("$select=", "$select=OfficeRecordEmail,"),
      url.replace("OfficeRecordEndDate", "OfficeRecordEndDate,OfficeRecordPhone"),
      "https://webapi.legistar.com/v1/roundrock/persons?$select=PersonEmail",
    ]) {
      const { e, res } = send({
        client: "roundrock",
        kind: "officerecords",
        skip: 0,
        url: u,
        body: "[]",
      });
      const r = await res;
      expect(r.status, u).toBe(400);
      const json: { error?: string } = await r.json();
      expect(json.error).toMatch(/url must be exactly/);
      expect(e.sql).toEqual([]);
    }
  });

  it("refuses an answer row carrying a contact field and stores nothing", async () => {
    const e = env();
    // The client is in the index: the D1 stand-in answers the governments lookup.
    const db = e.env.GAPMAP_DB as unknown as { prepare: (s: string) => unknown };
    const prepare = db.prepare;
    db.prepare = (text: string) =>
      text.includes("FROM meeting_sources")
        ? {
            bind: () => ({ all: () => Promise.resolve({ results: [{ government_id: "1" }] }) }),
          }
        : prepare(text);
    let put = 0;
    e.env.SOURCES = {
      put: () => {
        put++;
        return Promise.resolve({});
      },
    } as unknown as R2Bucket;
    const body = JSON.stringify([
      { OfficeRecordId: 1, OfficeRecordEmail: "name.removed@city.gov" },
    ]);
    const r = await send({ client: "roundrock", kind: "officerecords", skip: 0, url, body }, e).res;
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "answer row carries field OfficeRecordEmail" });
    expect(put).toBe(0);
    expect(e.writes).toEqual([]);
  });

  it("404s a client the index does not read", async () => {
    const { e, res } = send({
      client: "roundrock",
      kind: "officerecords",
      skip: 0,
      url,
      body: "[]",
    });
    expect((await res).status).toBe(404);
    expect(e.writes).toEqual([]);
  });
});

describe("POST /admin/officials/terms", () => {
  const send = (body: unknown, e = env()) => ({
    e,
    res: app.request(
      "/admin/officials/terms",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e.env,
    ),
  });

  it("checks its inputs", async () => {
    for (const body of [
      {},
      { client: 3 },
      { client: "roundrock", dry_run: "no" },
      { client: "a b" },
    ]) {
      const { e, res } = send(body);
      expect((await res).status, JSON.stringify(body)).toBe(400);
      expect(e.writes).toEqual([]);
    }
  });

  it("404s a client the index does not read", async () => {
    const { e, res } = send({ client: "roundrock" });
    expect((await res).status).toBe(404);
    expect(e.writes).toEqual([]);
  });
});

describe("POST /admin/officials/roster-page", () => {
  const page = rosterPageFor("177090")!;
  const send = (body: unknown, e = env(), auth = true) => ({
    e,
    res: app.request(
      "/admin/officials/roster-page",
      { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
      e.env,
    ),
  });
  const ok = {
    government_id: "177090",
    url: page.url,
    body_base64: Buffer.from("<p>Jane Doe</p>").toString("base64"),
  };

  it("requires the admin key", async () => {
    const { e, res } = send(ok, env(), false);
    expect((await res).status).toBe(401);
    expect(e.sql).toEqual([]);
  });

  it("refuses an unreviewed government or another URL before touching D1 or R2", async () => {
    for (const [body, status] of [
      [{ ...ok, government_id: "999999" }, 404],
      [{ ...ok, url: "https://www.greenbaywi.gov/Directory.aspx" }, 400],
      [{ ...ok, body_base64: "" }, 400],
      [{ ...ok, body_base64: "%%%" }, 400],
      [null, 400],
    ] as const) {
      const { e, res } = send(body);
      expect((await res).status, JSON.stringify(body)).toBe(status);
      expect(e.sql).toEqual([]);
    }
  });

  it("404s a government with no accepted website and stores nothing", async () => {
    const e = env();
    let put = 0;
    e.env.SOURCES = {
      put: () => {
        put++;
        return Promise.resolve({});
      },
    } as unknown as R2Bucket;
    const r = await send(ok, e).res;
    expect(r.status).toBe(404);
    expect(put).toBe(0);
    expect(e.writes).toEqual([]);
  });
});

describe("POST /admin/officials/roster-terms", () => {
  const send = (body: unknown, e = env()) => ({
    e,
    res: app.request(
      "/admin/officials/roster-terms",
      { method: "POST", headers: AUTH, body: JSON.stringify(body) },
      e.env,
    ),
  });

  it("checks its inputs", async () => {
    for (const body of [{}, { government_id: 3 }, { government_id: "177090", dry_run: "no" }]) {
      const { e, res } = send(body);
      expect((await res).status, JSON.stringify(body)).toBe(400);
      expect(e.writes).toEqual([]);
    }
  });

  it("404s a government with no reviewed page", async () => {
    const { e, res } = send({ government_id: "999999" });
    expect((await res).status).toBe(404);
    expect(e.writes).toEqual([]);
  });

  it("a dry run before any stored page reports not_stored and writes nothing", async () => {
    const { e, res } = send({ government_id: "177090" });
    const r = await res;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: "not_stored", dryRun: true });
    expect(e.writes).toEqual([]);
  });
});

describe("GET /admin/officials/legistar-clients", () => {
  it("lists clients (read-only)", async () => {
    const e = env();
    const db = e.env.GAPMAP_DB as unknown as { prepare: (s: string) => unknown };
    db.prepare = () => ({
      all: () => Promise.resolve({ results: [{ tenant: "polk", govs: "6,5" }] }),
    });
    const r = await app.request("/admin/officials/legistar-clients", { headers: AUTH }, e.env);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ clients: [{ client: "polk", governmentIds: ["5", "6"] }] });
    expect(e.writes).toEqual([]);
  });
});

describe("POST /admin/officials/verify", () => {
  const verify = (body: unknown, e = env(), auth = true) => ({
    e,
    res: app.request(
      "/admin/officials/verify",
      { method: "POST", headers: auth ? AUTH : {}, body: JSON.stringify(body) },
      e.env,
    ),
  });

  it("requires the admin key", async () => {
    const { e, res } = verify({}, env(), false);
    expect((await res).status).toBe(401);
    expect(e.sql).toEqual([]);
  });

  it("checks its inputs", async () => {
    for (const body of [
      { after_government_id: 5 },
      { limit: 0 },
      { limit: 1.5 },
      { limit: MAX_OFFICIALS_VERIFY_PAGE + 1 },
      { dry_run: "no" },
    ]) {
      const { e, res } = verify(body);
      expect((await res).status).toBe(400);
      expect(e.sql).toEqual([]);
    }
  });

  it("is a dry run unless told otherwise and passes the cursor", async () => {
    const { e, res } = verify({ after_government_id: "123", limit: 3 });
    const r = await res;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      dryRun: true,
      governments: 0,
      nextAfterGovernmentId: null,
    });
    expect(e.sql[0]!.binds).toEqual(["123", 3]);
    expect(e.writes).toEqual([]);
  });

  it("dry_run false is passed through", async () => {
    const { res } = verify({ dry_run: false });
    expect(await (await res).json()).toMatchObject({ dryRun: false });
  });
});
