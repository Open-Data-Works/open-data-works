// The hosts that refused us in the last day, kept on disk so no other command asks them again.
// check-fetch.mjs is run many times in one hand check, so a stop that ends with the process is not
// enough: on 2026-12-23 two readers went on asking hosts that had refused, one command at a time.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const STOP_LIST_DIR = join(tmpdir(), "odw-stopped-hosts");
/** How long a refusal is kept: a rate limit passes, and a later day may ask once more. */
export const STOP_HOURS = 24;

/**
 * What one refusal ends: the host with or without "www.", and for CivicClerk, whose tenants are
 * one service, every tenant.
 */
export const serviceOf = (host) =>
  /(^|\.)civicclerk\.com$/i.test(host)
    ? "civicclerk.com"
    : host.toLowerCase().replace(/^www\./, "");

/**
 * The shared list, for createPoliteFetcher's `stopList`. One file per service, so commands running
 * at once never lose each other's entries, and each look reads the disk, so a long run sees what
 * another command met meanwhile.
 */
export function stopList(dir = STOP_LIST_DIR, clock = Date.now) {
  mkdirSync(dir, { recursive: true });
  const fileOf = (service) => join(dir, `${encodeURIComponent(service)}.json`);
  const added = [];
  return {
    /** `{status, url, at}` of a refusal in the last STOP_HOURS, or null. */
    get(service) {
      let text;
      try {
        text = readFileSync(fileOf(service), "utf8");
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
      const stop = JSON.parse(text);
      return clock() - Date.parse(stop.at) < STOP_HOURS * 3_600_000 ? stop : null;
    },
    add(service, stop) {
      added.push(stop);
      // Written beside and moved, so another command never reads half a file.
      const part = `${fileOf(service)}.${process.pid}`;
      writeFileSync(part, JSON.stringify(stop));
      renameSync(part, fileOf(service));
    },
    /**
     * One line for the end of a run, or "". A host that refused only its robots.txt used to be
     * read, as RFC 9309 allows; the count shows what the stricter rule costs. Whether its pages
     * would have answered is not known: they are not asked.
     */
    summary() {
      const robots = added.filter((s) => /\/robots\.txt$/.test(s.url)).length;
      return added.length === 0
        ? ""
        : `${added.length} host(s) refused us in this run, ${robots} at robots.txt; not asked again for a day\n`;
    },
  };
}
