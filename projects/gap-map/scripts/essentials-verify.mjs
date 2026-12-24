#!/usr/bin/env node
// Lane B verifier (.claude/skills/civic-essentials/SKILL.md): fetch each pending location the
// crawl proposed, politely, and post the page to the api, which stores it raw in R2, checks its
// content against the category and records confirmed / rejected / unreadable.
//
//   node projects/gap-map/scripts/essentials-verify.mjs [--state OH] [--category meetings]
//       [--limit 100] [--concurrency 6] [--via container] [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/essentials-verify.mjs --locations locs.tsv --out verify.json
//       (dry run, no admin key: tab-separated location_id, government_id, candidate, category,
//        url and optionally website_url per line; no result is posted, the fetched pages are
//        written to --out. A site that refuses it is still written down, for all our readers)
//   [--skip-ids 1,2,3]   report these locations as no_answer without fetching them (the wave's
//        watchdog passes the one its probe caught stalling, so a stuck item costs an attempt
//        instead of hanging every pass; MAX_VERIFY_TRIES attempts make it unreadable)
//   [--hold-ids 4,5,6]   leave these out of this pass, reporting nothing (in flight at a stall:
//        suspects, not yet known to be stuck; they stay pending)
//   [--only-ids 4,5,6]   check only these (the watchdog's probe of its suspects, one at a time)
//   [--request-timeout 20] [--location-deadline 120]   seconds per request / per location
//   [--slow-sites]   only the pages of a vendor whose robots.txt asks for more than the 30 s a pass
//        waits (core slowSiteDelayMs: iQM2, 60 s), which no other pass and not the cron is given.
//        One request at a time for the whole vendor, that long apart, about 2 to 4 minutes a page;
//        the first refusal ends the run and the rest stay pending. With --locations: a dry run.
//   [--no-render]   never open a page in the headless browser (below): a budget guard's reject
//        then rests on the fetched HTML alone
//
// A budget page a guard would reject on its fetched HTML (core needsRenderedCheck) is opened once
// in headless Chromium first, and the rendered copy is posted with it (rendered_body): Rome NY
// lists its budget books by script (scripts/lib/render.mjs). The render has its own deadline
// ([--render-deadline 60] seconds), outside the location's. A render that fails on our side (the
// browser or tab crashed, the deadline, a script's robots.txt gave no answer) reports no answer:
// an attempt, never a reject. A posting pass whose browser cannot start stops before fetching
// anything (exit 1, no totals: the wave stops, as it would in every unit); a dry run holds such
// pages instead (not posted, they stay pending).
//
// Etiquette, never relaxed (scripts/lib/polite.mjs): our real User-Agent; robots.txt honoured;
// at least 2 s between requests to one host; a bot wall is recorded as blocked_waf and never
// worked around. Locations on one host are fetched one at a time, hosts in parallel.
import { readFileSync, writeFileSync } from "node:fs";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { dryRunWrote, withoutRefusing } from "./lib/refusing-sites.mjs";
import {
  logUncaught,
  retryStats,
  runState,
  startHeartbeat,
  withDeadline,
  withRetry,
} from "./lib/retry.mjs";
import {
  allowed,
  get,
  isWall,
  paceByServer,
  robotsAnswer,
  parseRobots,
  sleep,
  slowGetter,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
  NO_ROBOTS,
} from "./lib/polite.mjs";
import { serverQueue } from "./lib/server-pace.mjs";
import { shareServers } from "./lib/shared-servers.mjs";
import { RenderFailed, RenderUnavailable, renderer } from "./lib/render.mjs";
import {
  MAX_VERIFY_PAGE_CHARS,
  MAX_WALL_BODY_CHARS,
  MAX_VERIFY_REPORTS,
  isHomepageEcho,
  needsRenderedCheck,
  slowSiteDelayMs,
  tenantProbeUrl,
} from "../core/dist/index.js";

logUncaught();
/** Locations being checked now: the wave's watchdog skips these if the pass stalls. */
const inflight = new Set();
// From the start: the queue call alone can retry for minutes, and a silent child is killed.
const heartbeat = startHeartbeat(() => ({ inflight: [...inflight] }));
const args = process.argv.slice(2);
const locationsFile = option(args, "locations", undefined);
const outFile = option(args, "out", undefined);
const via = option(args, "via", "container");
const state = option(args, "state", undefined);
const category = option(args, "category", undefined);
const slowSites = args.includes("--slow-sites");
const limit = Number(option(args, "limit", "100"));
const concurrency = Number(option(args, "concurrency", "6"));
/** Wall-clock budget for all the locations of one host (seconds). */
/** A pass where more than this share (and at least OUTAGE_MIN items) got no answer is an outage. */
const OUTAGE_SHARE = 0.8;
const OUTAGE_MIN = 10;
const HOST_DEADLINE_MS = Number(option(args, "host-deadline", slowSites ? "6600" : "300")) * 1000;
/** One request (robots.txt or the page): connect, headers and body. */
const REQUEST_TIMEOUT_MS = Number(option(args, "request-timeout", "20")) * 1000;
/**
 * One location, end to end: robots.txt, the crawl delay (≤ MAX_CRAWL_DELAY_MS) and the page. Past
 * it the location gets no answer (an attempt) and the host moves on.
 */
const LOCATION_DEADLINE_MS =
  Number(option(args, "location-deadline", slowSites ? "900" : "120")) * 1000;
const idList = (name) =>
  new Set((option(args, name, "") || "").split(",").filter(Boolean).map(Number));
const skipIds = idList("skip-ids");
const holdIds = idList("hold-ids");
const onlyIds = idList("only-ids");
const noRender = args.includes("--no-render") || slowSites;

const robotsByOrigin = new Map();

async function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    robotsByOrigin.set(
      origin,
      (async () => {
        const page = await get(`${origin}/robots.txt`, {
          timeoutMs: REQUEST_TIMEOUT_MS,
          refusals: true,
        });
        // `closed`: the site refused us, in this run or before, and was not asked.
        if (page?.refused)
          return { unreachable: true, closed: bare(page.finalUrl) === bare(origin) };
        if (page === null) return { unreachable: true };
        const kind = robotsAnswer(page);
        if (kind === "wall")
          return {
            wall: {
              wall_body: page.body.slice(0, MAX_WALL_BODY_CHARS),
              wall_robots_status: page.status,
            },
          };
        return kind === "file" ? parseRobots(page.body) : NO_ROBOTS;
      })(),
    );
  }
  return robotsByOrigin.get(origin);
}

/**
 * One location → one report, or null when the egress proxy gave no answer (stays queued).
 * `signal` aborts at the location's deadline: nothing more is requested from the site after it.
 */
const RENDER_DEADLINE_MS = Number(option(args, "render-deadline", "60")) * 1000;
/** Browser, started on the first page that needs it (robots.txt shared with the fetches). */
const browser = renderer({ robotsFor });
/** Budget pages held for want of a browser (stay pending; the pass exits 1). */
let renderHeld = 0;
let rendered = 0;
let renderUnavailable = null;

/**
 * The report, with the rendered page added when a budget guard would reject the fetched one.
 * `{held: true}` when it needed a browser and none could start.
 */
async function withRendered(loc, r) {
  if (noRender || r.access !== "ok") return r;
  const page = {
    category: loc.category,
    url: loc.url,
    finalUrl: r.final_url,
    access: r.access,
    status: r.status,
    contentType: r.content_type ?? undefined,
    // The api judges the page cut to this size: so does the question whether to render it.
    body: r.body.slice(0, MAX_VERIFY_PAGE_CHARS),
    tenantFound: r.tenant_found,
    homeEcho: r.home_echo,
  };
  if (!needsRenderedCheck(page)) return r;
  const cancel = new AbortController();
  inflight.add(loc.location_id);
  heartbeat.notify();
  try {
    const target = r.final_url || loc.url;
    // The host's delay since the page was fetched (both ends of a redirect have their own).
    const delays = await Promise.all(
      [...new Set([new URL(loc.url).origin, new URL(target).origin])].map(async (o) => {
        const robots = await robotsFor(o);
        return robots.delayMs ?? MIN_DELAY_MS;
      }),
    );
    const html = await withDeadline(
      browser.render(target, {
        delayMs: Math.min(Math.max(...delays), MAX_CRAWL_DELAY_MS),
        signal: cancel.signal,
        timeoutMs: RENDER_DEADLINE_MS,
      }),
      // Room for another render of the same host first (one at a time per host).
      2 * (RENDER_DEADLINE_MS + MAX_CRAWL_DELAY_MS) + 15_000,
      `render ${loc.location_id}`,
    );
    if (html === null) return r;
    rendered++;
    return { ...r, rendered_body: html.slice(0, MAX_VERIFY_PAGE_CHARS) };
  } catch (err) {
    if (err instanceof RenderUnavailable) {
      renderUnavailable ??= err.message;
      return { held: true };
    }
    // Ours, not the site's (a crash, the deadline, a robots.txt with no answer): no answer.
    process.stderr.write(`${loc.location_id} render: ${String(err).split("\n")[0]}\n`);
    if (!(err instanceof RenderFailed)) process.stderr.write("  (unexpected render error)\n");
    return null;
  } finally {
    cancel.abort();
    inflight.delete(loc.location_id);
    heartbeat.notify();
  }
}

/** Sites that refused a page in this run. */
const refusedSites = new Set();
async function check(loc, signal) {
  const base = { location_id: loc.location_id, fetched_at: new Date().toISOString() };
  const miss = (access) => ({ ...base, access, status: 0, final_url: loc.url, body: "" });
  const origin = new URL(loc.url).origin;
  const startedAt = Date.now();
  const robots = await robotsFor(origin);
  if (robots.closed) return { leftOut: true };
  if (robots.unreachable) return null;
  if (robots.wall) return { ...miss("blocked_waf"), ...robots.wall };
  if (!allowed(robots, loc.url) || robots.delayMs > MAX_CRAWL_DELAY_MS)
    return miss("blocked_robots");
  await sleep(robots.delayMs, signal); // after robots.txt or the page before
  if (signal.aborted) return null;
  // Another page of this site was refused while this one waited: it stays queued, and the queue
  // leaves the site out from now on (core/src/site-refusals.ts).
  if (refusedSites.has(bare(loc.url))) return { leftOut: true };
  const page = await get(loc.url, { timeoutMs: REQUEST_TIMEOUT_MS, signal, refusals: true });
  if (page === null) return null;
  if (page.refused === "site_refused" && bare(page.finalUrl) === bare(loc.url))
    return { leftOut: true };
  if (page.refused === "site_refused")
    return { ...miss("blocked_waf"), status: 403, final_url: page.finalUrl, asked: false };
  if (page.refused) return { ...miss("blocked_robots"), final_url: page.finalUrl };
  if (isWall(page)) {
    refusedSites.add(bare(page.finalUrl));
    return {
      ...miss("blocked_waf"),
      status: page.status,
      final_url: page.finalUrl,
      // Kept, so that a block can be proven later (core keepWallPage).
      wall_body: page.body.slice(0, MAX_WALL_BODY_CHARS),
    };
  }
  // The two comparisons are extras: on a site with a long Crawl-delay a redirect can leave no time
  // for them (a robots.txt and a page each, their waits), and the page read must not be lost.
  const left = LOCATION_DEADLINE_MS - (Date.now() - startedAt);
  const more = page.status === 200 && left > 3 * robots.delayMs + REQUEST_TIMEOUT_MS;
  return {
    ...base,
    access: "ok",
    status: page.status,
    final_url: page.finalUrl,
    content_type: page.contentType,
    body: page.body,
    ...(more ? await tenantFound(loc.url, signal) : {}),
    ...(more ? await homeEcho(loc, page, robots, signal) : {}),
  };
}

/** One page of --slow-sites. The getter reads robots.txt, keeps the delay and follows redirects. */
const slowGet = new Map();
let vendorRefused = false;
async function checkSlow(loc, signal) {
  const delayMs = slowSiteDelayMs(loc.url);
  if (vendorRefused || delayMs === null) return { leftOut: true };
  if (!slowGet.has(delayMs)) slowGet.set(delayMs, slowGetter(delayMs));
  const page = await slowGet.get(delayMs)(loc.url, { timeoutMs: REQUEST_TIMEOUT_MS, signal });
  if (page === null) return null;
  if (page.refused === "site_refused") return { leftOut: true };
  const wall = !page.refused && isWall(page);
  vendorRefused = wall || Boolean(page.refused);
  if (vendorRefused) process.stderr.write(`${loc.url}: ${page.refused ?? page.status}; stopping\n`);
  return {
    location_id: loc.location_id,
    fetched_at: new Date().toISOString(),
    access: page.refused ? "blocked_robots" : wall ? "blocked_waf" : "ok",
    status: page.status,
    final_url: page.finalUrl,
    ...(vendorRefused ? { body: "" } : { content_type: page.contentType, body: page.body }),
  };
}

const bare = (url) => new URL(url).hostname.replace(/^www\./i, "").toLowerCase();

/**
 * Whether an HTML page on the government's own host only served its homepage (core
 * isHomepageEcho: Oswego NY's /budget). The homepage is fetched once per website per pass,
 * politely, after the page; {home_echo} only when the two were compared.
 */
const homepages = new Map();
async function homeEcho(loc, page, robots, signal) {
  try {
    if (!loc.website_url || !/html|xml/i.test(page.contentType || "html")) return {};
    if (bare(loc.url) !== bare(loc.website_url)) return {};
    // The website's own origin (www or not, http or https) has its own robots.txt.
    const homeRobots = await robotsFor(new URL(loc.website_url).origin);
    if (homeRobots.unreachable || homeRobots.wall || !allowed(homeRobots, loc.website_url))
      return {};
    if (homeRobots.delayMs > MAX_CRAWL_DELAY_MS) return {};
    if (!homepages.has(loc.website_url)) {
      homepages.set(
        loc.website_url,
        (async () => {
          await sleep(Math.max(robots.delayMs, homeRobots.delayMs), signal);
          if (signal.aborted) return null;
          return get(loc.website_url, { timeoutMs: REQUEST_TIMEOUT_MS, signal });
        })(),
      );
    }
    const home = await homepages.get(loc.website_url);
    // Cut short by this location's deadline: the next location of the website asks again.
    if (!home && signal.aborted) homepages.delete(loc.website_url);
    if (!home || home.status !== 200 || isWall(home)) return {};
    return {
      home_echo: isHomepageEcho(
        { url: loc.url, finalUrl: page.finalUrl, body: page.body },
        { url: loc.website_url, finalUrl: home.finalUrl, body: home.body },
      ),
    };
  } catch {
    if (signal.aborted) homepages.delete(loc.website_url); // not this pass's answer for others
    return {}; // no comparison: the page is judged as before
  }
}

/**
 * A vendor whose page is the same shell for every tenant (CivicClerk): ask its public API whether
 * this tenant exists (core tenantProbeUrl), politely. {tenant_found} only on a clear 404 or 200.
 * One request per tenant per pass, shared by every location naming it (they can sit in different
 * host groups that run in parallel: a cached answer keeps the api host to one request), with its
 * own short timeout so a slow api never costs the page already fetched.
 */
const tenantAnswers = new Map();
function tenantFound(url, signal) {
  const probe = tenantProbeUrl(url);
  if (probe === null) return Promise.resolve({});
  if (!tenantAnswers.has(probe)) tenantAnswers.set(probe, askTenant(probe, signal));
  return tenantAnswers.get(probe);
}
const PROBE_TIMEOUT_MS = Math.min(REQUEST_TIMEOUT_MS, 10_000);
async function askTenant(probe, signal) {
  try {
    const robots = await robotsFor(new URL(probe).origin);
    if (robots.unreachable || robots.wall || !allowed(robots, probe)) return {};
    if (robots.delayMs > MAX_CRAWL_DELAY_MS) return {};
    await sleep(Math.max(robots.delayMs, MIN_DELAY_MS), signal);
    if (signal.aborted) return {};
    const api = await get(probe, { timeoutMs: PROBE_TIMEOUT_MS, signal });
    if (api?.status === 404) return { tenant_found: false };
    if (api?.status === 200) return { tenant_found: true };
    process.stderr.write(`${probe}: no clear answer (${api ? `HTTP ${api.status}` : "none"})\n`);
  } catch {
    // No clear answer: the page is judged as before.
  }
  return {};
}

async function locations() {
  if (locationsFile) {
    const listed = readFileSync(locationsFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => l.split("\t"))
      .map(([id, government_id, candidate, cat, url, website_url]) => ({
        location_id: Number(id),
        government_id,
        website_candidate_id: Number(candidate),
        category: cat,
        url,
        website_url: website_url || null,
      }));
    return leaveOut(listed);
  }
  const q = new URLSearchParams({ limit: String(limit) });
  if (slowSites) q.set("slow_sites", "1");
  if (state) q.set("state", state);
  if (category) q.set("category", category);
  const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
  const { items } = await withRetry("verify-queue", () =>
    call("GET", `/admin/essentials/verify-queue?${q}`),
  );
  return leaveOut(items);
}
const leaveOut = (list) =>
  withoutRefusing(args, list, { id: (l) => l.government_id, urls: (l) => [l.url] });

// A posting pass checks its browser first: one that cannot render would hold every would-be
// reject, pass after pass, while they keep their places at the head of the queue.
if (!noRender && !(outFile || locationsFile) && (!category || category === "budget_finance")) {
  try {
    await browser.ready();
  } catch (err) {
    process.stderr.write(
      `error: ${String(err.message ?? err)}; nothing fetched. Pass --no-render to judge budget pages on their HTML alone.\n`,
    );
    await browser.shutdown();
    process.exit(1);
  }
}
runState.stage = "queue";
const list = await locations();
runState.stage = "fetching";
let doneLocs = 0;
const byHost = new Map();
const skipped = [];
let held = 0;
for (const loc of list) {
  if (skipIds.has(loc.location_id)) {
    skipped.push(loc);
    continue;
  }
  if (holdIds.has(loc.location_id) || (onlyIds.size > 0 && !onlyIds.has(loc.location_id))) {
    held++;
    continue;
  }
  let host;
  try {
    host = new URL(loc.url).hostname;
  } catch {
    continue;
  }
  if (slowSites) host = "the vendor's one server";
  byHost.set(host, [...(byHost.get(host) ?? []), loc]);
}
const hosts = [...byHost];
// One host of a server at a time, and the server's pace: many towns' sites can share it.
const pace = paceByServer({ share: await shareServers(args) });
const queue = await serverQueue(hosts, ([host]) => host, pace);
const dry = Boolean(outFile || locationsFile);
const call = dry ? null : adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const reports = []; // a dry run keeps everything for the file
const counts = {};
const totals = {};
let noAnswer = 0; // host budget ran out: not fetched, not an attempt
let leftOut = 0; // not asked, the site refused us in this run: stays queued
const noAnswerLocs = []; // fetched and got no answer: an attempt
let failedBatches = 0;
const buffer = [];
let flushChain = Promise.resolve();
const noAnswerReport = (loc) => ({
  location_id: loc.location_id,
  fetched_at: new Date().toISOString(),
  access: "no_answer",
  status: 0,
  final_url: loc.url,
  body: "",
});

/** Posts a batch after the previous one; a kill loses at most the reports not yet posted. */
function enqueuePost(batch) {
  flushChain = flushChain.then(async () => {
    try {
      const r = await withRetry("verify", () =>
        call("POST", "/admin/essentials/verify", { via, reports: batch }),
      );
      for (const [k, v] of Object.entries(r)) totals[k] = (totals[k] ?? 0) + v;
    } catch {
      // Not posted: those locations stay pending and the next pass fetches them again.
      failedBatches++;
    }
  });
}

function collect(r) {
  counts[r.access] = (counts[r.access] ?? 0) + 1;
  if (dry) {
    reports.push(r);
    return;
  }
  buffer.push(r);
  if (buffer.length >= MAX_VERIFY_REPORTS) enqueuePost(buffer.splice(0, MAX_VERIFY_REPORTS));
}

await Promise.all(
  Array.from({ length: Math.min(concurrency, hosts.length) }, async () => {
    for (let turn; (turn = await queue.next()) !== null; turn.done()) {
      const [, group] = turn.item;
      const deadline = Date.now() + HOST_DEADLINE_MS;
      for (const [i, loc] of group.entries()) {
        if (Date.now() > deadline) {
          // Out of time for this host: the rest stay pending for the next pass.
          noAnswer += group.length - i;
          break;
        }
        let r;
        inflight.add(loc.location_id);
        heartbeat.notify();
        const cancel = new AbortController();
        try {
          r = await withDeadline(
            (slowSites ? checkSlow : check)(loc, cancel.signal),
            LOCATION_DEADLINE_MS,
            `location ${loc.location_id}`,
          );
        } catch (err) {
          process.stderr.write(`${loc.location_id} ${loc.url}: ${String(err)}\n`);
          r = null;
        } finally {
          cancel.abort(); // past the deadline: stop the abandoned check too
          inflight.delete(loc.location_id);
          heartbeat.notify(); // keep the watchdog's in-flight list exact
        }
        if (r === null) {
          noAnswerLocs.push(loc);
          continue;
        }
        if (r.leftOut) {
          leftOut++;
          continue;
        }
        r = await withRendered(loc, r);
        if (r === null) {
          noAnswerLocs.push(loc); // the render failed on our side: an attempt, never a reject
          continue;
        }
        if (r.held) {
          renderHeld++;
          continue;
        }
        runState.detail = `${++doneLocs}/${list.length} locations`;
        collect(r);
        // An address that led to another site's wall says nothing about this one.
        if (!slowSites && r.access === "blocked_waf" && bare(r.final_url) === bare(loc.url)) {
          // The wall is up: stop asking this host; its other locations are blocked too.
          for (const rest of group.slice(i + 1)) {
            collect({
              location_id: rest.location_id,
              fetched_at: r.fetched_at,
              access: "blocked_waf",
              status: 403,
              final_url: rest.url,
              body: "",
              asked: false,
            });
          }
          break;
        }
      }
    }
  }),
);
// The heartbeat keeps going while reports are posted (its timer never holds the process open).
if (leftOut > 0) process.stderr.write(`${leftOut} not asked: their site refused us in this run\n`);
runState.stage = "posting";
const fetchedCount = Object.values(counts).reduce((a, b) => a + b, 0);
// Most of a pass getting no answer is an outage (the proxy, the api, our own network), not
// forty dead hosts: report nothing, so a bad hour cannot use up anyone's attempts.
const outage =
  noAnswerLocs.length >= OUTAGE_MIN &&
  noAnswerLocs.length / (noAnswerLocs.length + fetchedCount) > OUTAGE_SHARE;
if (outage)
  process.stderr.write(
    `warning: ${noAnswerLocs.length} of ${noAnswerLocs.length + fetchedCount} fetches got no answer: treated as an outage, no attempts reported\n`,
  );
else for (const loc of noAnswerLocs) collect(noAnswerReport(loc));
process.stderr.write(
  `fetched ${fetchedCount} (${JSON.stringify(counts)}), no answer ${noAnswerLocs.length}${outage ? " (outage)" : ""}, not reached ${noAnswer}${skipped.length ? `, skipped ${skipped.length} (stuck)` : ""}${held ? `, held ${held}` : ""}\n`,
);
await browser.shutdown();
if (rendered || renderHeld)
  process.stderr.write(
    `rendered ${rendered} budget page(s) before a guard verdict${renderHeld ? `; held ${renderHeld} that needed a browser (${renderUnavailable}): pass --no-render to judge them on their HTML` : ""}\n`,
  );
if (renderHeld > 0) process.exitCode = 1;
// Stuck (the watchdog's probe): an attempt each, whatever the outage check said. Collected only
// now, after the fetching a stall could kill, so a killed rerun cannot post them twice.
for (const loc of skipped) collect(noAnswerReport(loc));

if (dry) {
  writeFileSync(outFile ?? "essentials-verify.json", JSON.stringify({ via, reports }));
  process.stderr.write(`wrote ${outFile ?? "essentials-verify.json"} (${await dryRunWrote()})\n`);
} else {
  while (buffer.length > 0) enqueuePost(buffer.splice(0, MAX_VERIFY_REPORTS));
  await flushChain;
  runState.stage = "done";
  process.stdout.write(
    `${JSON.stringify({ ...totals, ...(rendered ? { rendered } : {}), ...(renderHeld ? { renderHeld } : {}), ...(failedBatches ? { failedBatches } : {}), ...(retryStats.failedAttempts ? { failedAttempts: retryStats.failedAttempts } : {}) })}\n`,
  );
  if (failedBatches > 0) process.exitCode = 1;
}
