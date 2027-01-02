import { afterEach, describe, it, expect, vi } from "vitest";
import { USER_AGENT } from "@gap-map/core/polite-get";
import { TOOLS, TOOL_MAP, safeFetch } from "../tools.js";
import { handleMcp } from "../dispatch.js";
import type { Env, SiteRefusals } from "../tools.js";

const TOOL_NAMES = ["gapmap_fetch_url"] as const;

describe("tool registry", () => {
  it("TOOL_MAP covers all expected tools", () => {
    expect([...TOOL_MAP.keys()].sort()).toEqual([...TOOL_NAMES].sort());
  });

  it("every tool has name, description, inputSchema, handler", () => {
    for (const tool of TOOLS) {
      expect(typeof tool.name).toBe("string");
      expect(typeof tool.description).toBe("string");
      expect(tool.inputSchema.type).toBe("object");
      expect(typeof tool.handler).toBe("function");
    }
  });
});

const mockEnv: Env = {
  OAUTH_KV: {} as KVNamespace,
  API_SVC: {
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          headers: { "Content-Type": "application/json" },
        }),
      ),
  } as unknown as Fetcher,
  SITE_REFUSALS: {
    refusing: () => Promise.resolve([]),
    note: () => Promise.resolve(),
  },
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
};

async function rpc(method: string, params?: Record<string, unknown>) {
  const req = new Request("https://worker/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
  return handleMcp(req, mockEnv);
}

describe("MCP protocol", () => {
  it("initialize returns server info", async () => {
    const res = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: {},
    });
    expect(res.status).toBe(200);
    const body: { result: { serverInfo: { name: string } } } = await res.json();
    expect(body.result.serverInfo.name).toBe("gap-map");
  });

  it("tools/list returns all tools", async () => {
    const res = await rpc("tools/list");
    const body: { result: { tools: { name: string }[] } } = await res.json();
    expect(body.result.tools.length).toBe(TOOL_NAMES.length);
  });

  it("unknown method returns -32601", async () => {
    const res = await rpc("unknown/method");
    const body: { error: { code: number } } = await res.json();
    expect(body.error.code).toBe(-32601);
  });

  it("tools/call unknown tool returns -32602", async () => {
    const res = await rpc("tools/call", { name: "nonexistent_tool", arguments: {} });
    const body: { error: { code: number } } = await res.json();
    expect(body.error.code).toBe(-32602);
  });
});

describe("gapmap_fetch_url guards", () => {
  async function callFetch(
    args: Record<string, unknown>,
  ): Promise<{ result: { isError?: boolean; content: { text: string }[] } }> {
    const res = await rpc("tools/call", { name: "gapmap_fetch_url", arguments: args });
    const body: { result: { isError?: boolean; content: { text: string }[] } } = await res.json();
    return body;
  }

  it("rejects non-https schemes", async () => {
    const body = await callFetch({ url: "http://api.us.socrata.com/api/catalog/v1/domains" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/https/i);
  });

  it("rejects private/internal hosts", async () => {
    for (const url of [
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/x",
      "https://192.168.1.1/x",
      "https://api-worker/admin/status",
      "https://localhost./x",
      "https://db.internal./x",
      "https://[::1]/x",
      "https://[::ffff:10.0.0.5]/x",
      "https://[fd00::1]/x",
      "https://[fe80::1]/x",
    ]) {
      const body = await callFetch({ url });
      expect(body.result.isError, url).toBe(true);
      expect(body.result.content[0]!.text).toMatch(/not allowed/i);
    }
  });

  it("leaves Legistar's shared host to the scripts that know who refused us", async () => {
    const body = await callFetch({ url: "https://webapi.legistar.com/v1/a/events" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toContain("check-fetch.mjs");
  });

  it("rejects non-GET/HEAD methods", async () => {
    const body = await callFetch({ url: "https://example.com", method: "POST" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/GET or HEAD/i);
  });

  it("requires a url", async () => {
    const body = await callFetch({});
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/url is required/i);
  });

  it("rejects malformed headers JSON", async () => {
    const body = await callFetch({ url: "https://example.com", headers: "{not json" });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]!.text).toMatch(/headers/i);
  });
});

describe("gapmap_fetch_url manners", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** The web as a table; returns what was asked, with the headers sent. */
  function web(pages: Record<string, () => Response>) {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      asked.push({ url, headers: init?.headers as Record<string, string> });
      return Promise.resolve(pages[url]?.() ?? new Response("", { status: 404 }));
    });
    return asked;
  }
  /** What our api says of refusals, and what it was told. */
  const refused = (...sites: string[]) => {
    const noted: Parameters<SiteRefusals["note"]>[0][] = [];
    const refusals: SiteRefusals = {
      refusing: () => Promise.resolve(sites),
      note: (met) => Promise.resolve(void noted.push(met)),
    };
    return { refusals, noted };
  };
  const run = (args: Record<string, unknown>, api: SiteRefusals = refused().refusals) =>
    safeFetch(args, api, { sleep: () => Promise.resolve(), slots: new Map<string, number>() });
  const robots = (text: string) => () =>
    new Response(text, { headers: { "content-type": "text/plain" } });

  it("reads robots.txt first and does not fetch what it closes, under any of our names", async () => {
    for (const name of ["*", "OpenDataWorks", "CivicLedger", "GapMap"]) {
      const asked = web({
        "https://a.example/robots.txt": robots(`User-agent: ${name}\nDisallow: /private`),
      });
      const r = await run({ url: "https://a.example/private/x" });
      expect(r.isError, name).toBe(true);
      expect(r.content[0]!.text).toMatch(/robots\.txt does not allow us/);
      expect(asked.map((a) => a.url)).toEqual(["https://a.example/robots.txt"]);
    }
  });

  it("sends our name whatever User-Agent the caller asks for, and keeps the other headers", async () => {
    const asked = web({ "https://b.example/x": () => new Response("hello") });
    const r = await run({
      url: "https://b.example/x",
      headers: '{"user-agent":"Someone/1","User-Agent":"Someone/2","X-Token":"t","accept":"a/b"}',
    });
    expect(JSON.parse(r.content[0]!.text)).toMatchObject({ status: 200, body: "hello" });
    expect(asked).toHaveLength(2);
    expect(asked[0]!.headers).toMatchObject({ "User-Agent": USER_AGENT });
    expect(asked[0]!.headers).not.toHaveProperty("X-Token");
    expect(asked[1]!.headers).toEqual({ "User-Agent": USER_AGENT, "X-Token": "t", Accept: "a/b" });
  });

  it("reaches public hosts whose names begin like a private IPv6 address", async () => {
    for (const host of ["fcc.example", "fda.example"]) {
      web({ [`https://${host}/x`]: () => new Response("ok") });
      const r = await run({ url: `https://${host}/x` });
      expect(JSON.parse(r.content[0]!.text), host).toMatchObject({ status: 200 });
    }
  });

  it("still answers when asked again at once by a site with the longest Crawl-delay", async () => {
    web({
      "https://s.example/robots.txt": robots("User-agent: *\nCrawl-delay: 30"),
      "https://s.example/x": () => new Response("ok"),
    });
    let now = 1_000_000;
    const slots = new Map<string, number>();
    for (let call = 0; call < 4; call++) {
      const r = await safeFetch({ url: "https://s.example/x" }, refused().refusals, {
        slots,
        clock: () => now,
        sleep: (ms) => Promise.resolve(void (now += ms)),
      });
      expect(r.isError, `call ${call}`).toBeUndefined();
      now += 1_000;
    }
  });

  it("gives a redirect back unfollowed", async () => {
    const asked = web({
      "https://c.example/x": () =>
        new Response(null, { status: 302, headers: { location: "https://10.0.0.5/" } }),
    });
    const r = await run({ url: "https://c.example/x" });
    expect(JSON.parse(r.content[0]!.text)).toMatchObject({
      status: 302,
      redirected_to: "https://10.0.0.5/",
    });
    expect(asked).toHaveLength(2);
  });

  it("does not follow a robots.txt redirect to an internal host", async () => {
    const asked = web({
      "https://d.example/robots.txt": () =>
        new Response(null, { status: 302, headers: { location: "https://10.0.0.5/robots.txt" } }),
    });
    const r = await run({ url: "https://d.example/x" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/not allowed/);
    expect(asked).toHaveLength(1);
  });

  it("does not ask a site that refused one of our readers, not even for its robots.txt", async () => {
    const asked = web({});
    const { refusals, noted } = refused("no.example");
    for (const url of [
      "https://www.no.example/x",
      "https://no.example./x",
      "https://clerk.portal.civicclerk.com/",
    ]) {
      const r = await run({ url }, refusals);
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/this site refused us before/);
    }
    expect(asked).toEqual([]);
    expect(noted).toEqual([]);
  });

  it("does not ask when its robots.txt is kept on a site that refused us", async () => {
    const asked = web({
      "https://a.example/robots.txt": () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://no.example/robots.txt" },
        }),
    });
    const r = await run({ url: "https://a.example/x" }, refused("no.example").refusals);
    expect(r.content[0]!.text).toMatch(/the site that keeps its robots.txt refused us before/);
    expect(asked).toHaveLength(1);
  });

  it("asks nobody when it cannot look the refusals up", async () => {
    const asked = web({});
    const down = { ...refused().refusals, refusing: () => Promise.reject(new Error("down")) };
    const r = await run({ url: "https://a.example/x" }, down);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/could not look up/);
    expect(asked).toEqual([]);
  });

  it("writes a new refusal down: a status, a challenge page, a firewall's header", async () => {
    const page = "<title>Just a moment...</title>";
    web({
      "https://a.example/x": () => new Response("no", { status: 403 }),
      "https://b.example/x": () => new Response(page, { headers: { "content-type": "text/html" } }),
      "https://c.example/x": () => new Response("ok", { headers: { "cf-mitigated": "challenge" } }),
      "https://d.example/robots.txt": () => new Response("no", { status: 429 }),
      "https://e.example/x": () => new Response("ok"),
    });
    const { refusals, noted } = refused();
    const texts = [];
    for (const host of ["a", "b", "c", "d", "e"])
      texts.push((await run({ url: `https://${host}.example/x` }, refusals)).content[0]!.text);
    expect(noted).toEqual([
      { url: "https://a.example/x", status: 403 },
      { url: "https://b.example/x", status: 200, body: page },
      { url: "https://c.example/x", status: 200, byHeader: true },
      { url: "https://d.example/x", status: 429 },
    ]);
    expect(texts.map((t) => t.includes("This refusal was written down"))).toEqual([
      ...[true, true, true, true, false],
    ]);
  });

  it("takes no ordinary answer that names a captcha for a refusal", async () => {
    const as =
      (type: string, body: string, status = 200) =>
      () =>
        new Response(body, { status, headers: { "content-type": type } });
    web({
      "https://a.example/robots.txt": as("text/plain", "User-agent: *\nDisallow: /captcha/"),
      "https://b.example/x": as("application/json", '{"captcha_enabled":false}'),
      "https://c.example/x": as("text/html", "<form>captcha</form>", 404),
    });
    const { refusals, noted } = refused();
    for (const url of [
      "https://a.example/robots.txt",
      "https://b.example/x",
      "https://c.example/x",
    ])
      expect((await run({ url }, refusals)).isError, url).toBeUndefined();
    expect(noted).toEqual([]);
  });

  it("says so when a refusal could not be written down", async () => {
    web({ "https://a.example/x": () => new Response("no", { status: 403 }) });
    const api = { ...refused().refusals, note: () => Promise.reject(new Error("db")) };
    const r = await run({ url: "https://a.example/x" }, api);
    expect(r.content[0]!.text).toMatch(/PROBLEM: this refusal was not written down/);
  });

  it("says so when the answer is the one robots.txt got", async () => {
    const asked = web({
      "https://e.example/robots.txt": () => new Response("no", { status: 429 }),
    });
    const r = await run({ url: "https://e.example/x" });
    const body = JSON.parse(r.content[0]!.text) as { status: number; note: string };
    expect(body.status).toBe(429);
    expect(body.note).toMatch(/robots\.txt/);
    expect(asked).toHaveLength(1);
  });
});
