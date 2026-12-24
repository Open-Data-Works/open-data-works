import { describe, expect, it } from "vitest";
import {
  MAX_SERVERS_IN_USE,
  SERVER_USE_EXPIRY_SECONDS,
  SERVER_USE_FLOW,
  WAIT_HOURS,
  busyServers,
  cronTurns,
  noteServerUse,
  parseServerUse,
  serverUseStatus,
} from "../server-use.js";
import { migratedD1 } from "./sqlite-d1.js";

const id = (c: string) => `${c.repeat(8)}-0000-4000-8000-000000000000`;
const run = (c: string, servers: string[], group = c) => ({
  runId: id(c),
  group: id(group),
  script: `${c}.mjs`,
  servers,
});
const at = (seconds: number) => new Date(Date.parse("2026-12-24T01:00:00Z") + seconds * 1000);
const rows = (sqlite: Awaited<ReturnType<typeof migratedD1>>["sqlite"]) =>
  sqlite.prepare(`SELECT id FROM flow_runs WHERE flow = '${SERVER_USE_FLOW}'`).all().length;

describe("noteServerUse", () => {
  it("tells a run which servers the others ask, and by how many runs", async () => {
    const { db } = await migratedD1();
    expect(await noteServerUse(db, run("a", ["192.0.2", "192.0.3"]), at(0))).toEqual(new Map());
    const seen = await noteServerUse(db, run("b", ["192.0.2"]), at(10));
    expect([...seen]).toEqual([
      ["192.0.2", 1],
      ["192.0.3", 1],
    ]);
    const third = await noteServerUse(db, run("c", []), at(20));
    expect(third.get("192.0.2")).toBe(2);
    // What a run no longer says it asks is free.
    await noteServerUse(db, run("a", []), at(30));
    expect([...(await noteServerUse(db, run("c", []), at(40)))]).toEqual([["192.0.2", 1]]);
  });

  it("does not take the scripts of one run for strangers, and counts them once", async () => {
    const { db } = await migratedD1();
    await noteServerUse(db, run("a", ["192.0.2"], "e"), at(0));
    expect((await noteServerUse(db, run("b", ["192.0.2"], "e"), at(1))).size).toBe(0);
    expect((await noteServerUse(db, run("c", []), at(2))).get("192.0.2")).toBe(1);
  });

  it("forgets a killed run by itself and gives its row to the next one", async () => {
    const { db, sqlite } = await migratedD1();
    await noteServerUse(db, run("a", ["192.0.2"]), at(0));
    await noteServerUse(db, run("b", []), at(1));
    expect(rows(sqlite)).toBe(2);
    const late = SERVER_USE_EXPIRY_SECONDS + 5;
    expect((await noteServerUse(db, run("c", []), at(late))).size).toBe(0);
    expect((await noteServerUse(db, run("d", ["192.0.4"]), at(late))).size).toBe(0);
    expect(rows(sqlite)).toBe(2);
    // A run that comes back after its row was taken gets one again.
    expect([...(await noteServerUse(db, run("a", ["192.0.2"]), at(late + 1)))]).toEqual([
      ["192.0.4", 1],
    ]);
    expect(rows(sqlite)).toBe(3);
  });
});

describe("cronTurns", () => {
  const S = "192.0.2";
  const H = 3600;
  const stats = { serverLookups: 3, serverLookupsFailed: 1 };
  /** A load that asks S goes on, and the cron ticks: what the load hears, and the cron's status. */
  const setUp = async () => {
    const { db, sqlite } = await migratedD1();
    const load = (s: number) => noteServerUse(db, run("a", [S]), at(s));
    const tick = async (s: number) => {
      const turns = await cronTurns(db, at(s));
      const busy = turns.busyServer(S);
      await turns.finish(stats);
      return busy;
    };
    return { db, sqlite, load, tick };
  };

  it("lets a site wait, and after a day says so, then has its turn for an hour", async () => {
    const { load, tick } = await setUp();
    const D = WAIT_HOURS * H;
    await load(0);
    expect(await tick(1)).toBe(true);
    await load(D - 60);
    expect(await tick(D - 59)).toBe(true);
    expect((await load(D - 30)).size).toBe(0);
    // Due: it is announced first, and not used before the load can have heard.
    expect(await tick(D + 1)).toBe(true);
    expect([...(await load(D + 30))]).toEqual([[S, 1]]);
    expect(await tick(D + 60)).toBe(true);
    await load(D + 120);
    expect(await tick(D + 125)).toBe(false);
    for (let s = D + 200; s < D + H; s += 100) {
      await load(s);
      expect(await tick(s + 1), String(s)).toBe(false);
    }
    // The hour is over: the wait starts again, and the load has the server to itself.
    for (let s = D + H; s < D + H + 300; s += 100) {
      await load(s);
      await tick(s + 1);
    }
    expect((await load(D + H + 310)).size).toBe(0);
    expect(await tick(D + H + 311)).toBe(true);
  });

  it("says it again when the runs may have forgotten: its row had expired", async () => {
    const { load, tick } = await setUp();
    const D = WAIT_HOURS * H;
    await load(0);
    await tick(1);
    await load(D);
    await tick(D + 1);
    await load(D + 600);
    expect(await tick(D + 601)).toBe(true);
    await load(D + 720);
    expect(await tick(D + 725)).toBe(false);
  });

  it("knows how many runs are there, and nothing waits once they are gone", async () => {
    const { db, load, tick } = await setUp();
    await load(0);
    await noteServerUse(db, run("b", [S]), at(1));
    expect((await cronTurns(db, at(2))).runsOn(S)).toBe(2);
    await tick(2);
    expect((await serverUseStatus(db, at(3))).cron!.waiting).toEqual([
      { server: S, since: at(2).toISOString() },
    ]);
    expect(await tick(H)).toBe(false);
    expect((await serverUseStatus(db, at(H))).cron!.waiting).toEqual([]);
  });

  it("keeps one row, with the day's look-ups, and shows who is on", async () => {
    const { db, sqlite, load, tick } = await setUp();
    expect(await serverUseStatus(db, at(0))).toEqual({ runs: [], cron: null });
    await load(0);
    await tick(1);
    await tick(2);
    expect(await serverUseStatus(db, at(3))).toMatchObject({
      runs: [{ script: "a.mjs", servers: 1 }],
      cron: { day: "2026-12-24", lookups: 6, failed: 2, lastSeen: at(2).toISOString() },
    });
    expect(rows(sqlite)).toBe(2);
    await tick(24 * H);
    expect((await serverUseStatus(db, at(24 * H))).cron).toMatchObject({ lookups: 3, failed: 1 });
  });

  it("never stops a tick when the database does not answer", async () => {
    const fail = () => Promise.reject(new Error("overloaded"));
    const stmt = { bind: () => stmt, all: fail, first: fail, run: fail };
    const turns = await cronTurns({ prepare: () => stmt } as unknown as D1Database);
    expect(turns.busyServer(S)).toBe(false);
    await expect(turns.finish(stats)).resolves.toBeUndefined();
  });
});

describe("busyServers", () => {
  it("knows a server by its name or an address on it, and nothing when it cannot read", async () => {
    const { db } = await migratedD1();
    await noteServerUse(db, run("a", ["192.0.2"]), at(0));
    const busy = await busyServers(db, at(5));
    expect(["192.0.2", "192.0.2.7", "192.0.3"].map(busy)).toEqual([true, true, false]);
    const down = {
      prepare: () => ({ bind: () => ({ all: () => Promise.reject(new Error("overloaded")) }) }),
    } as unknown as D1Database;
    expect((await busyServers(down))("192.0.2")).toBe(false);
  });
});

describe("parseServerUse", () => {
  it("takes a run's own words and refuses anything else", () => {
    const good = run("a", ["192.0.2", "squarespace", "town.example"]);
    expect(parseServerUse(good)).toEqual(good);
    for (const bad of [
      null,
      { ...good, runId: "x" },
      { ...good, group: undefined },
      { ...good, script: "a b" },
      { ...good, servers: "192.0.2" },
      { ...good, servers: ["https://town.example/"] },
      { ...good, servers: Array(MAX_SERVERS_IN_USE + 1).fill("a") },
    ])
      expect(parseServerUse(bad)).toHaveProperty("error");
  });
});
