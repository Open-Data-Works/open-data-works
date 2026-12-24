#!/usr/bin/env node
// Re-checks, from outside Cloudflare, the website candidates that did not answer the cron: timeouts,
// failed connections and any 5xx (an origin's 500/502/504 as well as Cloudflare's 52x/530). Never a
// site that refused the cron or this script (401, 403, 429, 451, a challenge page): the queue
// leaves those out (core/src/site-refusals.ts), and asking from here would go around the block.
// It fetches each page here and posts it to the api, which judges it with exactly the cron's
// rules and records the verdict with reason `via:<name>`. A fetch that gets no HTTP answer here
// is logged as `no_answer` (verdicts untouched: a failure on this side says nothing about the
// site) so the next run skips it for a week. The queue also returns websites verified from
// outside that are due their 90-day re-check, since the Worker cannot reach them.
//
// Polite like every lane-B script (lib/polite.mjs): our real User-Agent, robots.txt read before
// any other request to an origin and obeyed on every redirect hop, at least 2 s per host (or its
// Crawl-delay). A page robots.txt does not allow is never fetched: it is reported as
// `blocked_by_robots` (reason `disallowed`, `robots_unreachable` for a robots.txt answering 5xx, or
// `crawl_delay` past MAX_CRAWL_DELAY_MS), its verdict untouched, skipped for a week. A 429 or a bot wall in
// place of robots.txt is reported as the site's refusal, and a refusal ends the site for the run. Why: the
// user's ruling that robots.txt is always honoured (2026-12-05); before, this script sent a
// browser-like User-Agent and never read robots.txt.
//
//   node projects/gap-map/scripts/verify-external.mjs [--via NAME] [--concurrency 16] [--limit N]
//       [--ids 101,102] [--scope weekly] [--api URL] [--secret-file PATH]     (admin key: see lib/admin.mjs)
//
// Re-runnable: it walks the queue by candidate id; candidates that become accepted leave it.
// --ids narrows a run to those candidate ids (comma list): the walk starts just below the lowest
// and stops once past the highest, and listed ids the queue does not hold are named and skipped
// (the queue decides what may be checked from outside; --ids only narrows it). --ids takes no
// --limit, and a missing value exits 2 rather than running the whole queue.
// --scope weekly asks only for the weekly check's part of the queue (external-weekly.mjs, which
// is what to schedule); an api that does not know the scope stops the run.
import { adminClient, option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import { isRefusalStatus } from "../core/dist/index.js";
import { metRefusal } from "./lib/polite-request.mjs";
import { withRetry } from "./lib/retry.mjs";
import {
  MIN_DELAY_MS,
  allowed,
  isWall,
  parseRobots,
  robotsAnswer,
  sleep,
  MAX_CRAWL_DELAY_MS,
  USER_AGENT,
} from "./lib/polite.mjs";
import { askRobots, keptElsewhere, redirectOf, siteOf } from "./lib/redirects.mjs";

const args = process.argv.slice(2);
const via = option(args, "via", "container");
const concurrency = Number(option(args, "concurrency", "16"));
const limit = Number(option(args, "limit", "0")) || Infinity;
const ids = parseIds(option(args, "ids", undefined));
const scope = option(args, "scope", undefined);
if (scope !== "weekly" && args.some((a) => a === "--scope" || a.startsWith("--scope="))) {
  process.stderr.write("--scope takes one value after a space: weekly\n");
  process.exit(2);
}
const admin = adminClient(args);
// A deploy or a busy D1 must not end a run half way. A page posted twice is judged twice, the same.
const apiCall = (method, path, body) =>
  withRetry(`${method} ${path}`, () => admin(method, path, body));

/**
 * The --ids set, or null when the option is absent. Exits 2 on anything but positive integers,
 * and when --ids is given without a value (`--ids` last, `--ids=1,2`) or with --limit: a narrowing
 * option that fails must stop the run, never widen it to the whole queue.
 */
function parseIds(raw) {
  const given = args.some((a) => a === "--ids" || a.startsWith("--ids="));
  if (raw === undefined && !given) return null;
  if (raw === undefined) {
    process.stderr.write("--ids needs a value after a space: --ids 101,102\n");
    process.exit(2);
  }
  if (args.includes("--limit")) {
    process.stderr.write("--ids and --limit cannot be combined: --ids already names the run\n");
    process.exit(2);
  }
  const parts = raw.split(",").map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => !/^[1-9]\d*$/.test(p))) {
    process.stderr.write(`--ids takes a comma list of candidate ids (positive integers): ${raw}\n`);
    process.exit(2);
  }
  return new Set(parts.map(Number));
}

const FETCH_TIMEOUT_MS = 20_000;
const MAX_BODY_CHARS = 400_000;
const MAX_REDIRECTS = 10;
const REPORT_BATCH = 20; // the api takes at most 25 pages per request
const LOG_BATCH = 200; // no_answer and blocked_by_robots entries per request

/**
 * This side's egress proxy answers for sites it cannot reach ("upstream connect error or
 * disconnect/reset before headers", HTTP 503): that is the proxy, not the site, and was once
 * mistaken for a site blocking bots (2026-10-13, 316 websites accepted on it).
 */
const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;

/**
 * One GET; null when no HTTP answer came back from the site. Pages are fetched hop by hop so each
 * hop's robots.txt is read first; robots.txt itself is followed to another robots.txt only
 * (askRobots: an apex robots.txt often redirects to the www. host's file).
 */
async function fetchOnce(url, accept) {
  try {
    const res = await fetch(url, {
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT, Accept: accept },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const body = (await res.text()).slice(0, MAX_BODY_CHARS);
    if (res.status >= 500 && PROXY_ERROR_RE.test(body)) return null;
    return { status: res.status, headers: res.headers, body, redirect: redirectOf(res, url) };
  } catch {
    return null;
  }
}

/** origin → Promise of its robots rules ({rules, delayMs}) or {failure}; read once per origin. */
const robotsByOrigin = new Map();
/** site (siteOf) → the earliest time (ms) the next request to it may start. */
const nextSlot = new Map();

/** Waits for this site's turn and books the next one `delayMs` later. */
async function turn(url, delayMs) {
  const site = siteOf(url);
  const now = Date.now();
  const at = Math.max(now, nextSlot.get(site) ?? 0);
  nextSlot.set(site, at + delayMs);
  if (at > now) await sleep(at - now);
}

function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    const read = (async () => {
      let startedAt = 0;
      const r = await askRobots(
        origin,
        (url) => fetchOnce(url, "text/plain,*/*;q=0.5"),
        async (url) => {
          await turn(url, MIN_DELAY_MS);
          startedAt = Date.now();
        },
        refuses,
      );
      if (!r) {
        // Not kept: one timeout must not stand for every later candidate on this origin (each
        // no_answer row is outside evidence for acceptUnloadable). The next one asks again.
        robotsByOrigin.delete(origin);
        return { failure: "no_answer" };
      }
      if (r.leftAlone) return { leftAlone: true };
      // Its vendor refused us, it did not: that is written down for the vendor's host.
      if (
        keptElsewhere(origin, r.at) &&
        (isRefusalStatus(r.status) || robotsAnswer(r) === "wall")
      ) {
        metRefusal(r.at);
        return { leftAlone: true };
      }
      // RFC 9309: a 5xx means the file is unreachable, so assume everything is disallowed. A
      // bot wall or 429 in its place (polite.mjs robotsAnswer) is the site's refusal, as for its page.
      if (r.status === 429 || robotsAnswer(r) === "wall")
        return { refusedWith: r.status === 429 ? 429 : 403 };
      if (r.status >= 500) return { failure: "robots_unreachable" };
      // Any other non-file answer (404, a plain 403, an HTML page in its place) means no rules.
      const robots = parseRobots(robotsAnswer(r) === "file" ? r.body : "");
      const site = siteOf(origin);
      nextSlot.set(site, Math.max(nextSlot.get(site) ?? 0, startedAt + robots.delayMs));
      return robots;
    })();
    robotsByOrigin.set(origin, read);
  }
  return robotsByOrigin.get(origin);
}

/**
 * The page for one URL, every hop checked against its own origin's robots.txt first:
 * {page} | {noAnswer: true} | {robots: reason, blockedUrl}.
 */
async function politeGet(startUrl) {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (refuses(url)) return { leftAlone: true };
    let origin;
    try {
      origin = new URL(url).origin;
    } catch {
      return { noAnswer: true };
    }
    const robots = await robotsFor(origin);
    if (robots.leftAlone) return { leftAlone: true };
    if (robots.refusedWith)
      return { page: { status: robots.refusedWith, final_url: url, content_type: null, body: "" } };
    if (robots.failure === "no_answer") return { noAnswer: true };
    if (robots.failure) return { robots: robots.failure, blockedUrl: url };
    if (robots.delayMs > MAX_CRAWL_DELAY_MS) return { robots: "crawl_delay", blockedUrl: url };
    if (!allowed(robots, url)) return { robots: "disallowed", blockedUrl: url };
    await turn(origin, robots.delayMs);
    const r = await fetchOnce(url, "text/html,application/xhtml+xml,*/*;q=0.8");
    if (!r) return { noAnswer: true };
    const location = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && location) {
      try {
        url = new URL(location, url).toString();
      } catch {
        return { noAnswer: true };
      }
      continue;
    }
    return {
      page: {
        status: r.status,
        final_url: url,
        content_type: r.headers.get("content-type"),
        body: r.body,
      },
    };
  }
  return { noAnswer: true }; // a redirect loop: no page came back
}

/**
 * The page, or its `www.` twin's when the listed host itself never answers and the twin serves a
 * page (lexingtonva.gov redirects to itself forever; www.lexingtonva.gov is the city's site): the
 * cron's rule (fetchCandidate). Only where the queue allows it.
 */
async function getOrTwin(item) {
  const url = withScheme(item.fetch_url ?? item.url);
  const got = await politeGet(url);
  if (!got.noAnswer || !item.www_twin) return got;
  const twin = new URL(url);
  twin.hostname = twin.hostname.startsWith("www.")
    ? twin.hostname.slice(4)
    : `www.${twin.hostname}`;
  const second = await politeGet(twin.toString());
  return second.page && second.page.status < 400 ? { page: { ...second.page, twin: true } } : got;
}

const withScheme = (u) => (/^https?:\/\//i.test(u) ? u : `http://${u.trim()}`);

const totals = {
  fetched: 0,
  noAnswer: 0,
  blockedByRobots: 0,
  reported: 0,
  websitesFound: 0,
  verdicts: {},
};
/** The sites we may not ask, for redirects: the queue leaves out the addresses it lists. */
const refuses = await refusingSites(args);
/** Sites that refused us in this run. */
const refusedSites = new Set();
let pending = [];
let unanswered = [];
let blocked = [];

async function flush() {
  while (pending.length > 0 || unanswered.length > 0 || blocked.length > 0) {
    const s = await apiCall("POST", "/admin/websites/external", {
      via,
      pages: pending.splice(0, REPORT_BATCH),
      no_answer: unanswered.splice(0, LOG_BATCH),
      blocked_by_robots: blocked.splice(0, LOG_BATCH),
    });
    totals.reported += s.checked;
    totals.websitesFound += s.websitesFound;
    for (const [k, v] of Object.entries(s.verdicts))
      totals.verdicts[k] = (totals.verdicts[k] ?? 0) + v;
  }
}

const maxId = ids ? Math.max(...ids) : Infinity;
const found = new Set();
let after = ids ? Math.min(...ids) - 1 : 0;
let seen = 0;
while (seen < limit && after < maxId) {
  const page = await apiCall(
    "GET",
    `/admin/websites/external-queue?after=${after}&limit=200${scope ? `&scope=${scope}` : ""}`,
  );
  // An api from before the scope existed would hand over the whole queue.
  if (scope && page.scope !== scope) throw new Error(`this api has no ${scope} scope yet`);
  const { items, next_after } = page;
  if (items.length === 0) break;
  const listed = ids ? items.filter((i) => ids.has(i.id)) : items;
  for (const i of listed) found.add(i.id);
  const work = listed.slice(0, limit - seen);
  seen += work.length;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, work.length) }, async () => {
      while (next < work.length) {
        const item = work[next++];
        // It refused another address of this site in this run: left as it was, and out of the
        // queue from now on.
        if (refusedSites.has(siteOf(withScheme(item.fetch_url ?? item.url)))) continue;
        const got = await getOrTwin(item);
        if (got.leftAlone) continue; // it redirects to a site that refused us before
        if (got.noAnswer) {
          totals.noAnswer++;
          unanswered.push(item.id);
        } else if (got.robots) {
          totals.blockedByRobots++;
          blocked.push({ candidate_id: item.id, reason: got.robots, blocked_url: got.blockedUrl });
        } else {
          totals.fetched++;
          if (
            isRefusalStatus(got.page.status) ||
            isWall({ ...got.page, finalUrl: got.page.final_url })
          )
            refusedSites.add(siteOf(got.page.final_url));
          pending.push({ candidate_id: item.id, ...got.page });
        }
        if (pending.length >= REPORT_BATCH) await flush();
      }
    }),
  );
  await flush();
  process.stdout.write(
    `after ${next_after}: fetched=${totals.fetched} no_answer=${totals.noAnswer} ` +
      `blocked_by_robots=${totals.blockedByRobots} found=${totals.websitesFound} ` +
      `${JSON.stringify(totals.verdicts)}\n`,
  );
  after = next_after;
}
if (ids) {
  const missing = [...ids].filter((id) => !found.has(id)).sort((a, b) => a - b);
  if (missing.length > 0) process.stdout.write(`not in the external queue: ${missing.join(",")}\n`);
}
process.stdout.write(`done ${JSON.stringify(totals)}\n`);
