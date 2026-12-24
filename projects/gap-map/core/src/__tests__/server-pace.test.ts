import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib/server-pace.mjs");

describe("lib/server-pace.mjs", () => {
  interface Pace {
    serverOf: (host: string) => Promise<string>;
    refused: (host: string) => Promise<void>;
    stopped: (host: string) => Promise<boolean>;
    refusals: Record<string, string[]>;
    turn: (host: string, delayMs?: number) => Promise<void>;
  }
  const setUp = async (addresses: Record<string, string[]>, share: object | null = null) => {
    const { serverPace } = (await import(pathToFileURL(LIB).href)) as {
      serverPace: (o: object) => Pace;
    };
    const waits: number[] = [];
    const pace = serverPace({
      minDelayMs: 2000,
      share,
      resolve: (h: string) =>
        addresses[h]
          ? Promise.resolve(addresses[h])
          : Promise.reject(
              Object.assign(new Error(h), {
                code: h.startsWith("busy") ? "EAI_AGAIN" : "ENOTFOUND",
              }),
            ),
      now: () => 1000,
      wait: (ms: number) => (waits.push(ms), Promise.resolve()),
    });
    return { pace, waits };
  };
  it("spaces requests to one server, whichever of its sites they are for", async () => {
    const { pace, waits } = await setUp({ a: ["9", "1"], b: ["1", "9"], c: ["2"] });
    for (const host of ["a", "b", "c", "a"]) await pace.turn(host);
    expect(waits).toEqual([2000, 4000]);
  });
  it("waits as many times longer as there are runs on the server, and says which it asks", async () => {
    const used: string[] = [];
    const { pace, waits } = await setUp(
      { a: ["1"], b: ["2"] },
      { use: (s: string) => used.push(s), others: (s: string) => (s === "1" ? 2 : 0) },
    );
    for (const host of ["a", "a", "b", "b"]) await pace.turn(host);
    expect(waits).toEqual([6000, 2000]);
    expect(used).toEqual(["1", "1", "2", "2"]);
  });
  it("keeps a site's own longer delay, without holding up the server's other sites for it", async () => {
    const { pace, waits } = await setUp({ a: ["1"], b: ["1"] });
    await pace.turn("a", 10_000);
    await pace.turn("b");
    await pace.turn("a", 10_000);
    expect(waits).toEqual([2000, 10_000]);
  });
  it("takes neighbouring addresses, and all of Squarespace's, for one server", async () => {
    const { serverKey } = (await import(pathToFileURL(LIB).href)) as {
      serverKey: (address: string) => string;
    };
    expect(serverKey("69.16.237.158")).toBe(serverKey("69.16.237.57"));
    expect(serverKey("69.16.237.158")).not.toBe(serverKey("69.16.238.158"));
    expect(serverKey("198.185.159.144")).toBe(serverKey("198.49.23.145"));
    expect(serverKey("127.0.0.10")).not.toBe(serverKey("127.0.0.11"));
  });
  it("stops a server at the second of its sites that refuses, www. or not being one site", async () => {
    const { pace } = await setUp({
      a: ["5.5.5.1"],
      "www.a": ["5.5.5.1"],
      b: ["5.5.5.9"],
      c: ["6"],
    });
    await pace.refused("a");
    await pace.refused("www.a");
    expect(await pace.stopped("b")).toBe(false);
    await pace.refused("b");
    expect([await pace.stopped("a"), await pace.stopped("c")]).toEqual([true, false]);
    expect(pace.refusals).toEqual({ "5.5.5": ["a", "b"] });
  });
  it("puts sites whose lookup keeps failing on one server, after five tries", async () => {
    const { pace, waits } = await setUp({});
    const waited = [5000, 10_000, 15_000, 20_000];
    expect(await pace.serverOf("busy1")).toBe(await pace.serverOf("busy2"));
    expect(waits).toEqual([...waited, ...waited]);
  });
  it("takes a name that does not exist for its own server", async () => {
    const { pace, waits } = await setUp({});
    expect(await pace.serverOf("x")).toBe("x");
    await pace.turn("x", 0);
    await pace.turn("y");
    await pace.turn("x");
    expect(waits).toEqual([2000]);
  });
  it("hands out one site of a server at a time, the others going ahead", async () => {
    const { serverQueue } = (await import(pathToFileURL(LIB).href)) as {
      serverQueue: (
        items: string[],
        hostOf: (item: string) => string | null,
        pace: Pace,
      ) => Promise<{ next: () => Promise<{ item: string; done: () => void } | null> }>;
    };
    const { pace } = await setUp({ a: ["1"], b: ["1"], c: ["2"] });
    const queue = await serverQueue(["a", "b", "c", "x"], (h) => (h === "x" ? null : h), pace);
    const first = await queue.next();
    expect([first?.item, (await queue.next())?.item, (await queue.next())?.item]).toEqual([
      "a",
      "c",
      "x",
    ]);
    let second: string | undefined;
    const waiting = queue.next().then((turn) => (second = turn?.item));
    await new Promise((r) => setTimeout(r, 20));
    expect(second).toBeUndefined();
    first?.done();
    await waiting;
    expect(second).toBe("b");
    expect(await queue.next()).toBeNull();
  });
});
