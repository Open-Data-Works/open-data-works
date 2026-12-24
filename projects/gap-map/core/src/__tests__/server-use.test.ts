import { describe, expect, it } from "vitest";
import {
  MAX_SERVERS_IN_USE,
  SERVER_USE_EXPIRY_SECONDS,
  SERVER_USE_FLOW,
  busyServers,
  noteServerUse,
  parseServerUse,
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
