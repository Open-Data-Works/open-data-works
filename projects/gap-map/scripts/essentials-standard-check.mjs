#!/usr/bin/env node
// Lane B, lane 2b: the standard check (core/src/essentials-standard.ts). For every
// (government, category) pair detection left unresolved or none_found, run the same fixed, no-AI
// check: the homepage's known vendor links, the sitemap, and a short fixed list of common paths on
// the government's own host. A find goes to the api as a pending location (verification judges
// it); a check that ran in full and found nothing is recorded as "not found after a standard
// check", with the date and each step's result.
//
//   node projects/gap-map/scripts/essentials-standard-check.mjs [--states OH,PA] [--limit 200]
//       [--concurrency 8] [--after <government id>] [--cursor-file FILE] [--log FILE]
//       [--max-minutes 110] [--site-deadline 240] [--via container] [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/essentials-standard-check.mjs --sites queue.json --out checks.json
//       (dry run, no admin key: queue.json is a list of GET /admin/essentials/standard-queue items)
//
// Parallel streams: run one process per group of states (`--states`); inside one, `--concurrency`
// sites at a time, and every request waits its host's turn (robots Crawl-delay, ≥ 2 s per host),
// so two governments on one host never double its rate. Resumable: the queue drops pairs once
// recorded, and the cursor (the last government id per state, kept in --cursor-file) lets a run
// that stopped carry on where it was; a run that started from a cursor and reaches the end of a
// state goes on from the state's start, once, for the sites before the cursor. A site is checked
// at most once per run: pairs left incomplete are retried by the next run.
//
// Etiquette, never relaxed: our real User-Agent; robots.txt for every origin asked; a bot wall
// stops the site (recorded, never worked around); a Crawl-delay over 30 s is blocked_robots.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { withoutRefusing } from "./lib/refusing-sites.mjs";
import { logUncaught, retryStats, runState, startHeartbeat, withRetry } from "./lib/retry.mjs";
import {
  allowed,
  get,
  isWall,
  parseRobots,
  robotsAnswer,
  resolve,
  sleep,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
  NO_ROBOTS,
} from "./lib/polite.mjs";
import {
  ESSENTIAL_CATEGORIES,
  MAX_SITEMAP_URLS,
  MAX_STANDARD_REPORTS,
  MAX_STANDARD_SITEMAP_FILES,
  MIN_STANDARD_SCORE,
  STANDARD_CHECK_VERSION,
  detectFromLinks,
  detectFromSitemap,
  extractOutboundLinksWithText,
  inScope,
  landedScope,
  orderSitemaps,
  sitemapLocs,
  standardPathResult,
  standardPathUrls,
  siteHostOf,
} from "../core/dist/index.js";

logUncaught();
startHeartbeat(() => ({}));
const args = process.argv.slice(2);
const sitesFile = option(args, "sites", undefined);
const outFile = option(args, "out", undefined);
const via = option(args, "via", "container");
const states = (option(args, "states", "") ?? "")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const limit = Number(option(args, "limit", "200"));
const concurrency = Number(option(args, "concurrency", "8"));
const startAfter = option(args, "after", undefined);
const cursorFile = option(args, "cursor-file", undefined);
const logFile = option(args, "log", undefined);
const maxMinutes = Number(option(args, "max-minutes", "110"));
/** Wall-clock budget for one site: a tarpit must not hold a stream for hours. */
const SITE_DEADLINE_MS = Number(option(args, "site-deadline", "240")) * 1000;
const PAGE = 50;
/** The api's limit on a URL (parseStandardChecks). */
const MAX_URL_CHARS = 2000;
const OUTAGE_SHARE = 0.8;
const OUTAGE_MIN = 10;
const dry = Boolean(sitesFile || outFile);
const startedAt = Date.now();
const stopAt = startedAt + maxMinutes * 60_000;

/** One line to stdout (and the log file): start, progress, end. */
function logLine(event, fields) {
  const line = JSON.stringify({ event, at: new Date().toISOString(), ...fields });
  process.stdout.write(`${line}\n`);
  if (logFile) appendFileSync(logFile, `${line}\n`);
}

// --- per-host turns -------------------------------------------------------------------------
/**
 * When each host was last asked (or is booked to be), and the longest delay it has asked for. A
 * request waits until that delay after the host's last request: the caller's delay (its robots.txt
 * Crawl-delay, ≥ 2 s) or any longer one the host asked before, whichever origin or stream asks
 * (http and https of a host, two governments on one host). The slot is booked before waiting, so
 * streams that share a host take turns.
 */
const lastAsked = new Map();
const hostDelay = new Map();
async function hostTurn(url, delayMs) {
  const host = new URL(url).host.toLowerCase().replace(/^www\./, "");
  const delay = Math.max(delayMs, hostDelay.get(host) ?? 0);
  hostDelay.set(host, delay);
  const now = Date.now();
  const last = lastAsked.get(host);
  const slot = last === undefined ? now : Math.max(now, last + delay);
  lastAsked.set(host, slot);
  if (slot > now) await sleep(slot - now);
}

async function check(site) {
  const checkedAt = new Date().toISOString();
  const open = site.categories.filter((c) => ESSENTIAL_CATEGORIES.includes(c));
  const rejected = new Set((site.rejected ?? []).map((r) => `${r.category} ${r.url}`));
  const base = {
    government_id: site.id,
    website_candidate_id: site.website_candidate_id,
    checked_at: checkedAt,
  };
  const bare = (outcome) => ({
    ...base,
    outcome,
    categories: open.map((category) => ({ category })),
  });
  if (site.page_scope) return bare("page_scope");
  const deadline = Date.now() + SITE_DEADLINE_MS;
  const timeLeft = () => Date.now() < deadline;

  const origin = new URL(site.website_url).origin;
  /** The site's host, and the vendor's it lands on when its pages are there. */
  const ownHosts = new Set([siteHostOf(origin)]);
  await hostTurn(origin, MIN_DELAY_MS);
  const robotsPage = await get(`${origin}/robots.txt`, { refusals: true });
  // Refused us in this run, so not asked; or it leads to a site that did.
  if (robotsPage?.refused)
    return ownHosts.has(siteHostOf(robotsPage.finalUrl)) ? undefined : bare("unreachable");
  if (robotsPage === null) return bare("unreachable");
  // A server error on robots.txt means "ask nothing for now" (RFC 9309 §2.3.1.4).
  if (robotsPage.status >= 500) return bare("unreachable");
  const kind = robotsAnswer(robotsPage);
  if (kind === "wall") return bare("blocked_waf");
  const robots = kind === "file" ? parseRobots(robotsPage.body) : NO_ROBOTS;
  if (!allowed(robots, site.website_url) || robots.delayMs > MAX_CRAWL_DELAY_MS)
    return bare("blocked_robots");
  const robotsByOrigin = new Map([[origin, robots]]);
  /** robots.txt of another origin (a landing elsewhere); null = ask that host nothing. */
  const robotsFor = async (url) => {
    const o = new URL(url).origin;
    if (!robotsByOrigin.has(o)) {
      await hostTurn(o, MIN_DELAY_MS);
      const r = await get(`${o}/robots.txt`);
      const k = r && robotsAnswer(r);
      robotsByOrigin.set(
        o,
        k === "file" ? parseRobots(r.body) : k === "none" && r.status < 500 ? NO_ROBOTS : null,
      );
    }
    return robotsByOrigin.get(o);
  };
  let walled = false;
  /**
   * One polite fetch: {page} | {robots} | {noAnswer} | {wall}. An address that leads to another site
   * which refuses us is one we may not read, like `robots`; this site has refused nothing.
   */
  const fetchOne = async (url) => {
    if (walled) return { wall: true };
    const r = await robotsFor(url);
    if (r === null) return { noAnswer: true };
    if (!allowed(r, url) || r.delayMs > MAX_CRAWL_DELAY_MS) return { robots: true };
    if (!timeLeft()) return { noAnswer: true };
    await hostTurn(url, r.delayMs);
    const p = await get(url, { refusals: true });
    if (p === null) return { noAnswer: true };
    if (p.refused === "site_refused" && ownHosts.has(siteHostOf(p.finalUrl))) {
      walled = true; // another check met the wall
      return { wall: true, notAsked: true };
    }
    if (p.refused === "site_refused") return { robots: true, elsewhere: true };
    if (p.refused) return { robots: true };
    if (isWall(p)) {
      if (!ownHosts.has(siteHostOf(p.finalUrl))) return { robots: true, elsewhere: true };
      walled = true;
      return { wall: true, status: p.status };
    }
    return { page: { url, finalUrl: p.finalUrl, status: p.status, body: p.body } };
  };

  const homeAnswer = await fetchOne(site.website_url);
  if (homeAnswer.notAsked) return undefined;
  if (homeAnswer.wall) return bare("blocked_waf");
  if (homeAnswer.elsewhere) return bare("unreachable");
  if (homeAnswer.robots) return bare("blocked_robots");
  if (!homeAnswer.page || homeAnswer.page.status !== 200) return bare("unreachable");
  const home = homeAnswer.page;
  const scope = landedScope(site.website_url, home.finalUrl);
  if (!scope || scope.kind !== "site") return bare("page_scope");
  ownHosts.add(siteHostOf(home.finalUrl));
  // Landed on another host that is not a vendor origin: the website on record is out of date
  // (lane A's to fix); the fixed paths would be asked of the wrong host.
  if (new URL(home.finalUrl).hostname.toLowerCase().replace(/^www\./, "") !== scope.host)
    return bare("landed_off_host");

  const finds = new Map();
  // A rejected URL is never proposed again; nor is one too long for the api to take (it would
  // refuse the whole batch of reports).
  const notRejected = (category, url) =>
    url.length <= MAX_URL_CHARS && !rejected.has(`${category} ${url}`);

  // 1. vendor_links: the homepage's links a vendor fingerprint or a CMS module path names.
  const links = extractOutboundLinksWithText(home.body, home.finalUrl);
  const linkHits = detectFromLinks(links, { siteHost: scope.host });
  for (const category of open) {
    const hit = linkHits.find(
      (h) =>
        h.category === category &&
        (h.method === "vendor_link" || (h.method === "module_path" && inScope(scope, h.url))) &&
        notRejected(category, h.url),
    );
    if (hit)
      finds.set(category, {
        url: hit.url,
        method: hit.method,
        score: hit.score,
        vendor: hit.vendor,
        label: hit.label,
        found_on: home.url,
        step: "vendor_links",
      });
  }

  // 2. sitemap: robots-listed files, else /sitemap.xml; an index's children pages first.
  let sitemap = { status: "skipped", files: 0, urls: 0 };
  if (open.some((c) => !finds.has(c))) {
    const listed = robots.sitemaps
      .map((u) => resolve(u, origin))
      .filter(Boolean)
      .slice(0, 3);
    const fallback = `${origin}/sitemap.xml`;
    const queue = listed.length > 0 ? listed : [fallback];
    const urls = new Set();
    let files = 0;
    let status = "none";
    let anyAllowed = false;
    for (let n = 0; queue.length > 0 && n < MAX_STANDARD_SITEMAP_FILES; n++) {
      const sm = queue.shift();
      const a = await fetchOne(sm);
      if (a.robots) continue;
      anyAllowed = true;
      if (a.wall) {
        status = "wall";
        break;
      }
      if (a.noAnswer) {
        status = "no_answer";
        break;
      }
      const { index, urls: locs } =
        a.page.status === 200 ? sitemapLocs(a.page.body) : { index: false, urls: [] };
      if (index || locs.length > 0) files++;
      if (index)
        queue.unshift(...orderSitemaps(locs.map((u) => resolve(u, origin)).filter(Boolean)));
      else for (const u of locs) if (urls.size < MAX_SITEMAP_URLS) urls.add(u);
      if (queue.length === 0 && urls.size === 0 && !listed.includes(fallback) && sm !== fallback)
        queue.push(fallback);
    }
    if (status === "none" && files > 0) status = "ran";
    if (status === "none" && !anyAllowed) status = "robots";
    sitemap = { status, files, urls: urls.size };
    if (status === "ran") {
      const hits = detectFromSitemap([...urls].filter((u) => inScope(scope, u)));
      for (const category of open) {
        if (finds.has(category)) continue;
        const hit = hits.find(
          (h) =>
            h.category === category &&
            h.score >= MIN_STANDARD_SCORE &&
            notRejected(category, h.url),
        );
        if (hit)
          finds.set(category, {
            url: hit.url,
            method: hit.method,
            score: hit.score,
            vendor: null,
            label: null,
            found_on: "sitemap",
            step: "sitemap",
          });
      }
    }
  }

  // 3. common_paths: the fixed paths of each category still open, stopping at the first page.
  const categories = [];
  for (const category of open) {
    const found = finds.get(category);
    const steps = {
      vendor_links: { status: "ran", links: links.length },
      sitemap: found?.step === "vendor_links" ? { status: "skipped", files: 0, urls: 0 } : sitemap,
      common_paths: { status: "skipped", paths: [] },
    };
    if (!found) {
      steps.common_paths.status = "ran";
      for (const url of standardPathUrls(site.website_url, home.finalUrl, category)) {
        const a = await fetchOne(url);
        if (a.robots) {
          steps.common_paths.paths.push({ url, http: null, result: "robots" });
          continue;
        }
        if (a.wall) {
          steps.common_paths.paths.push({ url, http: a.status ?? null, result: "wall" });
          continue;
        }
        const judged = standardPathResult(
          category,
          scope,
          { url: home.url, finalUrl: home.finalUrl, status: home.status, body: home.body },
          a.noAnswer ? null : a.page,
        );
        const http = a.page?.status ?? null;
        if (judged.find && !notRejected(category, judged.find.url)) {
          steps.common_paths.paths.push({ url, http, result: "rejected_before" });
          continue;
        }
        steps.common_paths.paths.push({ url, http, result: judged.result });
        if (judged.find) {
          const f = judged.find;
          finds.set(category, {
            url: f.url,
            method: f.method,
            score: f.score,
            vendor: f.vendor,
            label: f.label,
            found_on: f.foundOn,
            step: f.step,
          });
          break;
        }
      }
    }
    categories.push({ category, find: finds.get(category) ?? null, steps });
  }
  return { ...base, outcome: "checked", categories };
}

// --- the run ---------------------------------------------------------------------------------
const call = dry ? null : adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const cursors =
  cursorFile && existsSync(cursorFile) ? JSON.parse(readFileSync(cursorFile, "utf8")) : {};
const saveCursor = (state, id) => {
  cursors[state] = id;
  if (cursorFile) writeFileSync(cursorFile, JSON.stringify(cursors));
};

const totals = {}; // api counts
const outcomes = {};
const local = { sites: 0, pairs: 0, found: 0, nothing: 0, incomplete: 0, by_step: {} };
const reports = [];
let buffer = [];
let failedBatches = 0;
let flushChain = Promise.resolve();
const noAnswer = [];
/** Governments checked in this run (reported or held): never fetched twice in one run. */
const seenIds = new Set();

function tally(r) {
  outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  local.sites++;
  local.pairs += r.categories.length;
  if (r.outcome !== "checked") return;
  for (const c of r.categories) {
    if (c.find) {
      local.found++;
      local.by_step[c.find.step] = (local.by_step[c.find.step] ?? 0) + 1;
    } else if (
      c.steps.sitemap.status === "no_answer" ||
      c.steps.sitemap.status === "wall" ||
      c.steps.common_paths.paths.some((p) => p.result === "no_answer" || p.result === "wall")
    )
      local.incomplete++;
    else local.nothing++;
  }
}

function enqueuePost(batch) {
  flushChain = flushChain.then(async () => {
    try {
      const r = await withRetry("standard-check", () =>
        call("POST", "/admin/essentials/standard-check", {
          version: STANDARD_CHECK_VERSION,
          via,
          reports: batch,
        }),
      );
      for (const [k, v] of Object.entries(r.counts ?? {})) totals[k] = (totals[k] ?? 0) + v;
    } catch {
      failedBatches++; // not posted: those pairs stay queued for the next run
    }
  });
}

function keep(r) {
  tally(r);
  if (dry) reports.push(r);
  else {
    buffer.push(r);
    if (buffer.length >= MAX_STANDARD_REPORTS) enqueuePost(buffer.splice(0, MAX_STANDARD_REPORTS));
  }
}

async function runSites(list) {
  const work = [...list];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, work.length) }, async () => {
      while (work.length > 0) {
        const site = work.shift();
        let r;
        try {
          r = await check(site);
        } catch (err) {
          process.stderr.write(`${site.id}: ${String(err)}\n`);
          r = null;
        }
        runState.detail = `${local.sites + noAnswer.length + 1} sites`;
        // An unreachable site is held until the pass ends: most of a pass with no answer is an
        // outage (proxy, network), and an outage must not use up anyone's tries.
        if (r === undefined) continue; // stays queued
        if (r === null || r.outcome === "unreachable")
          noAnswer.push(r ?? { ...site, outcome: null });
        else keep(r);
      }
    }),
  );
}

async function queuePage(state, after, n) {
  const q = new URLSearchParams({ limit: String(n) });
  if (state) q.set("state", state);
  if (after) q.set("after", after);
  const res = await withRetry("standard-queue", () =>
    call("GET", `/admin/essentials/standard-queue?${q}`),
  );
  return res.items;
}

logLine("start", {
  version: STANDARD_CHECK_VERSION,
  states: states.length > 0 ? states : "all",
  limit,
  concurrency,
  dry,
});
runState.stage = "checking";
let checkedSites = 0;
const leaveOut = (list) =>
  withoutRefusing(args, list, { id: (g) => g.id, urls: (g) => [g.website_url, g.landing_url] });
if (sitesFile) {
  const list = await leaveOut(JSON.parse(readFileSync(sitesFile, "utf8")).slice(0, limit));
  await runSites(list);
  checkedSites = list.length;
} else {
  for (const state of states.length > 0 ? states : [null]) {
    const key = state ?? "all";
    let after = startAfter ?? cursors[key] ?? null;
    let wrapped = after === null;
    while (checkedSites < limit && Date.now() < stopAt) {
      const page = await queuePage(state, after, Math.min(PAGE, limit - checkedSites));
      if (page.length === 0) {
        if (wrapped) break;
        // The end of the state: post what is held, then start over once for pairs left
        // incomplete. Sites this run already checked are never checked twice in one run.
        while (buffer.length > 0) enqueuePost(buffer.splice(0, MAX_STANDARD_REPORTS));
        await flushChain;
        wrapped = true;
        after = null;
        continue;
      }
      after = page[page.length - 1].id;
      const items = await leaveOut(page.filter((g) => !seenIds.has(g.id)));
      for (const g of items) seenIds.add(g.id);
      await runSites(items);
      checkedSites += items.length;
      saveCursor(key, after);
      logLine("progress", { state: key, last: after, sites: checkedSites, ...local });
    }
    if (checkedSites >= limit || Date.now() >= stopAt) break;
  }
}

runState.stage = "posting";
const outage =
  noAnswer.length >= OUTAGE_MIN && noAnswer.length / (noAnswer.length + local.sites) > OUTAGE_SHARE;
if (outage)
  process.stderr.write(
    `warning: ${noAnswer.length} of ${noAnswer.length + local.sites} sites got no answer: treated as an outage, none recorded\n`,
  );
else
  for (const r of noAnswer) {
    if (r.outcome === "unreachable") keep(r);
    else
      keep({
        government_id: r.id,
        website_candidate_id: r.website_candidate_id,
        checked_at: new Date().toISOString(),
        outcome: "unreachable",
        categories: r.categories.map((category) => ({ category })),
      });
  }

const minutes = Math.round((Date.now() - startedAt) / 600) / 100;
if (dry) {
  writeFileSync(
    outFile ?? "essentials-standard-check.json",
    JSON.stringify({ version: STANDARD_CHECK_VERSION, via, reports }),
  );
} else {
  while (buffer.length > 0) enqueuePost(buffer.splice(0, MAX_STANDARD_REPORTS));
  await flushChain;
}
runState.stage = "done";
logLine("end", {
  minutes,
  sites: local.sites,
  sites_per_minute: minutes > 0 ? Math.round((local.sites / minutes) * 10) / 10 : null,
  outcomes,
  pairs: local.pairs,
  found: local.found,
  found_by_step: local.by_step,
  nothing_found: local.nothing,
  incomplete: local.incomplete,
  ...(outage ? { outage_not_recorded: noAnswer.length } : {}),
  ...(dry ? { wrote: outFile ?? "essentials-standard-check.json" } : { api: totals }),
  ...(failedBatches ? { failedBatches } : {}),
  ...(retryStats.failedAttempts ? { failedAttempts: retryStats.failedAttempts } : {}),
});
if (failedBatches > 0) process.exitCode = 1;
