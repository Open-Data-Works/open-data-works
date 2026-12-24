// Takes older dated builds of the public files down, on request: the dates are named one by one, a
// first call only lists what would go, and the published build cannot be named.
import { NIGHTLY_FILE_NAMES, NIGHTLY_MANIFEST, isNightlyDate } from "./nightly-fingerprint.js";
import { NIGHTLY_WORK_STATE_KEY } from "./nightly-job.js";

/** Most dated folders in one request (each is listed and deleted in the same call). */
export const MAX_REMOVED_BUILDS = 30;

/** The request cannot be done as asked; nothing was changed. */
export class RemoveBuildsError extends Error {}

export interface RemovedBuild {
  date: string;
  /** The published files in the folder: deleted, or to be deleted. */
  files: { key: string; bytes: number }[];
  /** Anything else found there: never deleted, for a person to look at. */
  other: string[];
}

export interface RemoveBuildsResult {
  applied: boolean;
  latest: string;
  builds: RemovedBuild[];
  bytes: number;
  /** The dates index.json offers afterwards. */
  dates_left: string[];
}

async function readJson(bucket: R2Bucket, key: string): Promise<unknown> {
  const object = await bucket.get(key);
  return object ? await object.json() : null;
}

/** Every object under `date/`, however many pages the listing takes. */
async function objectsOf(
  bucket: R2Bucket,
  date: string,
): Promise<{ key: string; bytes: number }[]> {
  const out: { key: string; bytes: number }[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: `${date}/`, ...(cursor ? { cursor } : {}) });
    out.push(...page.objects.map((o) => ({ key: o.key, bytes: o.size })));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function removeNightlyBuilds(
  bucket: R2Bucket,
  input: { dates?: unknown; apply?: unknown },
): Promise<RemoveBuildsResult> {
  const { dates, apply = false } = input;
  if (typeof apply !== "boolean") throw new RemoveBuildsError("apply must be true or false");
  if (!Array.isArray(dates) || dates.length === 0 || dates.length > MAX_REMOVED_BUILDS)
    throw new RemoveBuildsError(`dates must be a list of 1 to ${MAX_REMOVED_BUILDS} dates`);
  if (!dates.every((d): d is string => typeof d === "string" && isNightlyDate(d)))
    throw new RemoveBuildsError("each date must be a calendar date, YYYY-MM-DD");
  if (new Set(dates).size !== dates.length) throw new RemoveBuildsError("a date is listed twice");

  // Without knowing the published build, none can be shown not to be it.
  const latest = (await readJson(bucket, "latest.json")) as { date?: unknown } | null;
  if (typeof latest?.date !== "string" || !isNightlyDate(latest.date))
    throw new RemoveBuildsError("latest.json names no build, so none is removed");
  const live = latest.date;
  // A newer folder is a build being made or published, never an old one.
  const notOlder = dates.filter((d) => d >= live);
  if (notOlder.length > 0)
    throw new RemoveBuildsError(
      `${notOlder.join(", ")}: not older than the published build (${live})`,
    );
  // A run copies files out of the last build and writes index.json when it publishes.
  if (await bucket.head(NIGHTLY_WORK_STATE_KEY))
    throw new RemoveBuildsError("a nightly run is under way: try again when it has published");
  const index = (await readJson(bucket, "index.json")) as { dates?: unknown } | null;
  if (!Array.isArray(index?.dates) || !index.dates.every((d) => typeof d === "string"))
    throw new RemoveBuildsError("index.json has no list of dates");
  const left = index.dates.filter((d) => !dates.includes(d));

  const builds: RemovedBuild[] = [];
  for (const date of dates) {
    const known = new Set(NIGHTLY_FILE_NAMES.map((n) => `${date}/${n}`));
    const objects = await objectsOf(bucket, date);
    builds.push({
      date,
      files: objects.filter((o) => known.has(o.key)),
      other: objects.filter((o) => !known.has(o.key)).map((o) => o.key),
    });
  }
  if (apply) {
    // Out of the list first, so no date is offered whose files are gone; then the manifests. A call
    // that stops halfway can be sent again.
    await bucket.put("index.json", `${JSON.stringify({ dates: left }, null, 2)}\n`, {
      httpMetadata: { contentType: "application/json" },
    });
    const isManifest = (key: string) => key.endsWith(`/${NIGHTLY_MANIFEST}`);
    const keys = builds.flatMap((b) => b.files.map((f) => f.key));
    for (const list of [keys.filter(isManifest), keys.filter((k) => !isManifest(k))])
      if (list.length > 0) await bucket.delete(list);
  }
  return {
    applied: apply,
    latest: live,
    builds,
    bytes: builds.flatMap((b) => b.files).reduce((sum, f) => sum + f.bytes, 0),
    dates_left: left,
  };
}
