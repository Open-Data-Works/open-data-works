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
});
