#!/usr/bin/env node
// Fetch pages and documents for a hand check (an accuracy sample read against the official page),
// with the crawlers' etiquette: our real User-Agent, robots.txt read and obeyed BEFORE every
// request (each redirect hop included), at least 2 s per host (or its Crawl-delay), walls recorded
// and never worked around, no cookies or credentials. A URL robots.txt disallows is never fetched.
//
//   node projects/gap-map/scripts/check-fetch.mjs --out DIR URL [URL ...]
//   node projects/gap-map/scripts/check-fetch.mjs --out DIR --urls FILE   (one URL per line)
//       [--max-bytes 30000000]   (larger answers stop being read: too_large)
//       [--min-delay-ms 5000]    (wait at least this long per host, when asked to go slower
//                                 than the 2 s floor; robots' Crawl-delay still wins if longer)
//       [--stops DIR]           (the shared list of hosts that refused us, lib/stop-list.mjs)
//
// The first 401, 403, 429 or wall page from a host, robots.txt included, ends that host for this
// command and every later one for a day: its other URLs answer host_stopped and nothing is sent.
// Record such a page as "could not check"; do not look for another way in.
//
// Writes each body to DIR/<n>.<ext> and DIR/fetch.json ([{url, outcome, status?, file?,
// contentType?, fetchedAt?}]);
// outcome is fetched | robots | robots_unreachable | robots_crawl_delay | wall_<status> |
// http_<status> | no_answer | too_many_redirects | host_stopped. Why it exists: on 2026-12-02 a hand check fetched
// Legistar agenda PDFs from legistar1.com / legistar2.granicus.com with curl before reading their
// robots.txt, which disallows every crawler. Legistar items are checked through
// webapi.legistar.com instead (civic-essentials skill, "Agenda items").
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import { createPoliteFetcher, extensionOf, MAX_BYTES_DEFAULT } from "./lib/polite-fetch.mjs";
import { clientRefusals } from "./lib/platform-refusal.mjs";
import { serviceOf, stopList } from "./lib/stop-list.mjs";

const args = process.argv.slice(2);
const outDir = option(args, "out", undefined);
const urlsFile = option(args, "urls", undefined);
const maxBytesArg = option(args, "max-bytes", undefined);
const MAX_BYTES = maxBytesArg === undefined ? MAX_BYTES_DEFAULT : Number(maxBytesArg);
const stopsDir = option(args, "stops", undefined);
const minDelayArg = option(args, "min-delay-ms", undefined);
const MIN_DELAY = minDelayArg === undefined ? 0 : Number(minDelayArg);
if (!Number.isInteger(MIN_DELAY) || MIN_DELAY < 0) {
  process.stderr.write("--min-delay-ms must be a non-negative integer\n");
  process.exit(2);
}
if (!Number.isInteger(MAX_BYTES) || MAX_BYTES < 1) {
  process.stderr.write("--max-bytes must be a positive integer\n");
  process.exit(2);
}
if (!outDir) {
  process.stderr.write("--out DIR is required\n");
  process.exit(2);
}
const skip = new Set([
  "--out",
  outDir,
  "--urls",
  urlsFile,
  "--max-bytes",
  maxBytesArg,
  "--min-delay-ms",
  minDelayArg,
  "--stops",
  stopsDir,
]);
const urls = [
  ...args.filter((a) => !skip.has(a) && /^https?:\/\//.test(a)),
  ...(urlsFile
    ? readFileSync(urlsFile, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^https?:\/\//.test(l))
    : []),
];
mkdirSync(outDir, { recursive: true });

const refusals = stopList(stopsDir);
const { politeFetch } = createPoliteFetcher({
  maxBytes: MAX_BYTES,
  minDelayMs: MIN_DELAY,
  stopOnRefusal: true,
  serviceOf,
  stopList: refusals,
  refusedBefore: await refusingSites(args, { urls }),
  shared: clientRefusals(args),
});

const results = [];
for (const [n, url] of urls.entries()) {
  const out = await politeFetch(url);
  const entry = { url, outcome: out.outcome };
  if (out.blockedUrl && out.blockedUrl !== url) entry.blockedUrl = out.blockedUrl;
  if (out.body) {
    const ext = extensionOf(out.contentType, out.finalUrl);
    entry.file = `${n}.${ext}`;
    entry.finalUrl = out.finalUrl;
    entry.contentType = out.contentType;
    entry.fetchedAt = out.fetchedAt;
    writeFileSync(join(outDir, entry.file), out.body);
  }
  results.push(entry);
  process.stdout.write(`${entry.outcome}\t${url}\n`);
}
writeFileSync(join(outDir, "fetch.json"), JSON.stringify(results, null, 1));
process.stderr.write(refusals.summary());
