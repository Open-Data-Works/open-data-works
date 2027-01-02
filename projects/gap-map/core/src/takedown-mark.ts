/**
 * When a name was last removed on request (takedowns.ts), kept in R2 beside the public files. During
 * the daily backup the database cannot be asked, and the site shows pages it kept earlier
 * (workers/site/src/edge-cache.ts): never one made before this time. It holds a time, nothing else.
 * @module
 */

/** In the exports bucket; the site serves only named files, never this one. */
export const TAKEDOWN_MARK_KEY = "takedown-latest.json";
/**
 * The mark is written before the takedown and set this far ahead, so it is later than any page read
 * before the takedown was stored, also with clocks that differ.
 */
export const TAKEDOWN_MARK_AHEAD_MS = 5 * 60 * 1000;

const body = (at: Date) => JSON.stringify({ at: at.toISOString() });
const json = { httpMetadata: { contentType: "application/json" } };

/** Before a takedown is stored. A failed write throws: then nothing may be taken down yet. */
export async function markTakedown(bucket: R2Bucket, now: Date): Promise<void> {
  await bucket.put(TAKEDOWN_MARK_KEY, body(new Date(now.getTime() + TAKEDOWN_MARK_AHEAD_MS)), json);
}

/** The first mark, or a lost one: without it the site shows no kept page. Never replaces one. */
export async function ensureTakedownMark(bucket: R2Bucket, now: Date): Promise<void> {
  await bucket.put(TAKEDOWN_MARK_KEY, body(now), { ...json, onlyIf: { etagDoesNotMatch: "*" } });
}

/** The mark in milliseconds. Throws when it is missing or cannot be read. */
export async function latestTakedown(bucket: R2Bucket): Promise<number> {
  const object = await bucket.get(TAKEDOWN_MARK_KEY);
  const value = await object?.json<{ at?: unknown } | null>();
  const at = Date.parse(String(value?.at));
  if (Number.isNaN(at)) throw new Error("no time of the latest takedown");
  return at;
}
