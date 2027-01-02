/**
 * The coverage counts (GET /v1/coverage), counted once a day by the api's cron and kept in R2. They
 * read about 490,000 rows, so a page view must never start them (outage of 2026-12-24, where a page
 * that counted on each open is the likely cause).
 * @module
 */
import { publicCoverage, type Coverage, type CoverageItem } from "./public-site.js";
import { V1_MEETING_PAGES } from "./release-v1.js";

/** In the exports bucket, beside latest.json; the site serves only named files, never this one. */
export const COVERAGE_KEY = "coverage.json";

/** After the nightly files start (04:45 UTC) and clear of the 05:17 sweep. */
export const COVERAGE_COUNT_UTC = { hour: 5, minute: 43 } as const;
/** With nothing stored (a first deploy) or nothing readable, it is counted on these minutes. */
export const COVERAGE_MISSING_EVERY_MINUTES = 5;

/**
 * When a count last started, written before it reads anything: with a busy database or no answer
 * from R2, the next try waits. Just under an hour, so the hourly daily try is not skipped.
 */
export const COVERAGE_ATTEMPT_KEY = "coverage-attempt.json";
export const COVERAGE_RETRY_MS = 55 * 60 * 1000;

export interface StoredCoverage extends Coverage {
  /** When it was counted, ISO UTC. */
  as_of: string;
}

/**
 * Meetings read from governments' own pages. Which of them are public takes the export's own gate, so
 * their governments are not counted again here: the last published files' manifest has the number.
 */
const OWN_SITE_MEETINGS = {
  key: "meetings_own_site",
  label: "with meetings read from their own website, some of them also on a platform",
} as const;

async function ownSiteMeetingsItem(bucket: R2Bucket): Promise<CoverageItem | null> {
  const latest = (await readJson(bucket, "latest.json")) as { date?: unknown } | null;
  if (typeof latest?.date !== "string") return null;
  const manifest = (await readJson(bucket, `${latest.date}/manifest.json`)) as {
    files?: { tables?: { table?: unknown; governments?: unknown }[] }[];
  } | null;
  const count = (manifest?.files ?? [])
    .flatMap((f) => f.tables ?? [])
    .find((t) => t.table === V1_MEETING_PAGES.name)?.governments;
  return typeof count === "number" ? { ...OWN_SITE_MEETINGS, count } : null;
}

function isStoredCoverage(x: unknown): x is StoredCoverage {
  const c = x as StoredCoverage | null;
  return (
    typeof c?.as_of === "string" &&
    typeof c.total === "number" &&
    Array.isArray(c.items) &&
    c.items.every((i) => typeof i?.count === "number")
  );
}

/** The object's JSON, or null when there is none or it is not JSON. A failed read throws. */
async function readJson(bucket: R2Bucket, key: string): Promise<unknown> {
  const object = await bucket.get(key);
  if (!object) return null;
  try {
    return await object.json();
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/** The last count, or null when there is none (or it is not one). */
export async function storedCoverage(bucket: R2Bucket): Promise<StoredCoverage | null> {
  const value = await readJson(bucket, COVERAGE_KEY);
  return isStoredCoverage(value) ? value : null;
}

/**
 * The cron's part: true when it counted. An older count is replaced once a day; one that fails is
 * tried again about an hour later, and the older count stays meanwhile.
 */
export async function refreshCoverage(
  db: D1Database,
  bucket: R2Bucket,
  now: Date,
): Promise<boolean> {
  const daily =
    now.getUTCHours() >= COVERAGE_COUNT_UTC.hour &&
    now.getUTCMinutes() === COVERAGE_COUNT_UTC.minute;
  const ifMissing = now.getUTCMinutes() % COVERAGE_MISSING_EVERY_MINUTES === 3;
  if (!daily && !ifMissing) return false;
  const last = await storedCoverage(bucket);
  if (last && !(daily && last.as_of.slice(0, 10) < now.toISOString().slice(0, 10))) return false;
  const attempt = (await readJson(bucket, COVERAGE_ATTEMPT_KEY)) as { at?: unknown } | null;
  const since = now.getTime() - Date.parse(String(attempt?.at));
  if (since >= 0 && since < COVERAGE_RETRY_MS) return false;
  await bucket.put(COVERAGE_ATTEMPT_KEY, JSON.stringify({ at: now.toISOString() }));
  const counted = await publicCoverage(db);
  // Beside the platforms' count; left out when no published file says it.
  const own = await ownSiteMeetingsItem(bucket);
  if (own) counted.items.splice(counted.items.findIndex((i) => i.key === "meetings") + 1, 0, own);
  const value: StoredCoverage = { as_of: now.toISOString(), ...counted };
  await bucket.put(COVERAGE_KEY, JSON.stringify(value), {
    httpMetadata: { contentType: "application/json" },
  });
  return true;
}
