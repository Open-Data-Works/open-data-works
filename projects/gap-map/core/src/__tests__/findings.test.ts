import { describe, expect, it } from "vitest";
import {
  FINDINGS,
  FINDING_MIN_AGREEMENT,
  FINDING_MIN_SAMPLE,
  findingProblems,
  type Finding,
} from "../findings.js";

describe("findings registry (golden path: one registry renders /findings)", () => {
  it("has the ready findings of rounds 1 and 2, with unique ids", () => {
    expect(FINDINGS.map((f) => f.id)).toEqual([
      "f1-unanimous",
      "f2-datacenters",
      "f3-no-website",
      "f4-essentials",
      "f5-split-votes",
      "f6-meeting-times",
      "f7-council-cadence",
    ]);
  });

  it.each(FINDINGS.map((f) => [f.id, f] as const))(
    "%s has every part, a hand check at the floor, and a true Wilson interval",
    (_id, f) => {
      expect(findingProblems(f)).toEqual([]);
      expect(f.sample.n).toBeGreaterThanOrEqual(FINDING_MIN_SAMPLE);
      expect(f.sample.agree / f.sample.n).toBeGreaterThanOrEqual(FINDING_MIN_AGREEMENT);
    },
  );

  it("refuses a finding that is missing parts or falls below the floor", () => {
    const base = FINDINGS[0]!;
    const bad = (patch: Partial<Finding>) => findingProblems({ ...base, ...patch });
    expect(bad({ question: "" })).toContain("question is empty");
    expect(bad({ coverage: " " })).toContain("coverage is empty");
    expect(bad({ sql: "" })).toContain("sql is empty");
    expect(bad({ caveats: [] })).toContain("no caveats");
    expect(bad({ readAt: "Dec 18" })).toContain("readAt is not YYYY-MM-DD");
    expect(bad({ sample: { ...base.sample, n: 29, agree: 29 } }).join()).toContain("below 30");
    expect(
      bad({ sample: { ...base.sample, n: 40, agree: 35, wilson95: [0, 1] } }).join(),
    ).toContain("agreement is below");
    expect(bad({ sample: { ...base.sample, wilson95: [1, 2] } }).join()).toContain("Wilson");
  });

  it("never claims more than the data shows", () => {
    const text = JSON.stringify(FINDINGS).toLowerCase();
    // A moratorium item is not an adopted moratorium.
    expect(text).not.toMatch(/adopted a moratorium|governments adopted|moratoriums? adopted/);
    // The findings that count agenda items or meetings say whose.
    for (const id of [
      "f1-unanimous",
      "f2-datacenters",
      "f5-split-votes",
      "f6-meeting-times",
      "f7-council-cadence",
    ]) {
      const f = FINDINGS.find((x) => x.id === id)!;
      expect(`${f.answer} ${f.coverage}`).toMatch(/we index|indexed|loaded/);
    }
  });

  it("names no individual: only governments appear (Desk ruling odw-no-private-names)", () => {
    const text = JSON.stringify(FINDINGS);
    expect(text).not.toMatch(/person_name|councilmember|mayor [A-Z]/i);
  });
});
