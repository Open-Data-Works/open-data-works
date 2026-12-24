import { describe, expect, it } from "vitest";
import { PAGE_TITLE_MAX, plainName, readableText, removeNames } from "../removed-names.js";

const M = "[x]";

describe("removeNames", () => {
  it("knows letters that are written two ways", () => {
    // pr-gate: allow (invented names)
    for (const [name, page] of [
      ["Jo Vexstraße", "JO VEXSTRASSE"],
      ["Jo Vexstrasse", "Jo Vexstra&szlig;e"],
      ["Bjørn Vexar", "Bjorn Vexar"],
      ["Łuk Vexar", "Luk Vexar"],
      ["Ann Vexfield", "Ann Vex\ufb01eld"], // pr-gate: allow (invented name)
      ["Ann Vex-Frayne", "Ann Vex−Frayne"], // pr-gate: allow (invented name)
      ["Ann Vexar", "Ann\u00a0\u200b\n Vexar"], // pr-gate: allow (invented name)
    ] as const)
      expect(removeNames(`Permit, ${page}, lot 2`, [name], M)).toBe(`Permit, ${M}, lot 2`);
  });

  it("leaves the text around a name, and a longer word, as they are", () => {
    const text = "Ñandú “Café” – Annex Lee, Ann Leeds; Ann Lee’s, Ann Lee."; // pr-gate: allow (invented names)
    const name = "Ann Lee"; // pr-gate: allow (invented name)
    expect(removeNames(text, [name], M)).toBe(`Ñandú “Café” – Annex Lee, Ann Leeds; ${M}’s, ${M}.`);
    expect(removeNames(text, ["", "\u200b", "$&", "("], M)).toBe(text);
    expect(removeNames("Zoe\u0301 Vex, e\u0301tude", ["Zoe Vex"], M)).toBe(`${M}, e\u0301tude`); // pr-gate: allow (invented name)
  });

  it("does not turn a text into HTML", () => {
    for (const t of ["&lt;b&gt;", "&#60;b&#62;", "&amp;#60;b", "AT&amp;T"])
      expect(readableText(t)).not.toContain("<");
  });

  it("is quick on long texts and many names", () => {
    const names = Array.from({ length: 50 }, (_, i) => `a a a a a a a a${i}`);
    const start = performance.now();
    removeNames("a ".repeat(2500), names, M);
    removeNames("&".repeat(5000), names, M);
    removeNames(" ".repeat(PAGE_TITLE_MAX * 10) + "&amp;".repeat(1000), names, M);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("has nothing to look for in a word without a letter or digit", () => {
    expect(["\u200b", "&shy;", "\u0301", "--"].map(plainName)).toEqual(["", "", "", ""]);
  });
});
