import { describe, expect, it } from "vitest";
import { isD1Overloaded } from "../d1-overload.js";

describe("isD1Overloaded", () => {
  it("recognises D1's overload error, as an Error or a string", () => {
    const msg =
      "D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.";
    expect(isD1Overloaded(new Error(msg))).toBe(true);
    expect(isD1Overloaded(msg)).toBe(true);
  });

  it("leaves every other error alone", () => {
    expect(isD1Overloaded(new Error("D1_ERROR: no such table: x"))).toBe(false);
    expect(isD1Overloaded(new Error("d1 down"))).toBe(false);
    expect(isD1Overloaded(undefined)).toBe(false);
  });
});
