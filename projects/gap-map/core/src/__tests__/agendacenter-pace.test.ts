import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib/agendacenter-pace.mjs");

/** When each host is asked, in ms, all of them wanting to go at once; `failures`: look-ups refused. */
async function askedAt(hosts: string[], addresses: Record<string, string>, failures = 0) {
  const { agendaCenterPace } = (await import(pathToFileURL(LIB).href)) as {
    agendaCenterPace: (o: object) => { turn: (host: string) => Promise<void> };
  };
  let clock = 0;
  const waiting: { at: number; go: () => void }[] = [];
  const tries: Record<string, number> = {};
  const pace = agendaCenterPace({
    minDelayMs: 2000,
    resolve: (h: string) => {
      tries[h] = (tries[h] ?? 0) + 1;
      return addresses[h] && tries[h] > failures
        ? Promise.resolve([addresses[h]])
        : Promise.reject(new Error("EREFUSED"));
    },
    now: () => clock,
    wait: (ms: number) => new Promise<void>((go) => waiting.push({ at: clock + ms, go })),
  });
  const at: number[] = [];
  const all = Promise.all(hosts.map((h) => pace.turn(h).then(() => at.push(clock))));
  let done = false;
  void all.then(() => (done = true));
  while (!done) {
    await new Promise((r) => setImmediate(r));
    waiting.sort((a, b) => a.at - b.at);
    const next = waiting.shift();
    if (next) {
      clock = next.at;
      next.go();
    }
  }
  return { at, tries };
}
const gaps = (at: number[]) => at.slice(1).map((t, i) => t - at[i]!);

describe("lib/agendacenter-pace.mjs", () => {
  it("leaves 2 seconds between requests to one server, and none between two servers", async () => {
    const { at } = await askedAt(["a", "b", "c"], { a: "1.1.1.1", b: "1.1.1.1", c: "2.2.2.2" });
    expect(at).toEqual([0, 0, 2000]);
  });
  it("asks one vendor's block once a second, and each address in it every 2 seconds", async () => {
    const hosts = Array.from({ length: 6 }, (_, i) => `h${i}`);
    const { at } = await askedAt(
      hosts,
      Object.fromEntries(hosts.map((h, i) => [h, `208.90.19${i % 2}.${i}`])),
    );
    expect(at).toEqual([0, 1000, 2000, 3000, 4000, 5000]);
    const one = await askedAt(["a", "b", "c"], {
      ...{ a: "208.90.188.1", b: "208.90.188.1", c: "208.90.188.1" },
    });
    expect(Math.min(...gaps(one.at))).toBeGreaterThanOrEqual(2000);
  });
  it("tries a refused look-up again", async () => {
    const { at, tries } = await askedAt(["a", "b"], { a: "1.1.1.1", b: "2.2.2.2" }, 2);
    expect(tries).toEqual({ a: 3, b: 3 });
    expect(gaps(at)).toEqual([0]);
  });
  it("gives the sites it cannot look up one lane together: never no pace", async () => {
    const { at, tries } = await askedAt(["a", "b", "c"], {});
    expect(tries).toEqual({ a: 4, b: 4, c: 4 });
    expect(gaps(at)).toEqual([2000, 2000]);
  });
  it("takes an IP address as it is, with no look-up", async () => {
    const { at, tries } = await askedAt(["127.0.0.1", "127.0.0.2", "127.0.0.1"], {});
    expect(tries).toEqual({});
    expect(at).toEqual([0, 0, 2000]);
  });
});
