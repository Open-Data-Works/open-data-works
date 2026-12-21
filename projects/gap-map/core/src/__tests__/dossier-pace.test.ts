// scripts/lib/dossier-pace.mjs: the standard search runs governments in parallel by default
// (per-host politeness is the fetcher's, not the loop's); the plain pre-pass stays sequential.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const LIB = resolve(__dirname, "../../../scripts/lib/dossier-pace.mjs");

describe("dossier pace", () => {
  it("defaults to 8 governments at once for --standard and 1 otherwise", async () => {
    const m = (await import(pathToFileURL(LIB).href)) as {
      defaultConcurrency: (standard: boolean) => number;
      STANDARD_CONCURRENCY: number;
    };
    expect(m.defaultConcurrency(true)).toBe(m.STANDARD_CONCURRENCY);
    expect(m.STANDARD_CONCURRENCY).toBeGreaterThan(1);
    expect(m.defaultConcurrency(false)).toBe(1);
  });
});
