import { describe, expect, it } from "vitest";
import {
  LOOKUPS_AT_ONCE,
  UNKNOWN_SERVER,
  serverKey,
  serversOf,
  tickServers,
} from "../server-lookup.js";
// @ts-expect-error -- a script's helper, plain JavaScript
import { serverKey as scriptServerKey } from "../../../scripts/lib/server-pace.mjs";

const answer = (Status: number, ...data: string[]) =>
  Response.json({ Status, Answer: data.map((d) => ({ type: /^\d/.test(d) ? 1 : 5, data: d })) });
const hostOf = (url: string) => new URL(url).searchParams.get("name") ?? "";
/** A resolver: what it says for each host. */
const dns = (reply: (host: string, signal: AbortSignal) => Response | Promise<Response>) => {
  const asked: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    asked.push(hostOf(url));
    return reply(hostOf(url), init.signal!);
  }) as unknown as typeof fetch;
  return { asked, fetchImpl };
};

describe("serverKey", () => {
  it("takes neighbouring addresses, and one company's ranges, for one server", () => {
    expect(serverKey("192.0.2.7")).toBe(serverKey("192.0.2.200"));
    expect(serverKey("192.0.2.7")).not.toBe(serverKey("192.0.3.7"));
    expect(serverKey("198.185.159.144")).toBe(serverKey("198.49.23.145"));
  });
});

describe("the scripts' own serverKey", () => {
  it("draws the same lines", () => {
    const key = scriptServerKey as typeof serverKey;
    for (const a of ["192.0.2.7", "198.185.159.144", "198.49.23.145", "127.0.0.9", "a.example"])
      expect(key(a), a).toBe(serverKey(a));
  });
});

describe("tickServers", () => {
  it("looks one site up at a time and counts the ones without an answer", async () => {
    const { fetchImpl } = dns((h) =>
      h === "tick-ok.example" ? answer(0, "192.0.2.1") : answer(2),
    );
    const { serverOf, stats } = tickServers(fetchImpl);
    expect(await serverOf("tick-ok.example")).toBe("192.0.2");
    expect(await serverOf("tick-bad.example")).toBe(UNKNOWN_SERVER);
    expect(await serverOf("tick-bad.example")).toBe(UNKNOWN_SERVER);
    expect(stats).toEqual({ serverLookups: 2, serverLookupsFailed: 1 });
  });
});

describe("serversOf", () => {
  it("names the server of each host, whatever the order of its addresses", async () => {
    const { fetchImpl } = dns((h) =>
      h === "gone.example"
        ? answer(3)
        : answer(0, ...(h === "a.example" ? ["cdn.example."] : []), "192.0.2.9", "192.0.2.1"),
    );
    const hosts = ["a.example", "b.example", "gone.example"];
    const got = await serversOf(hosts, { budgetMs: 1000, fetchImpl, cache: new Map() });
    expect([...got.servers]).toEqual([
      ["a.example", "192.0.2"],
      ["b.example", "192.0.2"],
      ["gone.example", "gone.example"],
    ]);
    expect(got.failed).toBe(0);
  });

  it("puts every failed look-up on one shared server, and asks for it again next time", async () => {
    let up = false;
    const { asked, fetchImpl } = dns((h) => {
      if (up || h === "ok.example") return answer(0, "192.0.2.1");
      if (h === "refused.example") return new Response("", { status: 429 });
      if (h === "servfail.example") return answer(2);
      throw new Error("no network");
    });
    const hosts = ["ok.example", "refused.example", "servfail.example", "down.example"];
    const opts = { budgetMs: 1000, fetchImpl, cache: new Map<string, never>() };
    const got = await serversOf(hosts, opts);
    expect(hosts.map((h) => got.servers.get(h))).toEqual([
      "192.0.2",
      ...Array<string>(3).fill(UNKNOWN_SERVER),
    ]);
    expect(got.failed).toBe(3);
    up = true;
    asked.length = 0;
    const again = await serversOf(hosts, opts);
    expect(asked).toEqual(hosts.slice(1));
    expect([again.fromCache, again.failed]).toEqual([1, 0]);
  });

  it("never holds a batch up: what is not answered in time is unknown", async () => {
    const { asked, fetchImpl } = dns(
      (_, signal) =>
        new Promise((_ok, fail) => signal.addEventListener("abort", () => fail(new Error("late")))),
    );
    const hosts = Array.from({ length: 40 }, (_, i) => `t${i}.example`);
    const started = Date.now();
    const got = await serversOf(hosts, { budgetMs: 100, fetchImpl, cache: new Map() });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(new Set(got.servers.values())).toEqual(new Set([UNKNOWN_SERVER]));
    expect([got.servers.size, got.failed, asked.length]).toEqual([40, 40, LOOKUPS_AT_ONCE]);
  });
});
