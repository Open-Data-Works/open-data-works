import { describe, expect, it } from "vitest";
import { R2TransientError, isR2InternalError, putWithRetry } from "../r2-put.js";

const internal = () =>
  new Error("put: We encountered an internal error. Please try again. (10001)");

/** A bucket whose put throws the queued errors in order, then succeeds. */
function bucket(errors: Error[]) {
  const puts: { key: string; value: unknown }[] = [];
  const b = {
    put: async (key: string, value: unknown) => {
      puts.push({ key, value });
      const e = errors.shift();
      if (e) throw e;
      return { key } as unknown as R2Object;
    },
  } as unknown as R2Bucket;
  return { b, puts };
}

describe("isR2InternalError", () => {
  it("knows R2's internal error by its code", () => {
    expect(isR2InternalError(internal())).toBe(true);
    expect(isR2InternalError("put failed (10001)")).toBe(true);
    expect(isR2InternalError(new Error("put: Unauthorized (10002)"))).toBe(false);
    expect(isR2InternalError(new Error("timeout"))).toBe(false);
    expect(isR2InternalError(undefined)).toBe(false);
  });
});

describe("putWithRetry", () => {
  it("puts once when R2 answers", async () => {
    const { b, puts } = bucket([]);
    await expect(putWithRetry(b, "k", "v", undefined, 0)).resolves.toMatchObject({ key: "k" });
    expect(puts).toHaveLength(1);
  });

  it("tries once more, the same key and bytes, after an internal error", async () => {
    const { b, puts } = bucket([internal()]);
    await expect(putWithRetry(b, "k", "v", undefined, 0)).resolves.toMatchObject({ key: "k" });
    expect(puts).toEqual([
      { key: "k", value: "v" },
      { key: "k", value: "v" },
    ]);
  });

  it("gives up after the second internal error with an R2TransientError", async () => {
    const { b, puts } = bucket([internal(), internal(), internal()]);
    const err = await putWithRetry(b, "sources/x/a.json", "v", undefined, 0).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(R2TransientError);
    expect((err as R2TransientError).errorKind).toBe("r2_transient");
    expect((err as Error).message).toContain("sources/x/a.json");
    expect(puts).toHaveLength(2);
  });

  it("waits before the retry", async () => {
    const { b } = bucket([internal()]);
    const t0 = Date.now();
    await putWithRetry(b, "k", "v", undefined, 60);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
  });

  it("throws any other error at once, without a retry", async () => {
    const { b, puts } = bucket([new Error("put: Unauthorized (10002)")]);
    await expect(putWithRetry(b, "k", "v", undefined, 0)).rejects.toThrow(/10002/);
    expect(puts).toHaveLength(1);
  });

  it("throws a different second error as it is", async () => {
    const { b } = bucket([internal(), new Error("put: too big (10003)")]);
    const err = await putWithRetry(b, "k", "v", undefined, 0).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(R2TransientError);
    expect((err as Error).message).toContain("10003");
  });
});
