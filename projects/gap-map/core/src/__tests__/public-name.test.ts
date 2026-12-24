// The public texts name us "Open Data Works". Earlier names stay out of what a page can show.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../../..");
const DIRS = ["core/src", "workers/api/src", "workers/site/src", "workers/site/public"];
const list = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === "__tests__" ? [] : list(join(dir, e.name));
    return /\.(ts|js|json|html|css)$/.test(e.name) ? [join(ROOT, dir, e.name)] : [];
  });
/** The old names as a reader would see them. Ids (civic-directory) and robots.txt names are not. */
const OLD = /\bCivic ?(?:Directory|Ledger)\b(?!["/])/g;

/** A file without its comment lines, which no reader sees. */
const shown = (f: string) => readFileSync(f, "utf8").replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");

describe("our public name", () => {
  it("has no old name in the cards, pages or answers", () => {
    const files = DIRS.flatMap(list);
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((f) =>
      [...shown(f).matchAll(OLD)].map(([said]) => `${relative(ROOT, f)}: ${said}`),
    );
    expect(found).toEqual([]);
    expect("so CivicDirectory does not show them".match(OLD)).not.toBeNull();
  });
});
