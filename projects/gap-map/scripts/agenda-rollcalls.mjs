#!/usr/bin/env node
// Legistar roll-call pass (civic-essentials skill, "Agenda items"): reads the per-member votes of
// Legistar agenda items that have a recorded result, one request per item on webapi.legistar.com
// (Legistar has no bulk vote endpoint), and posts each raw answer to the api, which stores it in
// R2 + source_snapshots and writes agenda_item_votes. The items loader (agenda-items-load.mjs)
// reads at most --max-votes roll calls per meeting; this pass reads the rest.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-rollcalls.mjs
//       [--max-minutes 50] [--min-delay-ms 5000] [--stop-on-5xx] [--limit 100000] [--state CO] [--since YYYY-MM-DD] [--until YYYY-MM-DD]
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-rollcalls.mjs --items FILE
//       (exactly these items: tab-separated meeting_id, tenant, EventItemId per line)
//   node projects/gap-map/scripts/agenda-rollcalls.mjs --items FILE --out DIR
//       (dry run, no admin key, nothing posted: raw answers + summary.json in DIR; items already
//        in DIR are skipped, so a stopped dry run resumes too)
//
// Resumable by design: the cursor is D1, not a file. GET /admin/agenda-items/rollcalls lists the
// items whose roll call is still to read; each read (or failure) is posted as soon as it is made
// and takes the item off that list. Stop the pass anywhere (Ctrl-C, SIGTERM, --max-minutes, a
// runner timeout) and start it again, here or on another machine: it carries on with what is
// left. Within a run the list is paged by item id, so nothing is read twice. Failed reads come
// back after ROLLCALL_RETRY_DAYS, and never after ROLLCALL_MAX_FAILURES of the item's own (a wall
// or robots block is the host's and never counts). One pass at a time, and none beside another
// load: it takes the run marker (lib/run-marker.mjs), and exits 3 when another run has it.
//
// Etiquette, never relaxed (as agenda-items-load.mjs): our real User-Agent; robots.txt read before
// the first request and again every hour, obeyed (Crawl-delay, at least 2 s between requests: all
// tenants share one host, so the pass is one request at a time); no cookie or credential sent. A
// robots.txt that now disallows us, or walls (401/403/429 or a challenge page) for
// REFUSALS_TO_STOP clients in a row, stop the whole pass, never worked around; it is recorded once,
// for the platform (core platform-refusal.ts), and the items stay pending. One client's wall is
// recorded for its item once another client answers; its other items wait for the next run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import { markStopping, onStopSignal } from "./lib/proxy-relaunch.mjs";
import { logUncaught, withDeadline, withRetry } from "./lib/retry.mjs";
import { endRefusals, refusalOf, robotsRefusal, pageServed } from "./lib/platform-refusal.mjs";
import { holdRunMarker, holdRunMarkerIfKeyed } from "./lib/run-marker.mjs";
import {
  allowed,
  isWall,
  parseRobots,
  robotsAnswer,
  sleep,
  MAX_CRAWL_DELAY_MS,
  USER_AGENT,
} from "./lib/polite.mjs";
import { statusFailure } from "./lib/vendor-status.mjs";
import { askRobots, followRedirects, redirectOf } from "./lib/redirects.mjs";
import {
  MAX_MEETING_RESPONSE_BYTES,
  MAX_ROLLCALLS_PAGE,
  RefusalStop,
  legistarVotesUrl,
  parseLegistarVotes,
} from "../core/dist/index.js";

const TIMEOUT_MS = 30_000;
const ROBOTS_TTL_MS = 3_600_000;
/** This many no-answers in a row means the host or our egress is down: stop, rerun later. */
const MAX_NO_ANSWER_STREAK = 10;
const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

logUncaught();
const args = process.argv.slice(2);
const itemsFile = option(args, "items", undefined);
const outDir = option(args, "out", undefined);
const state = option(args, "state", undefined)?.toUpperCase();
const since = option(args, "since", undefined);
const until = option(args, "until", undefined);
const limit = Number(option(args, "limit", "100000"));
const maxMinutes = Number(option(args, "max-minutes", "50"));
/** Extra floor on the gap between requests, e.g. 5000 to go easy on the host. */
const minDelayMs = Number(option(args, "min-delay-ms", "0"));
/** Stop the pass at the first 5xx from the vendor host instead of recording it per item. */
const stopOn5xx = args.includes("--stop-on-5xx");
const dryRun = outDir !== undefined;

const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
if (state !== undefined && !/^[A-Z]{2}$/.test(state)) fail("--state must be a two-letter code");
if ((since !== undefined && !DATE_RE.test(since)) || (until !== undefined && !DATE_RE.test(until)))
  fail("--since and --until must be YYYY-MM-DD");
if (!Number.isInteger(limit) || limit < 1) fail("--limit must be an integer ≥ 1");
if (!(maxMinutes > 0)) fail("--max-minutes must be a number > 0");
if (!Number.isInteger(minDelayMs) || minDelayMs < 0 || minDelayMs > 60_000)
  fail("--min-delay-ms must be an integer from 0 to 60000");
if (dryRun && itemsFile === undefined) fail("a dry run (--out) reads the items in --items FILE");
if (itemsFile !== undefined && (state || since || until))
  fail("--items lists the items itself: no --state, --since or --until with it");

const admin = dryRun ? null : adminClient(args);
const api = (method, path, body) => withRetry(`${method} ${path}`, () => admin(method, path, body));
await (dryRun ? holdRunMarkerIfKeyed(args) : holdRunMarker(args));

// ── Stopping cleanly ───────────────────────────────────────────────────────────────────────

const deadline = Date.now() + maxMinutes * 60_000;
const stop = new AbortController();
let stopReason = null;
const stopPass = (reason) => {
  if (stopReason === null) stopReason = reason;
  markStopping();
  stop.abort();
};
// The request in flight finishes and is posted; nothing after it starts. A second signal exits
// (one Ctrl-C or pkill can arrive twice through the proxy relaunch: onStopSignal counts it once).
onStopSignal((sig, n) => {
  if (n > 1 || stopReason !== null) process.exit(130);
  process.stderr.write(`${sig}: stopping after the current item\n`);
  stopPass(sig.toLowerCase());
});
setTimeout(() => stopPass("max_minutes"), Math.max(deadline - Date.now(), 0)).unref();

// ── Polite fetching: one host, one request at a time ───────────────────────────────────────

let robots = null;
let robotsAt = 0;
let lastHit = 0;

async function fetchRaw(url, accept) {
  try {
    return await withDeadline(
      (async () => {
        const res = await fetch(url, {
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, Accept: accept },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body = await res.text();
        if (res.status >= 500 && PROXY_ERROR_RE.test(body)) return null;
        return {
          status: res.status,
          finalUrl: res.url || url,
          redirect: redirectOf(res, url),
          contentType: res.headers.get("content-type") ?? "",
          body,
        };
      })(),
      TIMEOUT_MS + 5_000,
      "fetch",
    );
  } catch {
    return null;
  }
}

const refusals = new RefusalStop();

/** {page} or {failure, robotsRefused?, fatal?}. Fatal: the pass stops (robots, crawl-delay). */
async function politeFetch(url) {
  const { origin } = new URL(url);
  // The robots.txt read here is this one host's, so nothing else is asked.
  const stays = (at) => new URL(at).origin === origin;
  const offSite = "redirected_off_host";
  const ask = (req) => (stays(req.url) ? askOnce(req.url) : { failure: offSite });
  return followRedirects({ url }, ask, { stays, offSite });
}

async function askOnce(url) {
  const origin = new URL(url).origin;
  if (!robots || Date.now() - robotsAt > ROBOTS_TTL_MS) {
    const turn = async () => {
      const wait = lastHit + 2_000 - Date.now();
      if (wait > 0) await sleep(wait);
      lastHit = Date.now();
    };
    const r = await askRobots(origin, (at) => fetchRaw(at, "text/plain,*/*;q=0.5"), turn);
    lastHit = Date.now();
    if (!r) return { failure: "no_answer" };
    const refused = robotsRefusal("legistar", r, origin);
    if (refused) return refused;
    // A 5xx on robots.txt is a passing fault: not posted, read again next time (counts toward
    // the no-answer streak, so a host that stays down stops the pass).
    if (r.status >= 500) return { failure: "no_answer" };
    robots = parseRobots(robotsAnswer(r) === "file" ? r.body : "");
    robotsAt = Date.now();
  }
  if (robots.delayMs > MAX_CRAWL_DELAY_MS) return { failure: "robots_crawl_delay", fatal: true };
  if (!allowed(robots, url)) return { failure: "robots", fatal: true };
  const wait = lastHit + Math.max(robots.delayMs, minDelayMs) - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit = Date.now();
  const page = await fetchRaw(url, "application/json,*/*;q=0.5");
  lastHit = Date.now();
  if (!page) return { failure: "no_answer" };
  if (page.redirect) return { page };
  if (isWall(page)) return { failure: `wall_${page.status}` };
  const bad = statusFailure(page.status, { stopOn5xx });
  if (bad) return bad;
  if (page.body.length > MAX_MEETING_RESPONSE_BYTES) return { failure: "too_large" };
  pageServed(origin);
  return { page };
}

// ── The items ──────────────────────────────────────────────────────────────────────────────

/** Items from --items FILE: [{meetingId, tenant, vendorItemId}]. */
function itemsFromFile() {
  return readFileSync(itemsFile, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [meetingId, tenant, vendorItemId] = l.split("\t");
      if (!/^\d+$/.test(meetingId ?? "") || !tenant || !/^\d+$/.test(vendorItemId ?? ""))
        fail(`bad --items line (meeting_id, tenant, EventItemId): ${l}`);
      return { meetingId: Number(meetingId), tenant, vendorItemId };
    })
    .slice(0, limit);
}

/** Pages of pending items from the api, by item id: an async generator. */
async function* pendingItems() {
  let afterId = 0;
  let given = 0;
  while (afterId !== null && given < limit && !stop.signal.aborted) {
    const q = new URLSearchParams({
      after_id: String(afterId),
      limit: String(Math.min(MAX_ROLLCALLS_PAGE, limit - given)),
    });
    if (state) q.set("state", state);
    if (since) q.set("since", since);
    if (until) q.set("until", until);
    const page = await api("GET", `/admin/agenda-items/rollcalls?${q.toString()}`);
    for (const item of page.items) {
      yield item;
      given++;
    }
    afterId = page.next_after_id ?? null;
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────────────────

const totals = {
  ...{ items: 0, read: 0, withVotes: 0, votes: 0, skipped: 0, failures: {}, noAnswer: 0 },
  // Not asked, or refused with no answer from the platform since: still pending.
  left: 0,
};
const summary = [];
let noAnswerStreak = 0;
const refusedClients = new Set();

async function recordFailure(item, url, failure) {
  totals.failures[failure] = (totals.failures[failure] ?? 0) + 1;
  if (dryRun) summary.push({ ...item, url, outcome: "fetch_failed", reason: failure });
  else if (failure !== "no_answer")
    await api("POST", "/admin/agenda-items/responses", {
      meeting_id: item.meetingId,
      kind: "votes",
      url,
      vendor_item_id: item.vendorItemId,
      failure,
    });
}

async function readItem(item) {
  const url = legistarVotesUrl(item.tenant, item.vendorItemId);
  const file = dryRun
    ? join(outDir, `${item.tenant}-${item.vendorItemId}.json`.replace(/[^\w.-]+/g, "_"))
    : null;
  if (file && existsSync(file)) {
    totals.skipped++;
    return;
  }
  // This client refused: its other items wait for the next run.
  if (refusedClients.has(item.tenant)) {
    totals.left++;
    return;
  }
  totals.items++;
  const r = await politeFetch(url);
  const refused = refusalOf("legistar", r);
  refusals.note("legistar", item.tenant, r.page ? null : (refused ?? r.failure));
  if (refused) {
    noAnswerStreak = 0;
    refusedClients.add(item.tenant);
    refusals.hold(
      "legistar",
      item.tenant,
      // In another item's turn: an error is this one's, not that one's.
      () =>
        recordFailure(item, url, r.failure).catch((err) => {
          totals.failures.script_error = (totals.failures.script_error ?? 0) + 1;
          process.stderr.write(`item ${item.tenant}/${item.vendorItemId}: ${err.message}\n`);
        }),
      () => {
        totals.items--;
        totals.left++;
      },
    );
  }
  await refusals.settle();
  if (refused) {
    if (refusals.stopped("legistar")) stopPass("platform_refused");
    return;
  }
  if (!r.page) {
    if (r.failure === "no_answer") {
      totals.noAnswer++;
      if (++noAnswerStreak >= MAX_NO_ANSWER_STREAK) stopPass("no_answer_streak");
      // No answer says nothing about the item: not posted, read again next run.
      return;
    }
    noAnswerStreak = 0;
    if (r.noPost) {
      // Stop-on-5xx: the item is not posted, so it stays pending for the next run.
      totals.failures[r.failure] = (totals.failures[r.failure] ?? 0) + 1;
      stopPass(r.failure);
      return;
    }
    await recordFailure(item, url, r.failure);
    if (r.fatal) stopPass(r.failure);
    return;
  }
  noAnswerStreak = 0;
  totals.read++;
  let votes;
  if (dryRun) {
    writeFileSync(file, r.page.body);
    try {
      votes = parseLegistarVotes(r.page.body).length;
    } catch (err) {
      summary.push({ ...item, url, outcome: "parse_failed", error: String(err.message) });
      totals.failures.parse_failed = (totals.failures.parse_failed ?? 0) + 1;
      return;
    }
    summary.push({ ...item, url, outcome: "loaded", votes });
  } else {
    const out = await api("POST", "/admin/agenda-items/responses", {
      meeting_id: item.meetingId,
      kind: "votes",
      url,
      vendor_item_id: item.vendorItemId,
      content_type: r.page.contentType,
      body: r.page.body,
    });
    if (out.outcome !== "loaded") {
      totals.failures.parse_failed = (totals.failures.parse_failed ?? 0) + 1;
      return;
    }
    votes = out.votes ?? 0;
  }
  if (votes > 0) totals.withVotes++;
  totals.votes += votes;
}

if (dryRun) mkdirSync(outDir, { recursive: true });
const started = Date.now();
process.stdout.write(
  `roll-call pass${dryRun ? " [dry run]" : ""}: up to ${limit} items, ${maxMinutes} min\n`,
);
const source = itemsFile !== undefined ? itemsFromFile() : pendingItems();
for await (const item of source) {
  if (stop.signal.aborted) break;
  try {
    await readItem(item);
  } catch (err) {
    totals.failures.script_error = (totals.failures.script_error ?? 0) + 1;
    process.stderr.write(`item ${item.tenant}/${item.vendorItemId}: ${err.message}\n`);
  }
  if (totals.items > 0 && totals.items % 100 === 0)
    process.stdout.write(
      `… ${totals.items} items, ${totals.votes} votes, ${Math.round((Date.now() - started) / 60_000)} min\n`,
    );
}
await endRefusals(refusals, dryRun ? null : api, outDir);
if (dryRun)
  writeFileSync(
    join(outDir, "summary.json"),
    JSON.stringify({ totals, stopped: stopReason, summary }, null, 1),
  );
process.stdout.write(`done ${JSON.stringify({ ...totals, stopped: stopReason })}\n`);
// A pass stopped by a wall or robots exits non-zero so a scheduled job shows it.
process.exit(stopReason && !["max_minutes", "sigint", "sigterm"].includes(stopReason) ? 1 : 0);
