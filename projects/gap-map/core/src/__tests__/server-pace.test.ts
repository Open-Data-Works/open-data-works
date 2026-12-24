import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib/server-pace.mjs");

describe("lib/server-pace.mjs", () => {
  interface Pace {
    serverOf: (host: string) => Promise<string>;
    turn: (host: string, delayMs?: number) => Promise<void>;
  }
  const setUp = async (addresses: Record<string, string[]>) => {
    const { serverPace } = (await import(pathToFileURL(LIB).href)) as {
      serverPace: (o: object) => Pace;
    };
    const waits: number[] = [];
    const pace = serverPace({
      minDelayMs: 2000,
      resolve: (h: string) =>
        addresses[h] ? Promise.resolve(addresses[h]) : Promise.reject(new Error("ENOTFOUND")),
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
  it("keeps a site's own longer delay, without holding up the server's other sites for it", async () => {
    const { pace, waits } = await setUp({ a: ["1"], b: ["1"] });
    await pace.turn("a", 10_000);
    await pace.turn("b");
    await pace.turn("a", 10_000);
    expect(waits).toEqual([2000, 10_000]);
  });
  it("takes a name it cannot look up for its own server", async () => {
    const { pace, waits } = await setUp({});
    expect(await pace.serverOf("x")).toBe("x");
    await pace.turn("x", 0);
    await pace.turn("y");
    await pace.turn("x");
    expect(waits).toEqual([2000]);
  });
});
