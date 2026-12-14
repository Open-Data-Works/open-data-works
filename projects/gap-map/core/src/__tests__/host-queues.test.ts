import { describe, expect, it } from "vitest";
import { hostQueues, runHostQueues } from "../host-queues.js";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("hostQueues", () => {
  it("groups by host in first-seen order and keeps each host's items in order", () => {
    const items = ["a1", "b1", "a2", "c1", "b2"];
    const q = hostQueues(items, (s) => s[0]!);
    expect([...q.keys()]).toEqual(["a", "b", "c"]);
    expect([...q.values()]).toEqual([["a1", "a2"], ["b1", "b2"], ["c1"]]);
  });

  it("is empty for no items", () => {
    expect(hostQueues([], () => "x").size).toBe(0);
  });

  it("puts an item whose host cannot be found in its own queue, never with another host", () => {
    const q = hostQueues(["a1", "?1", "?2"], (s) => (s[0] === "?" ? null : s[0]!));
    expect([...q.values()]).toEqual([["a1"], ["?1"], ["?2"]]);
  });
});

describe("runHostQueues", () => {
  it("runs at most `slots` hosts at once and never two items of one host at once", async () => {
    const items = ["a1", "a2", "a3", "b1", "b2", "c1", "d1", "d2", "e1"];
    const q = hostQueues(items, (s) => s[0]!);
    const busy = new Set<string>();
    let maxBusy = 0;
    const order: string[] = [];
    await runHostQueues(q, 3, async (item) => {
      const host = item[0]!;
      expect(busy.has(host)).toBe(false);
      busy.add(host);
      maxBusy = Math.max(maxBusy, busy.size);
      await tick(5);
      order.push(item);
      busy.delete(host);
    });
    expect(maxBusy).toBe(3);
    expect(order.sort()).toEqual([...items].sort());
    // Each host's items in their order.
    for (const h of "abcde") {
      const mine = order.filter((i) => i[0] === h);
      expect(mine).toEqual(items.filter((i) => i[0] === h));
    }
  });

  it("with one slot runs every item in sequence", async () => {
    const order: string[] = [];
    await runHostQueues(
      hostQueues(["a1", "b1", "a2"], (s) => s[0]!),
      1,
      async (i) => {
        await tick(1);
        order.push(i);
      },
    );
    expect(order).toEqual(["a1", "a2", "b1"]);
  });

  it("starts the longest queue first, equal ones in first-seen order", async () => {
    const started: string[] = [];
    await runHostQueues(
      hostQueues(["a1", "b1", "b2", "b3", "c1", "d1", "d2"], (s) => s[0]!),
      1,
      async (i) => {
        started.push(i);
        await Promise.resolve();
      },
    );
    expect(started).toEqual(["b1", "b2", "b3", "d1", "d2", "a1", "c1"]);
  });

  it("keeps going after an item throws, and reports it", async () => {
    const done: string[] = [];
    const failed: string[] = [];
    await runHostQueues(
      hostQueues(["a1", "a2", "b1"], (s) => s[0]!),
      2,
      async (i) => {
        if (i === "a1") throw new Error("boom");
        done.push(i);
      },
      (i, err) => failed.push(`${i}:${(err as Error).message}`),
    );
    expect(done.sort()).toEqual(["a2", "b1"]);
    expect(failed).toEqual(["a1:boom"]);
  });

  it("refuses a slot count that is not a positive integer", async () => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      await expect(runHostQueues(new Map(), bad, async () => undefined)).rejects.toThrow(/slots/);
    }
  });

  it("does nothing for no queues", async () => {
    let calls = 0;
    await runHostQueues(new Map(), 4, async () => {
      calls++;
    });
    expect(calls).toBe(0);
  });
});
