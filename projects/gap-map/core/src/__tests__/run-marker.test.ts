import { describe, expect, it } from "vitest";
import {
  RUN_MARKER_EXPIRY_MINUTES,
  RUN_MARKER_FLOW,
  RUN_MARKER_REFRESH_MINUTES,
  RUN_MARKER_STATUSES,
  endRunMarker,
  holdRunMarker,
  parseRunMarker,
} from "../run-marker.js";
import { migratedD1 } from "./sqlite-d1.js";

const A = { runId: "aaaaaaaa-0000-4000-8000-000000000000", script: "a.mjs" };
const B = { runId: "bbbbbbbb-0000-4000-8000-000000000000", script: "b.mjs" };
const START = Date.parse("2026-12-23T01:00:00.000Z");
const at = (minutes: number) => new Date(START + minutes * 60_000);

describe("the run marker", () => {
  it("goes to one run, and names it to the other", async () => {
    const { db } = await migratedD1();
    expect(await holdRunMarker(db, A, at(0))).toMatchObject({ held: true });
    await holdRunMarker(db, A, at(2));
    expect(await holdRunMarker(db, B, at(3))).toEqual({
      held: false,
      holder: { script: "a.mjs", since: at(0).toISOString(), lastSeen: at(2).toISOString() },
      expiryMinutes: RUN_MARKER_EXPIRY_MINUTES,
    });
  });

  it("is one per subject: a fact finder's run and a load do not see each other", async () => {
    const { db } = await migratedD1();
    expect(await holdRunMarker(db, A, at(0))).toMatchObject({ held: true });
    expect(await holdRunMarker(db, B, at(1), "facts")).toMatchObject({ held: true });
    const C = { runId: "cccccccc-0000-4000-8000-000000000000", script: "c.mjs" };
    expect(await holdRunMarker(db, C, at(2), "facts")).toMatchObject({ held: false });
    expect(await endRunMarker(db, B.runId, at(3))).toBe(false); // it holds no marker of the loads
    expect(await endRunMarker(db, B.runId, at(3), "facts")).toBe(true);
    expect(await holdRunMarker(db, C, at(4))).toMatchObject({ held: false });
    expect(await holdRunMarker(db, C, at(4), "facts")).toMatchObject({ held: true });
  });

  it("goes to one of two that ask at once", async () => {
    const { db } = await migratedD1();
    const both = await Promise.all([A, B].map((run) => holdRunMarker(db, run, at(0))));
    expect(both.filter((a) => a.held)).toHaveLength(1);
  });

  it("goes to a run that asks twice at once, before it has it and after it lapsed", async () => {
    const { db } = await migratedD1();
    const twice = (run: typeof A, minutes: number) =>
      Promise.all([1, 2].map(() => holdRunMarker(db, run, at(minutes))));
    expect((await twice(A, 0)).map((a) => a.held)).toEqual([true, true]);
    await holdRunMarker(db, B, at(20));
    await endRunMarker(db, B.runId, at(21));
    expect((await twice(A, 22)).map((a) => a.held)).toEqual([true, true]);
  });

  it("is not taken again by a refresh that arrives after the run's end", async () => {
    const { db } = await migratedD1();
    await holdRunMarker(db, A, at(0));
    await endRunMarker(db, A.runId, at(1));
    expect(await holdRunMarker(db, A, at(1))).toMatchObject({ held: false });
    expect(await holdRunMarker(db, B, at(1))).toMatchObject({ held: true });
  });

  it("is free once ended, and only its own run ends it", async () => {
    const { db } = await migratedD1();
    await holdRunMarker(db, A, at(0));
    expect(await endRunMarker(db, B.runId, at(1))).toBe(false);
    expect(await holdRunMarker(db, B, at(1))).toMatchObject({ held: false });
    expect(await endRunMarker(db, A.runId, at(2))).toBe(true);
    expect(await holdRunMarker(db, B, at(2))).toMatchObject({ held: true });
  });

  it("is free when a killed run was last seen long enough ago, not before", async () => {
    const { db } = await migratedD1();
    await holdRunMarker(db, A, at(0));
    expect(await holdRunMarker(db, B, at(RUN_MARKER_EXPIRY_MINUTES - 0.1))).toMatchObject({
      held: false,
    });
    expect(await holdRunMarker(db, B, at(RUN_MARKER_EXPIRY_MINUTES))).toMatchObject({ held: true });
    // The late one learns it, and neither its refresh nor its end touches the other's.
    expect(await holdRunMarker(db, A, at(11))).toMatchObject({
      held: false,
      holder: { script: "b.mjs" },
    });
    expect(await endRunMarker(db, A.runId, at(11))).toBe(false);
    // Once that one is over, a run still going has it again, and it shows.
    await endRunMarker(db, B.runId, at(12));
    expect(await holdRunMarker(db, A, at(13))).toMatchObject({ held: true });
    expect(await holdRunMarker(db, B, at(14))).toMatchObject({ held: false });
  });

  it("keeps a lapsed marker nobody took, with its start", async () => {
    const { db } = await migratedD1();
    await holdRunMarker(db, A, at(0));
    expect(await holdRunMarker(db, A, at(30))).toMatchObject({
      held: true,
      holder: { since: at(0).toISOString() },
    });
  });

  it("writes only the statuses it lists, one row a run", async () => {
    const { db, sqlite } = await migratedD1();
    await holdRunMarker(db, A, at(0));
    await holdRunMarker(db, A, at(2));
    await endRunMarker(db, A.runId, at(3));
    await holdRunMarker(db, B, at(4));
    const rows = sqlite
      .prepare(`SELECT status FROM flow_runs WHERE flow = ? ORDER BY id`)
      .all(RUN_MARKER_FLOW);
    expect(rows).toEqual([{ status: "ended" }, { status: "running" }]);
    for (const r of rows) expect(RUN_MARKER_STATUSES).toContain(r.status);
  });

  it("survives several refreshes that fail", () => {
    expect(RUN_MARKER_EXPIRY_MINUTES / RUN_MARKER_REFRESH_MINUTES).toBeGreaterThanOrEqual(5);
  });

  it("refuses a body that is no run", () => {
    expect(parseRunMarker(A)).toEqual(A);
    for (const bad of [null, {}, { ...A, runId: "x" }, { ...A, script: "a b" }, { runId: A.runId }])
      expect(parseRunMarker(bad)).toHaveProperty("error");
  });
});
