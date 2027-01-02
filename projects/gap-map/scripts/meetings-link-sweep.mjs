#!/usr/bin/env node
// Dead-link sweep for self-hosted meeting rows (core/src/meetings-links.ts, tasks/odw-meetings-
// page-v4): before any row is published, fetch every agenda, minutes and video link it carries
// again and record the answer (POST /admin/meetings/link-checks). The publish gate then keeps only
// rows whose links all answered within LINK_CHECK_MAX_AGE_DAYS, drops dead links, and holds rows
// with a link it could not judge.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-link-sweep.mjs --state WI
//       [--version page-v6] [--ids FILE] [--recheck] [--limit N] [--concurrency 6]
//       [--host-deadline 900] [--dry-run] [--out FILE] [--api URL] [--secret-file PATH]
//
// Only links with no fresh check (unchecked, stale or unknown) are fetched, unless --recheck.
// --ids FILE limits the sweep to those extraction ids (a JSON array, e.g. a hand-check sample).
// --urls FILE sweeps those links (a JSON array) instead of a state's rows, reading nothing from the
// api: with --dry-run --out, a sweep whose answers wait for their turn to be written. --post FILE
// sends such a file's answers and fetches nothing; each keeps the time it was checked.
// --dry-run fetches and classifies but posts nothing; --out writes every answer as JSON, --unreached
// the links that got no turn (--host-deadline, for all sites of one server together). --servers FILE
// carries the servers that refused us from one sweep of a run to the next, and the links left for it.
// --refusals FILE (default: link-refusals-<day>.jsonl in the temporary folder) gets the proof of each
// refusal, one JSON line each: status, size, the WAF's header, the
// marker that decided it and the first 64 KB of the page. Keep that file out of git: it holds others' pages.
//
// A sweep that fetches and posts takes the run marker (exit 3: another run has it). --dry-run and
// --post do not: whoever runs those keeps them apart from other runs.
//
// Etiquette, never relaxed (scripts/lib/polite.mjs): our real User-Agent; robots.txt honoured
// on every redirect hop (a link it disallows is recorded unknown/blocked_robots, not fetched); at
// least 10 s, or the site's longer Crawl-delay, between any two requests to one site (robots.txt
// included), 2 s between any two to one server, however many sites it has, and at most 200 requests a
// minute in all (--per-minute); one link of each site comes first; a bot wall is recorded unknown/blocked_waf and
// never worked around, and that host is asked no more in the run (its other links stay unchecked), nor
// is its server once a second of its sites refuses; so is a bot challenge served with a 200 (core
// classifyLinkCheck reads its markers and the WAF's cf-mitigated / x-amzn-waf-action header). Only
// the headers and, for an HTML, plain-text or untyped answer, the first 64 KB are read. Hosts many
// governments share, and servers we do not ask: lib/shared-hosts.mjs.
//
// --requests FILE (default: link-requests-<day>.jsonl in the temporary folder) gets every request to
// another server: host, time and status (lib/request-log.mjs). With --out FILE each answer also goes to
// FILE.jsonl as it comes; FILE replaces it at the end, so it is there only when a sweep was stopped.
//
// --refusals-stop N: when N sites have refused us nothing more is asked; the links left go to --unreached,
// and the --servers file says "stopped".
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { metRefusal } from "./lib/polite-request.mjs";
import { refusalsRecorded, refusingSites } from "./lib/refusing-sites.mjs";
import { logRequestsTo } from "./lib/request-log.mjs";
import { logUncaught, startHeartbeat, withDeadline, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import { serverPace } from "./lib/server-pace.mjs";
import { shareServers } from "./lib/shared-servers.mjs";
import { NOT_ASKED, SERVERS_NOT_ASKED } from "./lib/shared-hosts.mjs";
import {
  USER_AGENT,
  allowed,
  get,
  isWall,
  leaveAlone,
  parseRobots,
  robotsAnswer,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
  NO_ROBOTS,
} from "./lib/polite.mjs";
import {
  LINK_KINDS,
  MAX_LINK_CHECKS_POST,
  classifyLinkCheck,
  nothingNew,
  oneOfEachSiteFirst,
  refusalMarker,
  siteHostOf,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const state = option(args, "state", "")?.toUpperCase();
const version = option(args, "version", undefined);
const idsFile = option(args, "ids", undefined);
const urlsFile = option(args, "urls", undefined);
const postFile = option(args, "post", undefined);
const outFile = option(args, "out", undefined);
const unreachedFile = option(args, "unreached", undefined);
const serversFile = option(args, "servers", undefined);
const refusalsFile = option(
  args,
  "refusals",
  join(tmpdir(), `link-refusals-${new Date().toISOString().slice(0, 10)}.jsonl`),
);
const requestsFile = option(
  args,
  "requests",
  join(tmpdir(), `link-requests-${new Date().toISOString().slice(0, 10)}.jsonl`),
);
const limit = Number(option(args, "limit", "0"));
const concurrency = Number(option(args, "concurrency", "6"));
const perMinute = Number(option(args, "per-minute", "200"));
const refusalsStop = Number(option(args, "refusals-stop", "0")) || Infinity;
/**
 * Between two requests to one site. With 2 s, 251 sites answered on 2026-12-23, most of them one to
 * three times, and then refused us within seconds. The setting is for the tests.
 */
const SITE_DELAY_MS = Number(process.env.GAPMAP_LINK_SITE_DELAY_MS ?? 10_000);
const HOST_DEADLINE_MS = Number(option(args, "host-deadline", "900")) * 1000;
const REQUEST_TIMEOUT_MS = 20_000;
const HTML_BYTES = 64_000;
const recheck = args.includes("--recheck");
const dryRun = args.includes("--dry-run");
if ([state, urlsFile, postFile].filter(Boolean).length !== 1) {
  process.stderr.write("give exactly one of --state, --urls FILE and --post FILE\n");
  process.exit(2);
}
if (state && !/^[A-Z]{2}$/.test(state)) {
  process.stderr.write("--state must be a two-letter USPS code\n");
  process.exit(2);
}
if (!Number.isInteger(concurrency) || concurrency < 1 || !Number.isInteger(limit) || limit < 0) {
  process.stderr.write("--concurrency must be ≥ 1 and --limit ≥ 0\n");
  process.exit(2);
}
if (!(perMinute > 0 && refusalsStop > 0)) {
  process.stderr.write("--per-minute and --refusals-stop must be above 0\n");
  process.exit(2);
}
// Two sweeps at once would each keep their own pace with the same website. A script that started this
// one shares its marker, and this one keeps it alive while that script waits.
if (!dryRun && !postFile) await holdRunMarker(args);
const onlyIds = idsFile ? new Set(JSON.parse(readFileSync(idsFile, "utf8")).map(Number)) : null;
// A dry run that reads no rows from the api needs no admin key.
const call = dryRun && !state ? null : adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const answers = [];
if (!postFile) logRequestsTo(requestsFile);
/** Each answer as it comes: a sweep that is stopped loses none. */
const partFile = outFile ? `${outFile}.jsonl` : null;
if (partFile) writeFileSync(partFile, "");
const heartbeat = startHeartbeat(() => ({ checked: answers.length }));

// ── Which links need a check ────────────────────────────────────────────────────────────────
const governmentIds = new Set();
const urls = new Set(urlsFile ? JSON.parse(readFileSync(urlsFile, "utf8")) : []);
let rows = 0;
let afterId = 0;
while (state) {
  const q = new URLSearchParams({
    state,
    after_id: String(afterId),
    limit: "500",
    with_links: "1",
  });
  if (version) q.set("version", version);
  const { items } = await withRetry("GET /admin/meetings/extractions", () =>
    call("GET", `/admin/meetings/extractions?${q}`),
  );
  for (const r of items) {
    if (onlyIds && !onlyIds.has(r.id)) continue;
    rows++;
    if (r.government_id) governmentIds.add(r.government_id);
    for (const kind of LINK_KINDS) {
      const url = r[`${kind}_url`];
      // An api without the gate (before deploy) sends no `publish`: every link counts as unchecked.
      // A fresh answer that was a web page ("page", page-v8) is settled like live and dead.
      const standing = r.publish?.links[kind];
      const settled = standing === "live" || standing === "dead" || standing === "page";
      if (url && (recheck || !settled)) urls.add(url);
    }
  }
  if (items.length < 500) break;
  afterId = items[items.length - 1].id;
}
let todo = [...urls];
if (limit > 0) todo = todo.slice(0, limit);
process.stdout.write(`${rows} rows, ${urls.size} links to check, sweeping ${todo.length}\n`);

// ── Polite fetching ─────────────────────────────────────────────────────────────────────────
const robotsByOrigin = new Map();
function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    robotsByOrigin.set(
      origin,
      (async () => {
        const page = await get(`${origin}/robots.txt`, {
          timeoutMs: REQUEST_TIMEOUT_MS,
          refusals: true,
        });
        // It is kept on a site we do not ask (leaveAlone below): its rules are not known.
        if (page?.refused) return { siteRefused: true };
        if (page === null) return { unreachable: true };
        const kind = robotsAnswer(page);
        if (kind === "wall") return { wall: page };
        return kind === "file" ? parseRobots(page.body) : NO_ROBOTS;
      })(),
    );
  }
  return robotsByOrigin.get(origin);
}

const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;

const MAX_REDIRECTS = 5;

/** One request, no redirects followed: headers, plus the start of an HTML body; null when nothing answered. */
async function fetchOnce(url) {
  try {
    return await withDeadline(
      (async () => {
        const res = await fetch(url, {
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const contentType = res.headers.get("content-type") ?? "";
        let body = "";
        // A challenge may come with no content type at all: read those bodies too.
        if ((contentType === "" || /html|text\/plain/i.test(contentType)) && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          while (body.length < HTML_BYTES) {
            const { done, value } = await reader.read();
            if (done) break;
            body += decoder.decode(value, { stream: true });
          }
          await reader.cancel().catch(() => {});
        } else {
          await res.body?.cancel().catch(() => {});
        }
        if (res.status >= 500 && PROXY_ERROR_RE.test(body)) return null;
        const wafAction = res.headers.get("cf-mitigated") ?? res.headers.get("x-amzn-waf-action");
        return {
          status: res.status,
          location: res.headers.get("location"),
          contentType,
          body,
          wafAction,
        };
      })(),
      REQUEST_TIMEOUT_MS + 5_000,
      "link",
    );
  } catch {
    return null;
  }
}

/**
 * Robots for the URL's origin, or why it may not be fetched. Requests to one host (robots.txt and
 * http/https alike) and to one server are spaced (lib/server-pace.mjs), wherever a link redirects.
 */
const servers = {
  refused: {},
  links: [],
  ...(serversFile && existsSync(serversFile) ? JSON.parse(readFileSync(serversFile, "utf8")) : {}),
};
const pace = serverPace({
  minDelayMs: MIN_DELAY_MS,
  refusals: servers.refused,
  share: await shareServers(args),
});
async function politeTurn(url) {
  const { origin } = new URL(url);
  if (!robotsByOrigin.has(origin)) {
    // robots.txt is a request to the host too: it takes a slot.
    await turnFor(url);
  }
  const robots = await robotsFor(origin);
  if (robots.siteRefused) return { stop: "site_refused" };
  if (robots.unreachable) return { stop: "no_answer" };
  if (robots.wall) return { stop: "wall", page: robots.wall };
  if (!allowed(robots, url) || robots.delayMs > MAX_CRAWL_DELAY_MS) return { stop: "robots" };
  await turnFor(url, robots.delayMs);
  return {};
}

const sleepUntil = (at) => new Promise((done) => setTimeout(done, Math.max(0, at - Date.now())));
let nextOfAll = 0;
/** By site: www.x.gov and x.gov are one. */
const nextOfSite = new Map();
/** Waits for the turn of all requests together, then for the site's, then for its server's. */
async function turnFor(url, delayMs = 0) {
  const all = Math.max(Date.now(), nextOfAll);
  nextOfAll = all + 60_000 / perMinute;
  await sleepUntil(all);
  const site = siteHostOf(url);
  const wait = Math.max(delayMs, SITE_DELAY_MS);
  const at = Math.max(Date.now(), nextOfSite.get(site) ?? 0);
  nextOfSite.set(site, at + wait);
  await sleepUntil(at);
  await pace.turn(new URL(url).hostname, delayMs || undefined);
  nextOfSite.set(site, Math.max(nextOfSite.get(site), Date.now() + wait));
}

/** Hosts that showed a wall in this run: asked no more, whichever link leads there. */
const refusedHosts = new Set();
/** Their sites (--refusals-stop). */
const refusedSites = new Set();
/** Sites that refused one of our readers before this run. */
const refusedBefore = todo.length
  ? await refusingSites(args, { governmentIds: [...governmentIds], urls: todo })
  : () => false;
const notAsked = (url) => {
  const { hostname } = new URL(url);
  return refusedHosts.has(hostname) || NOT_ASKED.has(hostname) || refusedBefore(url);
};
// For a robots.txt that redirects: a vendor may keep its clients' files on its own host.
leaveAlone(notAsked);

/** The answer to one link; null when a site on the way refused us, "stopped" when its server did. */
async function check(url) {
  const base = { url, httpStatus: null, finalUrl: null, contentType: null, bodyStart: "" };
  let at = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // Each hop, on any host, honours that host's robots.txt and delay.
    const { hostname } = new URL(at);
    if (notAsked(at)) return null;
    if (SERVERS_NOT_ASKED.has(await pace.serverOf(hostname))) return null;
    if (await pace.stopped(hostname)) return "stopped";
    const turn = await politeTurn(at);
    // Refused while this one waited for its turn, or its robots.txt is on a site we do not ask.
    if (turn.stop === "site_refused" || (!turn.stop && notAsked(at))) return null;
    if (turn.stop === "no_answer") return { ...base, finalUrl: at };
    if (turn.stop === "wall") return { ...base, finalUrl: at, wall: true, robotsPage: turn.page };
    if (turn.stop === "robots") return { ...base, finalUrl: at, robotsBlocked: true };
    const r = await fetchOnce(at);
    if (r === null) return { ...base, finalUrl: at };
    if (r.status >= 300 && r.status < 400 && r.location) {
      let next;
      try {
        next = new URL(r.location, at);
      } catch {
        next = null;
      }
      if (next && (next.protocol === "https:" || next.protocol === "http:")) {
        next.hash = "";
        at = next.toString();
        continue;
      }
    }
    return {
      url,
      httpStatus: r.status,
      finalUrl: at,
      contentType: r.contentType,
      bodyStart: r.body,
      wall: isWall({ status: r.status, body: r.body }),
      wafAction: r.wafAction,
    };
  }
  return { ...base, finalUrl: at }; // too many redirects: no judgement
}

// ── Sweep: servers in parallel, one server's links one at a time ─────────────────────────────
// Ten names are looked up at a time: the name server refuses a burst.
const byServer = new Map();
const names = [...new Set(todo.map((url) => new URL(url).hostname))];
for (let i = 0; i < names.length; i += 10)
  await Promise.all(names.slice(i, i + 10).map((name) => pace.serverOf(name)));
for (const url of todo) {
  const server = await pace.serverOf(new URL(url).hostname);
  const group = byServer.get(server) ?? [];
  if (group.length === 0) byServer.set(server, group);
  group.push(url);
}
const groups = [...byServer.values()].map(oneOfEachSiteFirst);
/** Links that got no turn before their server's time was up (--unreached FILE). */
const unreached = [];
const buffer = [];
const totals = {
  live: 0,
  dead: 0,
  unknown: 0,
  notReached: 0,
  /** Links left unchecked because their host, or the one they lead to, refused us in this run. */
  refused: 0,
  /** Links left for another run because their server, by several of its sites, refused us. */
  serverStopped: 0,
  tooLong: 0,
  posted: 0,
  /** Rechecks that say nothing new (see keep). */
  notRecorded: 0,
  failedPosts: 0,
};
let postChain = Promise.resolve();

/** What the site answered when it refused us, so that a wrong reading can be found without asking again. */
function keepProof(answer, seen) {
  const page = seen.robotsPage;
  const status = page ? page.status : seen.httpStatus;
  const body = page ? page.body : seen.bodyStart;
  const wafAction = seen.wafAction ?? null;
  const proof = {
    url: answer.url,
    final_url: page ? new URL("/robots.txt", seen.finalUrl).toString() : seen.finalUrl,
    checked_at: answer.checked_at,
    http_status: status,
    waf_action: wafAction,
    marker: refusalMarker({ status, body, wafAction }),
    // A page is read up to 64 KB: a size at or over that is a lower bound.
    chars: body.length,
    body: body.slice(0, HTML_BYTES),
  };
  appendFileSync(refusalsFile, `${JSON.stringify(proof)}\n`);
}

/** Queue an answer for posting; in a recheck (--urls, --post) not one that says nothing new. */
function keep(answer) {
  if ((urlsFile || postFile) && nothingNew(answer.reason)) totals.notRecorded++;
  else buffer.push(answer);
}

function flush(all = false) {
  while (buffer.length >= MAX_LINK_CHECKS_POST || (all && buffer.length > 0)) {
    const batch = buffer.splice(0, MAX_LINK_CHECKS_POST);
    if (dryRun) continue;
    postChain = postChain.then(async () => {
      try {
        const r = await withRetry("POST /admin/meetings/link-checks", () =>
          call("POST", "/admin/meetings/link-checks", { checks: batch }),
        );
        totals.posted += r.inserted;
      } catch {
        totals.failedPosts += batch.length; // not recorded: the next sweep checks them again
      }
    });
  }
}

await Promise.all(
  Array.from({ length: Math.min(concurrency, groups.length) }, async () => {
    while (groups.length > 0) {
      const group = groups.shift();
      const deadline = Date.now() + HOST_DEADLINE_MS;
      for (const [i, url] of group.entries()) {
        if (url.length > 2000) {
          totals.tooLong++; // longer than the api stores: never checked, stays held
          continue;
        }
        if (Date.now() > deadline || refusedSites.size >= refusalsStop) {
          unreached.push(...group.slice(i)); // left unchecked: still held
          totals.notReached += group.length - i;
          break;
        }
        const seen = await check(url);
        if (seen === null) {
          totals.refused++; // leads to a host that refused us: left unchecked
          continue;
        }
        if (seen === "stopped") {
          servers.links.push(url);
          totals.serverStopped++;
          continue;
        }
        const { status, reason } = classifyLinkCheck(seen);
        totals[status]++;
        const answer = {
          url,
          status,
          reason,
          http_status: seen.httpStatus,
          final_url: seen.finalUrl,
          content_type: seen.contentType ? seen.contentType.slice(0, 200) : null,
          checked_at: new Date().toISOString(),
        };
        answers.push(answer);
        if (partFile) appendFileSync(partFile, `${JSON.stringify(answer)}\n`);
        keep(answer);
        flush();
        heartbeat.notify();
        // A wall is that host's answer to us, not to one link.
        if (reason === "blocked_waf") {
          const { hostname } = new URL(seen.finalUrl ?? url);
          keepProof(answer, seen);
          refusedHosts.add(hostname);
          refusedSites.add(siteHostOf(seen.finalUrl ?? url));
          await pace.refused(hostname);
          // Now, not at the end: a stopped run must still know which servers refused.
          if (serversFile) writeFileSync(serversFile, JSON.stringify(servers));
          metRefusal(
            seen.finalUrl ?? url,
            seen.robotsPage ?? {
              status: seen.httpStatus,
              body: seen.bodyStart,
              wafAction: seen.wafAction,
            },
          );
        }
      }
    }
  }),
);
if (postFile) for (const a of JSON.parse(readFileSync(postFile, "utf8"))) keep(a);
flush(true);
await postChain;
heartbeat.stop();
if (refusedSites.size >= refusalsStop) {
  servers.stopped = true;
  process.stderr.write(`stopped: ${refusedSites.size} sites refused us\n`);
}
if (serversFile) writeFileSync(serversFile, JSON.stringify(servers));
if (unreachedFile) writeFileSync(unreachedFile, JSON.stringify(unreached));
if (outFile) {
  writeFileSync(outFile, JSON.stringify(answers, null, 1));
  rmSync(partFile);
}
const reasons = {};
for (const a of answers)
  reasons[`${a.status}/${a.reason}`] = (reasons[`${a.status}/${a.reason}`] ?? 0) + 1;
process.stdout.write(`done ${JSON.stringify({ state, dryRun, rows, ...totals, reasons })}\n`);
await refusalsRecorded();
process.exit(totals.failedPosts > 0 ? 1 : process.exitCode);
