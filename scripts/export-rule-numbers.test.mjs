import assert from "node:assert/strict";
import { test } from "node:test";
import { reusedNumbers } from "./export-rule-numbers.mjs";

const pack = (rules, tables) => ({ rules, tables });

test("a pack whose files changed under a number the base has is named", () => {
  const base = { meetings: pack("export_rules=5", { meetings: "a", pages: "b" }) };
  const mine = { meetings: pack("export_rules=5", { meetings: "a", pages: "c" }) };
  assert.deepEqual(reusedNumbers(base, mine), ["meetings"]);
  mine.meetings.rules = "export_rules=6";
  assert.deepEqual(reusedNumbers(base, mine), []);
});

test("an unchanged pack, a new pack and another order of tables pass", () => {
  const base = { a: pack("r=1", { x: "1", y: "2" }) };
  const mine = { a: pack("r=1", { y: "2", x: "1" }), b: pack("r=1", { z: "3" }) };
  assert.deepEqual(reusedNumbers(base, mine), []);
});

test("a table added to a pack under the same number is named", () => {
  const base = { a: pack("r=1", { x: "1" }) };
  assert.deepEqual(reusedNumbers(base, { a: pack("r=1", { x: "1", y: "2" }) }), ["a"]);
});
