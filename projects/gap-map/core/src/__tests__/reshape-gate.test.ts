import { describe, expect, it } from "vitest";
import {
  LOSS_VERDICTS,
  RESHAPE_GATE,
  lossesOutsideGate,
  mergeSectionMoves,
  movesBeyondGate,
  reshapeGateOf,
  reshapeGateProblem,
} from "../reshape-gate.js";
import type { LossVerdict, LostSection, ReshapeGate } from "../reshape-gate.js";

const losses = (n: number): LostSection[] =>
  Array.from({ length: n }, (_, i) => ({
    meetingId: 1 + Math.floor(i / 3),
    vendorItemId: String(100 + i),
    snapshotId: 7,
    tenant: "example",
    before: "SECTION",
  }));
const run = { platform: "legistar", keepDropped: true };
const gateOf = (n: number, complete = true) =>
  reshapeGateOf({ ...run, complete, seed: 5, moves: [], lost: losses(n) });
const judged = (g: ReshapeGate, wrong: number): ReshapeGate => ({
  ...g,
  sample: g.sample.map((x, i) => ({ ...x, verdict: i < wrong ? "wrong" : "right" })),
});

describe("reshapeGateOf", () => {
  it("draws the same seeded sample whatever order the losses come in", () => {
    const a = gateOf(80);
    const b = reshapeGateOf({
      ...run,
      complete: true,
      seed: 5,
      moves: [],
      lost: losses(80).reverse(),
    });
    expect(a).toEqual(b);
    expect(a.sample).toHaveLength(RESHAPE_GATE.sample);
    expect(a.lost).toHaveLength(80);
    expect(a.sample.every((x) => x.verdict === null)).toBe(true);
  });

  it("takes every loss when there are fewer than the sample", () => {
    expect(gateOf(4).sample).toHaveLength(4);
  });
});

describe("reshapeGateProblem", () => {
  it("passes at 95% right and refuses below", () => {
    expect(reshapeGateProblem(judged(gateOf(80), 1), run)).toBeNull();
    expect(reshapeGateProblem(judged(gateOf(80), 2), run)).toMatch(/28 of 30/);
  });

  it("passes a dry run that loses nothing", () => {
    expect(reshapeGateProblem(gateOf(0), run)).toBeNull();
  });

  it("refuses unread rows, partial runs, another platform or mode, and anything else", () => {
    expect(reshapeGateProblem(gateOf(80), run)).toMatch(/30 sampled losses have no verdict/);
    const odd = judged(gateOf(80), 0);
    odd.sample[0]!.verdict = "correct" as LossVerdict;
    expect(reshapeGateProblem(odd, run)).toMatch(/1 sampled losses have no verdict/);
    expect(reshapeGateProblem(judged(gateOf(80, false), 0), run)).toMatch(/every meeting/);
    const ok = judged(gateOf(80), 0);
    expect(reshapeGateProblem(ok, { ...run, platform: "civicclerk" })).toMatch(/legistar/);
    expect(reshapeGateProblem(ok, { ...run, keepDropped: false })).toMatch(/keep-dropped/);
    expect(reshapeGateProblem(null, run)).toBe("not a gate file");
    expect(reshapeGateProblem({}, run)).toBe("not a gate file");
  });

  it("refuses a sample with rows taken out, repeated or not among the losses", () => {
    const g = judged(gateOf(80), 0);
    expect(reshapeGateProblem({ ...g, sample: g.sample.slice(1) }, run)).toMatch(/30 different/);
    expect(reshapeGateProblem({ ...g, sample: [...g.sample.slice(1), g.sample[1]!] }, run)).toMatch(
      /30 different/,
    );
    const other = { ...g.sample[0]!, vendorItemId: "none" };
    expect(reshapeGateProblem({ ...g, sample: [other, ...g.sample.slice(1)] }, run)).toMatch(
      /30 different/,
    );
  });

  it("knows both verdicts", () => {
    expect([...LOSS_VERDICTS]).toEqual(["right", "wrong"]);
  });
});

describe("section moves", () => {
  it("adds pages up per tenant, most losses first", () => {
    expect(
      mergeSectionMoves([
        [{ tenant: "a", lost: 0, moved: 5, gained: 0, dropped: 0 }],
        [
          { tenant: "b", lost: 2, moved: 0, gained: 0, dropped: 0 },
          { tenant: "a", lost: 1, moved: 1, gained: 3, dropped: 0 },
        ],
      ]),
    ).toEqual([
      { tenant: "b", lost: 2, moved: 0, gained: 0, dropped: 0 },
      { tenant: "a", lost: 1, moved: 6, gained: 3, dropped: 0 },
    ]);
  });

  it("names tenants an apply changes more than the dry run did", () => {
    const m = { tenant: "a", lost: 0, moved: 5, gained: 0, dropped: 0 };
    expect(movesBeyondGate({ moves: [m] }, [m])).toEqual([]);
    expect(movesBeyondGate({ moves: [m] }, [{ ...m, moved: 6 }])).toEqual(["a"]);
    expect(movesBeyondGate({ moves: [m] }, [{ ...m, dropped: 1 }])).toEqual(["a"]);
    expect(movesBeyondGate({ moves: [] }, [m])).toEqual(["a"]);
  });

  it("names the losses a gate's dry run did not list", () => {
    const [a, b] = losses(2);
    expect(lossesOutsideGate({ lost: gateOf(1).lost }, [a!, b!])).toEqual([b]);
  });
});
