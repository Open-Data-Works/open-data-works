import { describe, expect, it } from "vitest";
import { OUTCOME_READINGS, outcomeReading, outcomeSentence } from "../agenda-outcome.js";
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
