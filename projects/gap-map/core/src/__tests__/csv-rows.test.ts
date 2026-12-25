import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib/csv-rows.mjs");
const { csvRows } = (await import(pathToFileURL(LIB).href)) as {
  csvRows: (bytes: Uint8Array) => Generator<string[]>;
};

const rows = (text: string) => [...csvRows(new TextEncoder().encode(text))];

describe("csvRows", () => {
  it("reads quotes, line breaks inside a cell and empty cells", () => {
    expect(rows('a,b,c\r\n1,"x, ""y""\r\nz",\r\n,"",3\r\n')).toEqual([
      ["a", "b", "c"],
      ["1", 'x, "y"\r\nz', ""],
      ["", "", "3"],
    ]);
  });

  it("reads the same whatever falls on the border of a chunk", () => {
    // Rows of 13 bytes with a two-byte letter, over more than two chunks of 4,000,000.
    const many = 700_000;
    let n = 0;
    for (const row of csvRows(new TextEncoder().encode('1,"é ""q""",\r\n'.repeat(many)))) {
      n++;
      if (row.length !== 3 || row[1] !== 'é "q"') throw new Error(`row ${n}: ${row.join("|")}`);
    }
    expect(n).toBe(many);
  });

  it("throws on a cut or broken file", () => {
    expect(() => rows("a,b\r\n1,2")).toThrow("after line 1");
    expect(() => rows('a,b\r\n1,"2\r\n')).toThrow("after line 1");
    expect(() => rows('a\r\n1"2\r\n')).toThrow("after line 1");
  });
});
