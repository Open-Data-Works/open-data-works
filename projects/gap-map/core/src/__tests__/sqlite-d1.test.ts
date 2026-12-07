import { describe, expect, it } from "vitest";
import { D1_LIKE_PATTERN_MAX_BYTES, migratedD1 } from "./sqlite-d1.js";

// The test database must refuse what D1 refuses, or a query passes here and fails in production.
describe("migratedD1 LIKE", () => {
  const like = async (value: string | null, pattern: string | null, escape?: string) => {
    const { db } = await migratedD1();
    const sql =
      escape === undefined ? `SELECT ?1 LIKE ?2 AS m` : `SELECT ?1 LIKE ?2 ESCAPE ?3 AS m`;
    const args = escape === undefined ? [value, pattern] : [value, pattern, escape];
    return db
      .prepare(sql)
      .bind(...args)
      .first<number | null>("m");
  };

  it("refuses a pattern over D1's 50 bytes, as D1 does", async () => {
    const at = "x".repeat(D1_LIKE_PATTERN_MAX_BYTES);
    expect(await like(at, at)).toBe(1);
    await expect(like(at, `${at}%`)).rejects.toThrow(/pattern too complex/);
    // Bytes, not characters: 26 two-byte characters are 52 bytes.
    await expect(like("é", "é".repeat(26))).rejects.toThrow(/pattern too complex/);
    // The length is checked before NULLs, as in SQLite.
    await expect(like(null, `${at}%`)).rejects.toThrow(/pattern too complex/);
  });

  it("keeps SQLite's LIKE rules: %, _, ASCII-only case folding, ESCAPE, NULL", async () => {
    expect(await like("https://a.gov/x", "https://a.gov/%")).toBe(1);
    expect(await like("HTTPS://A.GOV/x", "https://a.gov/%")).toBe(1);
    expect(await like("ab", "a_")).toBe(1);
    expect(await like("abc", "a_")).toBe(0);
    expect(await like("a.c", "a.c")).toBe(1);
    expect(await like("abc", "a.c")).toBe(0);
    expect(await like("a(b)[c]*", "a(b)[c]*")).toBe(1);
    expect(await like("line1\nline2", "line1%")).toBe(1);
    expect(await like("É", "é")).toBe(0); // SQLite folds ASCII only
    expect(await like("50%", "50!%", "!")).toBe(1);
    expect(await like("500", "50!%", "!")).toBe(0);
    expect(await like("a!", "a!", "!")).toBe(0); // a trailing escape matches nothing
    expect(await like(null, "a")).toBeNull();
    expect(await like("a", null)).toBeNull();
  });
});
