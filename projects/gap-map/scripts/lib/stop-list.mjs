// The hosts that refused us in the last day, kept in one file so the next command does not ask
// again. check-fetch.mjs is run many times in one hand check, so a stop that ends with the process
// is not enough: on 2026-12-23 two readers went on asking hosts that had refused, one command at a
// time.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const STOP_LIST_FILE = join(tmpdir(), "odw-stopped-hosts.json");
/** How long a refusal is kept: a rate limit passes, and a later day may ask once more. */
export const STOP_HOURS = 24;

const recent = (list, now) =>
  Object.fromEntries(
    Object.entries(list).filter(([, s]) => now - Date.parse(s?.at) < STOP_HOURS * 3_600_000),
  );

/** `{host: {status, url, at}}` of the last STOP_HOURS; a missing file is an empty list. */
export function readStops(file = STOP_LIST_FILE, now = Date.now()) {
  if (!existsSync(file)) return {};
  let list;
  try {
    list = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // Never read as "nobody refused": the caller must not start.
    throw new Error(`${file} cannot be read; delete it only if no host refused us in the last day`);
  }
  return recent(list, now);
}

/** Adds `stops` to the file, keeping what another command wrote meanwhile. */
export function saveStops(stops, file = STOP_LIST_FILE, now = Date.now()) {
  const kept = readStops(file, now);
  if (Object.keys(stops).every((h) => h in kept)) return;
  // Written beside and moved, so another command never reads half a file.
  const part = `${file}.${process.pid}`;
  writeFileSync(part, JSON.stringify({ ...recent(stops, now), ...kept }, null, 1));
  renameSync(part, file);
}
