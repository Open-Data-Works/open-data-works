import { describe, expect, it, vi } from "vitest";
import { COVERAGE_KEY, refreshCoverage, storedCoverage } from "../stored-coverage.js";

function setup(stored?: string) {
  const objects = new Map(stored === undefined ? [] : [[COVERAGE_KEY, stored]]);
  const bucket = {
    get: (k: string) =>
      Promise.resolve(
        objects.has(k)
          ? { json: () => Promise.resolve().then(() => JSON.parse(objects.get(k)!) as unknown) }
          : null,
      ),
    put: (k: string, v: string) => Promise.resolve(void objects.set(k, v)),
  } as unknown as R2Bucket;
  const first = vi.fn(() => Promise.resolve({ n: 3 }));
  const db = { prepare: () => ({ first }) } as unknown as D1Database;
  const tick = (iso: string) => refreshCoverage(db, bucket, new Date(iso));
  return { bucket, first, tick, objects };
}
const yesterday = JSON.stringify({ as_of: "2026-12-23T05:43:00.000Z", total: 1, items: [] });

describe("the day's coverage counts", () => {
  it("counts once a day at 05:43 UTC, and not on any other minute", async () => {
    const { tick, first, bucket } = setup(yesterday);
    for (const t of ["00:43", "04:43", "05:03", "05:42", "05:44"])
      expect(await tick(`2026-12-24T${t}:00Z`), t).toBe(false);
    expect(first).not.toHaveBeenCalled();
    expect(await tick("2026-12-24T05:43:00Z")).toBe(true);
    expect(await storedCoverage(bucket)).toMatchObject({
      as_of: "2026-12-24T05:43:00.000Z",
      total: 3,
    });
    expect(await tick("2026-12-24T06:43:00Z")).toBe(false);
  });

  it("keeps the older count when counting fails, and tries again an hour later", async () => {
    const { tick, first, objects } = setup(yesterday);
    first.mockRejectedValueOnce(new Error("D1 DB is overloaded"));
    await expect(tick("2026-12-24T05:43:00Z")).rejects.toThrow("overloaded");
    expect(objects.get(COVERAGE_KEY)).toBe(yesterday);
    expect(await tick("2026-12-24T05:48:00Z")).toBe(false);
    expect(await tick("2026-12-24T06:43:00Z")).toBe(true);
  });

  it("counts within five minutes when nothing readable is stored", async () => {
    for (const stored of [undefined, "{", '{"total":1}']) {
      const { tick } = setup(stored);
      expect(await tick("2026-12-24T12:02:00Z")).toBe(false);
      expect(await tick("2026-12-24T12:03:00Z")).toBe(true);
      expect(await tick("2026-12-24T12:08:00Z")).toBe(false);
    }
  });

  it("does not count every five minutes while nothing can be stored: once an hour", async () => {
    for (const broken of ["database", "bucket"]) {
      const { tick, first, bucket } = setup();
      if (broken === "database") first.mockRejectedValue(new Error("D1 DB is overloaded"));
      else {
        const put = bucket.put.bind(bucket);
        bucket.put = ((k: string, v: string) =>
          k === COVERAGE_KEY ? Promise.reject(new Error("R2 down")) : put(k, v)) as never;
      }
      let tries = 0;
      const from = Date.parse("2026-12-24T12:00:00Z");
      for (let m = 0; m < 24 * 60; m++)
        await tick(new Date(from + m * 60_000).toISOString()).catch(() => tries++);
      expect(tries, broken).toBeGreaterThan(20);
      expect(tries, broken).toBeLessThanOrEqual(27);
    }
  });

  it("counts nothing when the attempt cannot be noted, or a stored count cannot be read", async () => {
    const a = setup();
    a.bucket.put = () => Promise.reject(new Error("R2 down"));
    await expect(a.tick("2026-12-24T12:03:00Z")).rejects.toThrow("R2 down");
    const b = setup(yesterday);
    b.bucket.get = (() =>
      Promise.resolve({ json: () => Promise.reject(new Error("stream cut")) })) as never;
    await expect(b.tick("2026-12-24T12:03:00Z")).rejects.toThrow("stream cut");
    expect(a.first).not.toHaveBeenCalled();
    expect(b.first).not.toHaveBeenCalled();
  });
});
