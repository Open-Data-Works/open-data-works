import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Census splits some places into several rows for one period (New York City is five boroughs), so
// a reader that takes one row shows part of the place: the site once showed 508 homes for a city
// with 19,763. Every query that reads permit units must add the rows up.
const ROOTS = ["../", "../../../workers/api/src/", "../../../workers/api/src/routes/"].map((d) =>
  join(import.meta.dirname, d),
);
const OPS = join(import.meta.dirname, "../../../ops");

/** Template literals that read units or values from the permits table. */
function permitReaders(source: string): string[] {
  return source
    .split("`")
    .filter(
      (t) => /\bFROM\s+src_census_bps\b/.test(t) && /\b(?:units|value)_(?:1|2|3_4|5p)\b/.test(t),
    );
}
/** The query with every SUM(...) and column alias taken out: none may be left. */
const unsummed = (sql: string): boolean =>
  /\b(?:units|value)_(?:1|2|3_4|5p)\b/.test(sql.replace(/SUM\([^()]*\)|\bAS \w+/g, ""));

describe("readers of src_census_bps", () => {
  it("add up every row a place has in a period", () => {
    const files = [...ROOTS, OPS].flatMap((d) =>
      readdirSync(d, { withFileTypes: true })
        .filter((f) => f.isFile() && /\.(ts|mjs)$/.test(f.name))
        .map((f) => join(d, f.name)),
    );
    const readers = files.flatMap((f) =>
      permitReaders(readFileSync(f, "utf8")).map((sql) => ({ f, sql })),
    );
    // The profile page, the fact finder and the data-wonder benchmark: the scan really finds them.
    expect(new Set(readers.map((r) => r.f.split("/").pop()))).toEqual(
      new Set(["public-site.ts", "fact-finder.ts", "data-wonder.ts"]),
    );
    expect(readers.filter((r) => unsummed(r.sql)).map((r) => r.f)).toEqual([]);
  });

  it("catches a reader that takes one row", () => {
    const bad = "x`SELECT b.units_1 FROM src_census_bps b LIMIT 1`y";
    expect(permitReaders(bad).filter(unsummed)).toHaveLength(1);
  });
});
