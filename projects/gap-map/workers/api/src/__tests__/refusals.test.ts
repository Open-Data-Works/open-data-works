import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_NOTED_HOSTS, MAX_REFUSING_GOVERNMENTS, MAX_SERVER_HOSTS } from "@gap-map/core";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const REFUSED = {
  url: "https://www.town.example/",
  landed: null,
  outside: 0,
  refused: 1,
  since: "2026-10-01",
  at: "2026-10-01",
};
function env() {
  const writes: string[] = [];
  const db = {
    prepare: (sql: string) => {
      if (/^\s*(UPDATE|INSERT)/.test(sql)) writes.push(sql);
      const stmt = {
        bind: () => stmt,
        first: () => Promise.resolve(null),
        run: () => Promise.resolve({ meta: { changes: 1 } }),
        all: () =>
          Promise.resolve({ results: sql.includes("at AS since, at FROM") ? [REFUSED] : [] }),
      };
      return stmt;
    },
    batch: () => Promise.resolve([]),
  };
  return {
    writes,
    env: { GAPMAP_DB: db, ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256 } as unknown as Env,
  };
}
const post = (path: string, body: unknown, e: Env, key = TEST_ADMIN_KEY) =>
  app.request(
    path,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    e,
  );

describe("POST /admin/sites/refusing", () => {
  it("names the sites a session may not ask, for no government too", async () => {
    const res = await post("/admin/sites/refusing", { government_ids: [] }, env().env);
    expect(await res.json()).toEqual({ sites: ["town.example"] });
  });
  it("needs the admin key and a list of ids", async () => {
    expect(
      (await post("/admin/sites/refusing", { government_ids: [] }, env().env, "no")).status,
    ).toBe(401);
    for (const government_ids of [
      undefined,
      "1",
      [1],
      ["a b"],
      Array(MAX_REFUSING_GOVERNMENTS + 1).fill("1"),
    ])
      expect((await post("/admin/sites/refusing", { government_ids }, env().env)).status).toBe(400);
  });
});

describe("POST /admin/sites/refused", () => {
  it("writes down the host of an address that refused a script", async () => {
    const e = env();
    expect(
      (await post("/admin/sites/refused", { url: "https://a.example/x" }, e.env, "no")).status,
    ).toBe(401);
    for (const url of [undefined, 5, "a.example", "ftp://a.example/"])
      expect((await post("/admin/sites/refused", { url }, e.env)).status).toBe(400);
    expect(e.writes).toEqual([]);
    const res = await post("/admin/sites/refused", { url: "https://a.example/x" }, e.env);
    expect(await res.json()).toEqual({ recorded: true });
    expect(e.writes).toHaveLength(1);
  });
});

describe("a refusal's page, and POST /admin/sites/misread-refusal", () => {
  const PATH = "/admin/sites/misread-refusal";
  const ok = { host: "a.example", reader: "outside", reason: "captcha-loader" };
  const page = { url: "https://a.example/x", status: 200, at: "2026-12-24T08:00:00Z", body: "x" };
  const withBucket = () => {
    const e = env();
    const kept: string[] = [];
    const SOURCES = { put: (k: string) => Promise.resolve(void kept.push(k)) };
    return { ...e, kept, env: { ...e.env, SOURCES } as unknown as Env };
  };

  it("keeps the page of a refusal that came with status 200, not of a 403", async () => {
    const e = withBucket();
    const send = (more: object) =>
      post("/admin/sites/refused", { url: "https://a.example/x", ...more }, e.env);
    const no = [
      { status: "200" },
      { status: 0 },
      { status: 200, body: 5 },
      { challenge_header: 1 },
    ];
    for (const bad of no) expect((await send(bad)).status).toBe(400);
    await send({ status: 403, body: "<p>no</p>" });
    await send({ status: 200, body: "<p>Welcome</p>", challenge_header: true });
    expect(e.kept).toEqual([]);
    await send({ status: 200, body: "<p>captcha</p>" });
    expect(e.kept).toEqual([expect.stringMatching(/^site-refusals\/a\.example\/\d{8}T\d{6}Z-/)]);
  });

  it("writes the refusal down when its page cannot be kept", async () => {
    const e = withBucket();
    const SOURCES = { put: () => Promise.reject(new Error("r2")) };
    const broken = { ...e.env, SOURCES } as unknown as Env;
    const body = { url: "https://a.example/x", status: 200, body: "<p>captcha</p>" };
    expect((await post("/admin/sites/refused", body, broken)).status).toBe(200);
    expect((await post("/admin/sites/refused", { ...body, status: 999 }, broken)).status).toBe(200);
    expect(e.writes).toHaveLength(2);
  });

  it("needs the key, one host, a reader, a reason and a whole page; refuses what it cannot prove", async () => {
    const e = withBucket();
    expect((await post(PATH, ok, e.env, "no")).status).toBe(401);
    for (const bad of [
      { host: undefined },
      { host: "www.a.example" },
      { host: "a.example/x" },
      { host: ["a.example"] },
      { reader: "cron" },
      { reason: undefined },
      { reason: "two words" },
      { apply: "yes" },
      { page: { ...page, body: undefined } },
    ])
      expect((await post(PATH, { ...ok, ...bad }, e.env)).status, JSON.stringify(bad)).toBe(400);
    expect((await post(PATH, { ...ok, page, apply: true }, e.env)).status).toBe(409);
    expect([e.writes, e.kept]).toEqual([[], []]);
  });
});

describe("POST /admin/websites/refusal-marks", () => {
  it("is a dry run unless told to apply", async () => {
    const e = env();
    const res = await post("/admin/websites/refusal-marks", {}, e.env);
    expect(await res.json()).toEqual({ applied: false, count: 0, rows: [] });
    expect(e.writes).toEqual([]);
    expect((await post("/admin/websites/refusal-marks", { apply: "yes" }, e.env)).status).toBe(400);
  });
});

describe("noting old refusals in steps", () => {
  const PATH = "/admin/sites/note-refusing";
  const note = { reader: "worker", status: "refused", at: "2026-12-01T00:00:00.000Z" };
  const row = { host: "codes.example", notes: [note] };

  it("lists without writing, and writes a step", async () => {
    const e = env();
    const list = (key: string) =>
      app.request(
        "/admin/sites/unnoted-refusing",
        { headers: { Authorization: `Bearer ${key}` } },
        e.env,
      );
    expect((await list("no")).status).toBe(401);
    expect(await (await list(TEST_ADMIN_KEY)).json()).toEqual({ count: 0, hosts: [] });
    expect(e.writes).toEqual([]);
    expect((await post(PATH, { hosts: [row] }, e.env, "no")).status).toBe(401);
    expect(await (await post(PATH, { hosts: [row] }, e.env)).json()).toEqual({
      ...{ hosts: 1, written: 1 },
    });
    expect(e.writes).toHaveLength(1);
  });

  it("refuses anything but that route's rows", async () => {
    const e = env();
    for (const hosts of [
      undefined,
      [null],
      [{ host: "", notes: [note] }],
      [{ host: "a.example" }],
      [{ ...row, notes: [{ ...note, reader: "cron" }] }],
      [{ ...row, notes: [{ ...note, status: "x" }] }],
      [{ ...row, notes: [{ ...note, at: "yesterday" }] }],
      Array(MAX_NOTED_HOSTS + 1).fill(row),
    ])
      expect((await post(PATH, { hosts }, e.env)).status).toBe(400);
    expect(e.writes).toEqual([]);
  });
});

describe("POST /admin/sites/servers", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("needs the admin key and host names, and asks DNS alone", async () => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      asked.push(new URL(url).hostname);
      return Promise.resolve(
        Response.json({ Status: 0, Answer: [{ type: 1, data: "192.0.2.4" }] }),
      );
    });
    const e = env();
    const path = "/admin/sites/servers";
    expect((await post(path, { hosts: ["a.example"] }, e.env, "no")).status).toBe(401);
    for (const hosts of [
      undefined,
      [],
      [5],
      ["https://a.example/"],
      Array(MAX_SERVER_HOSTS + 1).fill("a.example"),
    ])
      expect((await post(path, { hosts }, e.env)).status).toBe(400);
    const body = { hosts: ["a.example", "b.example"] };
    const res = await post(path, body, e.env);
    expect(await res.json()).toMatchObject({
      servers: { "a.example": "192.0.2", "b.example": "192.0.2" },
      fromCache: 0,
      failed: 0,
    });
    expect(await (await post(path, body, e.env)).json()).toMatchObject({ fromCache: 2 });
    expect(asked).toEqual(["cloudflare-dns.com", "cloudflare-dns.com"]);
    expect(e.writes).toEqual([]);
  });
});
