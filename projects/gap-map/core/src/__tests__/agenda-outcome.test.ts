import { describe, expect, it } from "vitest";
import {
  OUTCOME_READINGS,
  outcomeReading,
  outcomeSentence,
  outcomeSource,
  passedShareNote,
  publicOutcomeReading,
} from "../agenda-outcome.js";
import { FORMS } from "./outcome-forms.js";

describe("outcomeReading: a stored outcome is the motion's, not the item's", () => {
  it("has forms for every reading", () => {
    expect(Object.keys(FORMS).sort()).toEqual([...OUTCOME_READINGS].sort());
  });

  for (const [reading, actions] of Object.entries(FORMS))
    for (const action of actions)
      it(`passed + "${action}" is ${reading}`, () => {
        expect(outcomeReading("passed", action)).toBe(reading);
      });

  it("a failed motion whose action also says failed is one record, not a contradiction", () => {
    expect(outcomeReading("failed", "Motion Failed")).toBe("plain");
    expect(outcomeReading("failed", "Denied")).toBe("against");
    expect(outcomeReading("failed", "amend")).toBe("subsidiary");
  });

  it("is plain with no action, no outcome, or one that is not a result", () => {
    expect(outcomeReading("passed", null)).toBe("plain");
    expect(outcomeReading("passed", " ")).toBe("plain");
    expect(outcomeReading(null, "Denied")).toBe("plain");
    expect(outcomeReading("other", "Tabled")).toBe("plain");
  });
});

describe("an outcome our loader read from the action's words", () => {
  it("is never said to be a motion's result, nor a motion to deny that failed", () => {
    expect(outcomeSource("failed", "action: Denied")).toBe("action");
    expect(outcomeSource("failed", "Fail")).toBe("platform");
    expect(outcomeSource("passed", "passFail=1")).toBe("platform");
    expect(outcomeSource("passed", null)).toBe("platform");
    for (const [outcome, action] of [
      ["failed", "Denied"],
      ["failed", "The report was accepted; the order was denied without prejudice."],
      ["passed", "Approved"],
    ] as const)
      expect(outcomeSentence(outcome, action, "action")).toBe(
        `The platform gives no motion result. We read the recorded action as “${outcome}”`,
      );
    expect(publicOutcomeReading("failed", "Denied", "action")).toBe("plain");
    expect(publicOutcomeReading("failed", "Denied", "platform")).toBe("against");
    expect(publicOutcomeReading(null, "Denied", "action")).toBeNull();
  });
});

it("a pass counted from the votes, and an unclear flag, are said to be so", () => {
  expect(outcomeSource("passed", "passFail=-1")).toBe("vote");
  expect(outcomeSource("other", "passFail=-1")).toBe("platform");
  expect(outcomeSource("failed", "passFail=0")).toBe("vote");
  expect(outcomeSentence("failed", "Approve", "vote")).toMatch(/more members voted against it/);
  expect(outcomeSentence("passed", "approve", "vote")).toMatch(
    /^The platform's own result is unclear/,
  );
  expect(outcomeSentence("other", "approve")).toMatch(/^Unclear: the platform marks it/);
});

describe("outcomeSentence", () => {
  it("never says the item passed", () => {
    for (const outcome of ["passed", "failed", "other"])
      for (const action of [null, ...Object.values(FORMS).flat()]) {
        const s = outcomeSentence(outcome, action);
        expect(s).toMatch(/^(The motion (passed|failed)|Unclear: |Recorded as )/);
      }
    expect(outcomeSentence(null, "Denied")).toBeNull();
  });

  it("says a passed motion was to deny, and a contradiction is unclear", () => {
    expect(outcomeSentence("passed", "denied")).toBe(
      "The motion passed, and it was a motion to deny or reject",
    );
    expect(outcomeSentence("passed", "FAILED")).toMatch(/^Unclear: /);
  });
});

describe("passedShareNote", () => {
  it("speaks up only when the share is more than half away from the audited 1.9%", () => {
    for (const n of [10, 19, 28])
      expect(passedShareNote({ passed: 1000, not_approved: n })).toBeNull();
    for (const n of [0, 9, 29])
      expect(passedShareNote({ passed: 1000, not_approved: n })).not.toBeNull();
    expect(passedShareNote({ passed: 0, not_approved: 0 })).toBeNull();
  });
});
