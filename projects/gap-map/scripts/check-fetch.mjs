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
//
// Writes each body to DIR/<n>.<ext> and DIR/fetch.json ([{url, outcome, status?, file?,
// contentType?, fetchedAt?}]);
// outcome is fetched | robots | robots_unreachable | robots_crawl_delay | wall_<status> |
// http_<status> | no_answer | too_many_redirects. Why it exists: on 2026-12-02 a hand check fetched
// Legistar agenda PDFs from legistar1.com / legistar2.granicus.com with curl before reading their
// robots.txt, which disallows every crawler. Legistar items are checked through
// webapi.legistar.com instead (civic-essentials skill, "Agenda items").
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { option } from "./lib/admin.mjs";
import {
  allowed,
  isWall,
  parseRobots,
  sleep,
  MAX_CRAWL_DELAY_MS,
  USER_AGENT,
} from "./lib/polite.mjs";

const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
/** Most bytes read of one answer (--max-bytes): a meeting video must not fill memory. */
const MAX_BYTES_DEFAULT = 30_000_000;
/** Only this much of a non-PDF answer is decoded to look for a wall page. */
const WALL_SCAN_BYTES = 65_536;

const args = process.argv.slice(2);
const outDir = option(args, "out", undefined);
const urlsFile = option(args, "urls", undefined);
const maxBytesArg = option(args, "max-bytes", undefined);
const MAX_BYTES = maxBytesArg === undefined ? MAX_BYTES_DEFAULT : Number(maxBytesArg);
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

const robotsByOrigin = new Map();
const lastHit = new Map();

async function raw(url, accept) {
  // TIMEOUT_MS bounds the wait for headers and then each pause in the body, not the whole
  // transfer: a 200 MB packet through the egress proxy can take minutes and is not a no_answer.
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const stillAlive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  };
  try {
    const res = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: accept },
      signal: abort.signal,
    });
    stillAlive();
    // Read at most MAX_BYTES + 1 bytes, then stop: a 600 MB meeting video once crashed the run
    // (2026-12-02) when the whole answer was decoded to a string.
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        stillAlive();
        size += value.byteLength;
        if (size > MAX_BYTES) {
          tooLarge = true;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
      }
    }
    return { status: res.status, headers: res.headers, buf: Buffer.concat(chunks), tooLarge };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The origin's robots rules, or {failure}. Read once per origin, before any other request. */
async function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    const r = await raw(`${origin}/robots.txt`, "text/plain,*/*;q=0.5");
    lastHit.set(origin, Date.now());
    let rules;
    if (!r) rules = { failure: "no_answer" };
    else if (r.status >= 500) rules = { failure: "robots_unreachable" };
    else {
      const text = r.buf.toString("utf8");
      rules = parseRobots(r.status === 200 && !/<html/i.test(text.slice(0, 500)) ? text : "");
    }
    robotsByOrigin.set(origin, rules);
  }
  return robotsByOrigin.get(origin);
}

/** {outcome, status?, body?, contentType?} — every hop is checked against its own robots.txt. */
async function politeFetch(url) {
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const origin = new URL(url).origin;
    const robots = await robotsFor(origin);
    if (robots.failure) return { outcome: robots.failure };
    if (robots.delayMs > MAX_CRAWL_DELAY_MS) return { outcome: "robots_crawl_delay" };
    if (!allowed(robots, url)) return { outcome: "robots", blockedUrl: url };
    const wait = (lastHit.get(origin) ?? 0) + Math.max(robots.delayMs, MIN_DELAY) - Date.now();
    if (wait > 0) await sleep(wait);
    const r = await raw(url, "text/html,application/pdf,application/json,*/*;q=0.8");
    lastHit.set(origin, Date.now());
    const fetchedAt = new Date().toISOString();
    if (!r) return { outcome: "no_answer" };
    const location = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && location) {
      url = new URL(location, url).toString();
      continue;
    }
    const contentType = r.headers.get("content-type") ?? "";
    const text = /pdf|octet-stream|video|audio|officedocument|msword/i.test(contentType)
      ? ""
      : r.buf.subarray(0, WALL_SCAN_BYTES).toString("utf8");
    if (isWall({ status: r.status, body: text })) return { outcome: `wall_${r.status}` };
    if (r.status !== 200) return { outcome: `http_${r.status}`, status: r.status };
    if (r.tooLarge) return { outcome: "too_large" };
    return { outcome: "fetched", status: 200, body: r.buf, contentType, finalUrl: url, fetchedAt };
  }
  return { outcome: "too_many_redirects" };
}

/** The file extension a fetched answer is saved under, so a reader picks the right converter. */
function extensionOf(contentType, url) {
  if (/pdf/i.test(contentType)) return "pdf";
  if (/wordprocessingml/i.test(contentType)) return "docx";
  if (/msword/i.test(contentType)) return "doc";
  if (/json/i.test(contentType)) return "json";
  if (/html|text\/plain/i.test(contentType)) return "html";
  const fromUrl = /\.(pdf|docx?|rtf|odt|txt|mp4|mp3)$/i.exec(new URL(url).pathname)?.[1];
  return fromUrl ? fromUrl.toLowerCase() : "bin";
}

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
