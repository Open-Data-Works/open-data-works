import { describe, expect, it } from "vitest";
import { NUMBER_CHECKS } from "../numbers-check.js";
import {
  RECORD_CHECKS,
  compareRecords,
  drawRecords,
  tallyRecords,
  type RecordOwners,
} from "../records-check.js";

const id = (i: number) => `OH${String(i).padStart(7, "0")}`;
const owners = (matched: [string, string, string?][], unmatched: string[]): RecordOwners => ({
  matched: new Map(matched.map(([k, government_id, how = "0"]) => [k, { government_id, how }])),
  unmatched,
});
const many = (from: number, n: number) => Array.from({ length: n }, (_, i) => id(from + i));
const kept = many(100, 200).map((k): [string, string] => [k, "111111"]);
const loose = many(1000, 300);
const before = owners(
  [...kept, [id(1), "111111"], [id(2), "111111"], [id(3), "111111", "3"]],
  [...loose, id(4)],
);
const now = owners(
  [...kept, [id(2), "222222"], [id(3), "111111", "2"], [id(4), "012345"]],
  [...loose, id(1)],
);
const draw = (seed = 20261228) => drawRecords({ now, before, seed, unmatched: 30, decoys: 10 });

describe("drawRecords", () => {
  it("takes every changed record: lost, moved, matched another way, gained", () => {
    const changed = draw().filter((r) => r.group === "changed");
    expect(Object.fromEntries(changed.map((r) => [r.id, r.shown]))).toEqual({
      [id(1)]: "none",
      [id(2)]: "222222",
      [id(3)]: "111111",
      [id(4)]: "012345",
    });
  });

  it("samples the other groups without the changed ones, the same way every time", () => {
    const rows = draw();
    expect(rows.map((r) => r.n)).toEqual(rows.map((_, i) => i + 1));
    expect(rows.filter((r) => r.group === "unmatched")).toHaveLength(30);
    expect(rows.filter((r) => r.group === "decoy")).toHaveLength(10);
    expect(new Set(rows.map((r) => r.id)).size).toBe(44);
    expect(draw()).toEqual(rows);
    expect(draw(20261229)).not.toEqual(rows);
  });

  it("does not order the list by group", () => {
    const groups = draw().map((r) => r.group);
    const runs = groups.filter((g, i) => g !== groups[i - 1]).length;
    expect(runs).toBeGreaterThan(8);
  });

  it("has no changed group without the build before", () => {
    const rows = drawRecords({ now, seed: 1, unmatched: 5, decoys: 5 });
    expect(rows.some((r) => r.group === "changed")).toBe(false);
  });
});

describe("compareRecords and tallyRecords", () => {
  const rows = draw();
  const answers = rows.map((r) => ({ n: r.n, answer: r.shown }));
  const reading = (change: Record<string, unknown>) =>
    tallyRecords(
      compareRecords(
        rows,
        answers.map((a, i) => ({ ...a, answer: change[rows[i]!.id] ?? a.answer })),
      ),
    );

  it("holds when every changed record and decoy is read as shown", () => {
    expect(reading({})).toMatchObject({ holds: true, missed: { percent: 0 } });
    // A leading zero lost to a number is the same id.
    expect(reading({ [id(4)]: 12345 }).holds).toBe(true);
  });

  it("fails for any changed record or decoy read differently, or not read", () => {
    const decoy = rows.find((r) => r.group === "decoy")!.id;
    for (const k of [id(1), id(2), id(3), id(4), decoy])
      expect(reading({ [k]: "999999" }).holds).toBe(false);
    expect(reading({ [id(2)]: "none" }).holds).toBe(false);
    expect(reading({ [id(2)]: "unreadable" }).holds).toBe(false);
  });

  it("reports a missed record without failing", () => {
    const [a, b, c] = rows.filter((r) => r.group === "unmatched").map((r) => r.id);
    const t = reading({ [a!]: "111111", [b!]: "unreadable", [c!]: "None" });
    expect(t.holds).toBe(true);
    expect(t.groups.unmatched).toEqual({ drawn: 30, judged: 29, wrong: 1 });
    expect(t.missed!.percent).toBeCloseTo(100 / 29);
  });

  it("refuses a missing, doubled or malformed answer", () => {
    expect(() => compareRecords(rows, answers.slice(1))).toThrow("record 1");
    expect(() => compareRecords(rows, [...answers, answers[0]!])).toThrow("answered twice");
    const named = answers.map((a) => (a.n === 2 ? { n: 2, answer: "CITY OF RENO" } : a));
    expect(() => compareRecords(rows, named)).toThrow("record 2");
  });
});

describe("RECORD_CHECKS", () => {
  it("belongs to datasets that have a check of their values", () => {
    for (const dataset of Object.keys(RECORD_CHECKS))
      expect(NUMBER_CHECKS[dataset]?.rules.length).toBeGreaterThan(0);
  });

  it("refuses to run without the built file", () => {
    expect(() => RECORD_CHECKS["sewage"]!.owners({})).toThrow("built file is missing");
  });
});
