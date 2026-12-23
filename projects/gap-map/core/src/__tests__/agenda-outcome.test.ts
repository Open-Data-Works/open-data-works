import { describe, expect, it } from "vitest";
import { OUTCOME_READINGS, outcomeReading, outcomeSentence } from "../agenda-outcome.js";

// Action texts are the platforms' own forms (2026-12-23 nightly file), without names.
const FORMS: Record<string, string[]> = {
  against: [
    "Denied",
    "DENIED BY THE COMMITTEE",
    "Denial per staff recommendation",
    "Deny",
    "disallow",
    "DISALLOWED AND INDEFINITELY POSTPONED",
    "RECOMMENDED FOR  DISALLOWANCE  & INDEF. POSTPONEMENT",
    "recommended for denial",
    "Recommend to Council to Deny - Public Hearing",
    "Motion to Recommend Denial of the Rezoning Request",
    "Move to deny the preliminary plat",
    "Approve to Deny",
    "REJECTED",
    "Adv and Do Not Pass",
    "Rec. Deny",
    "Not approve",
    "RECOMMENDED TO BE NOT ADOPTED",
  ],
  put_off: [
    "Refer",
    "REFER TO COMMITTEE",
    "table",
    "Continue Public Hearing",
    "Defer to October 28, 2026",
    "recommended for deferral",
    "Motion to postpone",
    "Withdrawn",
    "HELD TO CALL OF THE CHAIR",
    "Full cycle deferral per staff recommendation",
    "Laid on the table",
    "Continue to a date uncertain",
  ],
  subsidiary: [
    "to waive reading of the text",
    "Waive the 2nd reading",
    "Amended by substitution",
    "Amended and Laid Over for Final Adoption",
    "amended",
    "Move to Amend",
    "Close the public hearing",
    "suspension",
    "reconsider",
  ],
  contradicts: ["FAILED", "Failed", "NOT ADOPTED", "item failed", "On The Reasons - FAIL"],
  plain: [
    "approved",
    "Adopt",
    "recommended for approval",
    "Adjourn",
    "Close the public hearing and approve",
    "Approved and referred",
    "Denied in part, granted in part",
    "Reject All Bids",
    "Approve the rejection of the bid",
    "Adopt Resolution No. 1 denying the appeal",
    "Approve Dental Rates with No Increase",
    "continue negotiating",
    "Continue the contract",
    "Continue with the current law firm",
    "Hold a public hearing on January 5",
    "Amend the fee schedule",
    "Waive the bidding policy to buy equipment",
    "Substitute recommended for adoption",
    "Closed the bidding process and accept the sole bid",
    "Close the public hearing and adopt",
    "Received and filed",
  ],
};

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
