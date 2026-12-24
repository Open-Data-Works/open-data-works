#!/usr/bin/env node
// Lane B crawler (.claude/skills/civic-essentials/SKILL.md): for each found website not yet
// crawled, fetch a handful of pages politely and post them to the api, which stores them raw in
// R2 and records where each civic essential seems to live (pending until verified).
// --recrawl crawls the websites an admin asked to crawl again (essentials-recrawl.mjs).
//
//   node projects/gap-map/scripts/essentials-crawl.mjs [--state OH] [--limit 50] [--random] [--retry-partial | --recrawl]
//       [--concurrency 6] [--via container] [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/essentials-crawl.mjs --sites sites.tsv --out crawl.json
//       (dry run: tab-separated id, website_candidate_id, website_url per line. No result is posted,
//        but a site that refuses it is written down, for all our readers)
//
// Etiquette, never relaxed: our real User-Agent; robots.txt honoured (the most specific group
// for our token, else `*`; Allow/Disallow with wildcards; Crawl-delay, at least 2 s between
// requests to one host, and to one server, which hundreds of towns can share); at most
// MAX_CRAWL_PAGES pages per site, plus MAX_PROBE_PAGES probes of PROBE_PATHS (/budget, /finance,
// /transparency) when nothing found named the category. A bot wall (403/429 or a challenge page)
// is recorded as blocked_waf and never worked around. One site of a server is read at a time, and
// once two of its sites refuse us, its others are not asked in this run: they stay queued.
import { writeFileSync, readFileSync } from "node:fs";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { dryRunWrote, withoutRefusing } from "./lib/refusing-sites.mjs";
import { logUncaught, retryStats, runState, startHeartbeat, withRetry } from "./lib/retry.mjs";
import {
  allowed,
  get,
  isWall,
  paceByServer,
  parseRobots,
  robotsAnswer,
  resolve,
  sleep,
  MAX_CRAWL_DELAY_MS,
  NO_ROBOTS,
} from "./lib/polite.mjs";
import { serverQueue } from "./lib/server-pace.mjs";
import { shareServers } from "./lib/shared-servers.mjs";
import {
  MAX_CRAWL_PAGES,
  MAX_CRAWL_REPORTS,
  MAX_PROBE_PAGES,
  PROBE_PATHS,
  detectCrawl,
  probeUrls,
  landedScope,
  extractOutboundLinksWithText,
  framedPages,
  hubLinks,
  inScope,
  orderSitemaps,
  sitemapLocs,
  siteHostOf,
} from "../core/dist/index.js";

const MAX_SITEMAP_FETCHES = 4;

logUncaught();
startHeartbeat(() => ({})); // essentials-wave.mjs kills a pass that stops beating
const args = process.argv.slice(2);
const sitesFile = option(args, "sites", undefined);
const outFile = option(args, "out", undefined);
const via = option(args, "via", "container");
const state = option(args, "state", undefined);
const random = args.includes("--random");
const retryPartial = args.includes("--retry-partial");
const recrawl = args.includes("--recrawl");
const limit = Number(option(args, "limit", "50"));
const concurrency = Number(option(args, "concurrency", "6"));
/** Wall-clock budget for one site (seconds): a tarpit must not hold a worker for hours. */
/** A pass where more than this share (and at least OUTAGE_MIN sites) got no answer is an outage. */
const OUTAGE_SHARE = 0.8;
const OUTAGE_MIN = 10;
const SITE_DEADLINE_MS = Number(option(args, "site-deadline", "120")) * 1000;

const pace = paceByServer({ share: await shareServers(args) });

async function crawl(site) {
  const crawledAt = new Date().toISOString();
  const base = {
    government_id: site.id,
    website_candidate_id: site.candidate,
    crawled_at: crawledAt,
  };
  const origin = new URL(site.url).origin;
  const deadline = Date.now() + SITE_DEADLINE_MS;
  /** The site's host, and the vendor's it lands on when its pages are there. */
  const ownHosts = new Set([siteHostOf(site.url)]);
  const sameSite = (url) => ownHosts.has(siteHostOf(url));
  /** Waits `ms` unless the site's budget would run out first. */
  const wait = async (ms) => {
    if (Date.now() + ms > deadline) return false;
    await sleep(ms);
    return true;
  };
  const robotsPage = await get(`${origin}/robots.txt`, { refusals: true });
  if (robotsPage === null) return null; // no answer: nothing to say about the site
  // Refused us in this run, so not asked; or it leads to a site that did.
  if (robotsPage.refused) return sameSite(robotsPage.finalUrl) ? undefined : null;
  const robotsKind = robotsAnswer(robotsPage);
  const walledAt = (p) => ({
    ...base,
    site_access: "blocked_waf",
    pages: [],
    sitemap_urls: null,
    refused_url: p.finalUrl,
  });
  if (robotsKind === "wall") return walledAt(robotsPage);
  const robots = robotsKind === "file" ? parseRobots(robotsPage.body) : NO_ROBOTS;
  if (!allowed(robots, site.url) || robots.delayMs > MAX_CRAWL_DELAY_MS)
    return { ...base, site_access: "blocked_robots", pages: [], sitemap_urls: null };

  if (!(await wait(robots.delayMs)))
    return { ...base, site_access: "unreachable", pages: [], sitemap_urls: null };
  const home = await get(site.url, { refusals: true });
  if (home === null) return null;
  // The website redirects to an address its robots.txt closes to us.
  // It redirects to a site that refused us, or is one since its robots.txt was read.
  if (home.refused === "site_refused") return sameSite(home.finalUrl) ? undefined : null;
  if (home.refused)
    return { ...base, site_access: "blocked_robots", pages: [], sitemap_urls: null };
  if (isWall(home)) return walledAt(home);
  const pages = [{ url: site.url, final_url: home.finalUrl, status: home.status, body: home.body }];
  // On a vendor origin the landing is the site (landedScope): its pages and links are there.
  const scope = landedScope(site.url, home.finalUrl);
  if (scope?.kind === "site") ownHosts.add(siteHostOf(home.finalUrl));
  let partial = home.status !== 200;
  /** A wall came down mid-crawl: ask that site nothing more (no sitemap, no probes). */
  let walled = false;
  let refusedUrl = null;
  /** robots.txt per origin: a frame or a redirect can lead to another host, which has its own. */
  const robotsByOrigin = new Map([[origin, robots]]);
  const robotsFor = async (url) => {
    const o = new URL(url).origin;
    if (!robotsByOrigin.has(o)) {
      const r = await get(`${o}/robots.txt`);
      const kind = r && robotsAnswer(r);
      robotsByOrigin.set(
        o,
        kind === "file"
          ? parseRobots(r.body)
          : kind === "none" && r.status < 500
            ? NO_ROBOTS
            : null, // no answer, a wall or a server error: ask nothing of that host
      );
    }
    return robotsByOrigin.get(o);
  };
  /** Fetches one more page of the crawl; false when the crawl must stop (time, or a wall). */
  const fetchPage = async (url) => {
    const r = await robotsFor(url);
    if (!r || !allowed(r, url) || r.delayMs > MAX_CRAWL_DELAY_MS) return true;
    if (!(await wait(r.delayMs))) {
      partial = true; // out of time: report what was read
      return false;
    }
    const p = await get(url, { refusals: true });
    if (p?.refused === "site_refused" && sameSite(p.finalUrl)) {
      partial = walled = true; // another crawl met the wall
      return false;
    }
    if (p?.refused) return true; // as a page of its own that robots.txt closes
    if (p === null || isWall(p)) {
      partial = true;
      if (p) {
        walled = true;
        refusedUrl = p.finalUrl;
      }
      return !walled; // the wall came down mid-crawl: stop asking
    }
    pages.push({ url, final_url: p.finalUrl, status: p.status, body: p.body });
    return true;
  };

  // A frameset or a shell page around an iframe holds the site in its frames: read them too, and
  // look for hubs in them (on the frame's host when the site moved there).
  let nav = { finalUrl: home.finalUrl, links: [] };
  if (scope && home.status === 200) {
    for (const url of framedPages(home.body, home.finalUrl, scope)) {
      if (!(await fetchPage(url))) break;
    }
    const framed = pages.slice(1).filter((p) => p.status === 200);
    const offHost = framed.find(
      (p) => new URL(p.final_url).hostname.replace(/^www\./, "").toLowerCase() !== scope.host,
    );
    if (offHost) nav.finalUrl = offHost.final_url;
    for (const p of [pages[0], ...framed])
      nav.links.push(
        ...extractOutboundLinksWithText(p.body, p.final_url).filter((l) => inScope(scope, l.url)),
      );
  }

  // Hub pages one click down, for a whole site or a site that moved to a framed host (a hosted
  // page's host belongs to someone else).
  if ((scope?.kind === "site" || nav.finalUrl !== home.finalUrl) && home.status === 200) {
    for (const url of hubLinks(nav.finalUrl, nav.links, MAX_CRAWL_PAGES - pages.length)) {
      if (pages.length >= MAX_CRAWL_PAGES) break;
      if (pages.some((p) => p.url === url)) continue;
      if (!(await fetchPage(url))) break;
    }
  }

  let sitemapUrls = null;
  if (scope?.kind === "site" && !walled) {
    const listed = robots.sitemaps
      .map((u) => resolve(u, origin))
      .filter(Boolean)
      .slice(0, 2);
    const fallback = `${origin}/sitemap.xml`;
    const queue = listed.length > 0 ? listed : [fallback];
    const found = new Set();
    for (let n = 0; queue.length > 0 && n < MAX_SITEMAP_FETCHES; n++) {
      const sm = queue.shift();
      if (!allowed(robots, sm)) continue;
      if (!(await wait(robots.delayMs))) break;
      const p = await get(sm, { refusals: true });
      if (p && (isWall(p) || p.refused === "site_refused") && sameSite(p.finalUrl)) {
        partial = walled = true;
        refusedUrl = p.refused ? null : p.finalUrl;
        break;
      }
      const { index, urls } =
        p && p.status === 200 ? sitemapLocs(p.body) : { index: false, urls: [] };
      // An index's children go first, pages before posts: only a few sitemaps are read.
      if (index)
        queue.unshift(...orderSitemaps(urls.map((u) => resolve(u, origin)).filter(Boolean)));
      else urls.forEach((u) => found.add(u));
      // A listed sitemap that is gone or not XML (cityofdrumright.com lists a page): try the usual place.
      if (queue.length === 0 && found.size === 0 && !listed.includes(fallback) && sm !== fallback)
        queue.push(fallback);
    }
    sitemapUrls = found.size > 0 ? [...found] : null;
  }

  // A category no link or sitemap path named: try its usual addresses on the site (PROBE_PATHS,
  // at most MAX_PROBE_PAGES in all; robots.txt and the delay as for any page). The api turns a
  // probe that answers with a real page into a guess for verification to judge.
  if (scope?.kind === "site" && home.status === 200 && !walled) {
    const best = detectCrawl(
      site.url,
      pages.map((p) => ({ url: p.url, finalUrl: p.final_url, status: p.status, body: p.body })),
      sitemapUrls,
    );
    let probed = 0;
    probing: for (const category of Object.keys(PROBE_PATHS)) {
      if (best[category]) continue;
      for (const url of probeUrls(site.url, home.finalUrl, category)) {
        if (probed >= MAX_PROBE_PAGES) break probing;
        if (pages.some((p) => p.url === url)) continue;
        probed++;
        if (!(await fetchPage(url))) break probing;
      }
    }
  }
  return {
    ...base,
    site_access: partial ? "partial" : "ok",
    pages,
    sitemap_urls: sitemapUrls,
    ...(refusedUrl === null ? {} : { refused_url: refusedUrl }),
  };
}

async function sites() {
  if (sitesFile) {
    const listed = readFileSync(sitesFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => l.split("\t"))
      .map(([id, candidate, url]) => ({ id, candidate: Number(candidate), url }));
    return leaveOut(listed);
  }
  const q = new URLSearchParams({ limit: String(limit) });
  if (state) q.set("state", state);
  if (random) q.set("order", "random");
  if (retryPartial) q.set("retry", "partial");
  if (recrawl) q.set("retry", "recrawl");
  const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
  const { items } = await withRetry("queue", () => call("GET", `/admin/essentials/queue?${q}`));
  return leaveOut(
    items.map((g) => ({ id: g.id, candidate: g.website_candidate_id, url: g.website_url })),
  );
}
const leaveOut = (list) => withoutRefusing(args, list, { id: (s) => s.id, urls: (s) => [s.url] });

runState.stage = "queue";
const list = await sites();
runState.stage = "crawling";
let doneSites = 0;
const dry = Boolean(outFile || sitesFile);
const call = dry ? null : adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const reports = []; // a dry run keeps everything for the file
const counts = {};
const totals = {};
const noAnswerSites = []; // fetched and got no answer
let failedBatches = 0;
let buffer = [];
let flushChain = Promise.resolve();

/** Posts a batch after the previous one; a kill loses at most the sites not yet posted. */
function enqueuePost(batch) {
  flushChain = flushChain.then(async () => {
    try {
      const r = await withRetry("crawls", () =>
        call("POST", "/admin/essentials/crawls", { via, reports: batch }),
      );
      for (const [k, v] of Object.entries(r)) totals[k] = (totals[k] ?? 0) + v;
    } catch {
      // Not posted: those sites stay in the queue and the next run crawls them again.
      failedBatches++;
    }
  });
}

/** Sites not asked because their host refused us in this run: they stay queued. */
let leftOut = 0;
let serverRefused = 0;
const hostOf = (site) => (URL.canParse(site.url) ? new URL(site.url).hostname : null);
const queue = await serverQueue(list, hostOf, pace);
await Promise.all(
  Array.from({ length: Math.min(concurrency, list.length) }, async () => {
    for (let turn; (turn = await queue.next()) !== null; turn.done()) {
      const { item: site, host } = turn;
      if (host !== null && (await pace.stopped(host))) {
        serverRefused++;
        continue;
      }
      let r;
      try {
        r = await crawl(site);
        if (host !== null && r?.site_access === "blocked_waf") await pace.refused(host);
      } catch (err) {
        process.stderr.write(`${site.id} ${site.url}: ${String(err)}\n`);
        r = null;
      }
      if (r === undefined) {
        leftOut++;
        continue;
      }
      if (r === null) {
        noAnswerSites.push(site);
        continue;
      }
      counts[r.site_access] = (counts[r.site_access] ?? 0) + 1;
      runState.detail = `${++doneSites}/${list.length} sites`;
      if (dry) {
        reports.push(r);
        continue;
      }
      buffer.push(r);
      if (buffer.length >= MAX_CRAWL_REPORTS) enqueuePost(buffer.splice(0, MAX_CRAWL_REPORTS));
    }
  }),
);
if (leftOut > 0) process.stderr.write(`${leftOut} not asked: their site refused us in this run\n`);
if (serverRefused > 0)
  process.stderr.write(
    `${serverRefused} not asked: two sites on their server refused us in this run\n`,
  );
runState.stage = "posting";
const crawledCount = Object.values(counts).reduce((a, b) => a + b, 0);
// A site that gives no answer is recorded as an `unreachable` crawl (no absences), which leaves
// the first-crawl queue and comes back through --retry-partial, at most 3 tries in all. But most
// of a pass getting no answer is an outage (proxy, network), not dead hosts: report nothing then.
const outage =
  noAnswerSites.length >= OUTAGE_MIN &&
  noAnswerSites.length / (noAnswerSites.length + crawledCount) > OUTAGE_SHARE;
if (outage)
  process.stderr.write(
    `warning: ${noAnswerSites.length} of ${noAnswerSites.length + crawledCount} sites got no answer: treated as an outage, none recorded\n`,
  );
else
  for (const site of noAnswerSites) {
    const r = {
      government_id: site.id,
      website_candidate_id: site.candidate,
      crawled_at: new Date().toISOString(),
      site_access: "unreachable",
      pages: [],
      sitemap_urls: null,
    };
    counts.unreachable = (counts.unreachable ?? 0) + 1;
    if (dry) reports.push(r);
    else {
      buffer.push(r);
      if (buffer.length >= MAX_CRAWL_REPORTS) enqueuePost(buffer.splice(0, MAX_CRAWL_REPORTS));
    }
  }
process.stderr.write(
  `crawled ${Object.values(counts).reduce((a, b) => a + b, 0)} (${JSON.stringify(counts)})${outage ? `, ${noAnswerSites.length} no answer (outage, not recorded)` : ""}\n`,
);

if (dry) {
  writeFileSync(outFile ?? "essentials-crawl.json", JSON.stringify({ via, reports }));
  process.stderr.write(`wrote ${outFile ?? "essentials-crawl.json"} (${await dryRunWrote()})\n`);
} else {
  while (buffer.length > 0) enqueuePost(buffer.splice(0, MAX_CRAWL_REPORTS));
  await flushChain;
  runState.stage = "done";
  process.stdout.write(
    `${JSON.stringify({ ...totals, ...(failedBatches ? { failedBatches } : {}), ...(retryStats.failedAttempts ? { failedAttempts: retryStats.failedAttempts } : {}) })}\n`,
  );
  if (failedBatches > 0) process.exitCode = 1;
}
