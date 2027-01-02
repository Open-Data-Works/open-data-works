import { describe, expect, it } from "vitest";
import {
  TAKEDOWN_MARK_AHEAD_MS,
  TAKEDOWN_MARK_KEY,
  ensureTakedownMark,
  latestTakedown,
  markTakedown,
} from "../takedown-mark.js";

/** An R2 bucket that keeps text and honours a put for a missing object only. */
function fakeBucket() {
  const kept = new Map<string, string>();
  const bucket = {
    get: (key: string) => Promise.resolve(kept.has(key) ? new Response(kept.get(key)) : null),
    put: (key: string, text: string, opts?: { onlyIf?: { etagDoesNotMatch?: string } }) => {
      if (opts?.onlyIf?.etagDoesNotMatch === "*" && kept.has(key)) return Promise.resolve(null);
      kept.set(key, text);
      return Promise.resolve({});
    },
  };
  return { kept, bucket: bucket as unknown as R2Bucket };
}
const now = new Date("2026-12-24T12:00:00Z");
const later = new Date("2026-12-24T13:00:00Z");

describe("the time of the latest takedown", () => {
  it("is later than any page read before the takedown was stored", async () => {
    const { bucket } = fakeBucket();
    await markTakedown(bucket, now);
    expect(await latestTakedown(bucket)).toBe(now.getTime() + TAKEDOWN_MARK_AHEAD_MS);
  });

  it("is made when there is none, and never replaced by the hourly check", async () => {
    const { bucket } = fakeBucket();
    await ensureTakedownMark(bucket, now);
    expect(await latestTakedown(bucket)).toBe(now.getTime());
    await markTakedown(bucket, now);
    await ensureTakedownMark(bucket, later);
    expect(await latestTakedown(bucket)).toBe(now.getTime() + TAKEDOWN_MARK_AHEAD_MS);
  });

  it("throws when missing or not a time, so no kept page is shown", async () => {
    const { bucket, kept } = fakeBucket();
    await expect(latestTakedown(bucket)).rejects.toThrow("no time");
    for (const text of ["{}", '{"at":"soon"}', "null", "<html>"]) {
      kept.set(TAKEDOWN_MARK_KEY, text);
      await expect(latestTakedown(bucket)).rejects.toThrow();
    }
  });
});
