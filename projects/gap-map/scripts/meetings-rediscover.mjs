#!/usr/bin/env node
// Meeting platform re-discovery (.claude/skills/civic-essentials/SKILL.md, "Meetings index",
// "Platform moves"): for each government whose governing body went quiet in the sources we read
// (GET /admin/meetings/rediscover-queue; core meetings-stale.ts), read its homepage and up to
// MAX_REDISCOVERY_MEETING_PAGES of its own-site meetings pages for links into a platform the
// loader reads (Legistar, CivicClerk, eScribe, AgendaCenter on its own host) that is not yet one
// of its sources (core platformLinksOn, newPlatformLinks). Each new one is proposed at the
// platform's front page for the tenant (core platformPortalUrl). A link into a meetings platform
// we do not read (Granicus, BoardDocs, PrimeGov ...: core UNREAD_MEETING_PLATFORMS) is reported
// as `other_platform`: why the government stays stale.
//
//   node projects/gap-map/scripts/meetings-rediscover.mjs --out results.json
//       [--queue queue.json] [--days 90] [--limit 200] [--concurrency 4]
//       (dry run: reads the queue, fetches, writes results; nothing is posted)
//   node projects/gap-map/scripts/meetings-rediscover.mjs --out results.json --post
//       --session <this session's link>
//       (also posts every new link as an essentials research item: a `pending` meetings location
//        with the page that links it as evidence, stored raw like any research file)
//
// --queue reads the targets from a file shaped like the queue route's `items` instead of the api.
//
// After --post, the proposals go the way of every meetings location: verify them
// (essentials-verify.mjs --category meetings), turn confirmed ones into sources
// (POST /admin/meetings/sources/refresh, or meetings-load.mjs --refresh) and load them
// (meetings-load.mjs --sources ids.tsv --since <date>). The script prints those steps.
//
// Etiquette, never relaxed (scripts/lib/polite.mjs): our real User-Agent; robots.txt honoured
// per host (an unreadable one or a wall refuses the host); at least 2 s between requests to one
// host (more when Crawl-delay asks); a wall is recorded as `blocked` and never worked around.
import { readFileSync, writeFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught } from "./lib/retry.mjs";
import {
  allowed,
  get,
  isWall,
  parseRobots,
  robotsAnswer,
  sleep,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
} from "./lib/polite.mjs";
import {
  MAX_ESSENTIALS_RESEARCH,
  MAX_REDISCOVERY_QUEUE,
  newPlatformLinks,
  platformLinksOn,
  rediscoveryResearchItem,
  unreadPlatformsOn,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const outFile = option(args, "out", undefined);
const queueFile = option(args, "queue", undefined);
const days = option(args, "days", undefined);
const limit = Number(option(args, "limit", "1000"));
const concurrency = Math.max(1, Number(option(args, "concurrency", "4")));
const post = args.includes("--post");
const session = option(args, "session", undefined);
if (!outFile) {
  process.stderr.write("--out <results.json> is required\n");
  process.exit(2);
}
if (post && !session) {
  process.stderr.write("--post needs --session <link to the session running it>\n");
  process.exit(2);
}
const api = queueFile && !post ? null : adminClient(args);

// ── Targets ───────────────────────────────────────────────────────────────────────────────────
async function readQueue() {
  if (queueFile) return JSON.parse(readFileSync(queueFile, "utf8")).slice(0, limit);
  const items = [];
  let offset = 0;
  while (offset !== null && items.length < limit) {
    const q = new URLSearchParams({ limit: String(MAX_REDISCOVERY_QUEUE), offset: String(offset) });
    if (days) q.set("days", days);
    const page = await api("GET", `/admin/meetings/rediscover-queue?${q}`);
    items.push(...page.items);
    offset = page.next_offset;
  }
  return items.slice(0, limit);
}

// ── Polite fetching ───────────────────────────────────────────────────────────────────────────
const robotsByOrigin = new Map();
/** Per origin: the time its next request may start, and a chain so requests run one at a time. */
const hostChain = new Map();

function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    robotsByOrigin.set(
      origin,
      (async () => {
        const page = await get(`${origin}/robots.txt`);
        if (page === null) return { unreachable: true };
        const kind = robotsAnswer(page);
        if (kind === "wall") return { wall: true };
        return kind === "file"
          ? parseRobots(page.body)
          : { rules: [], delayMs: MIN_DELAY_MS, sitemaps: [] };
      })(),
    );
  }
  return robotsByOrigin.get(origin);
}

/** Runs `fn` for `origin` after the host's previous request and its delay. */
function onHost(origin, delayMs, fn) {
  const prev = hostChain.get(origin) ?? Promise.resolve();
  const next = prev.then(async () => {
    const out = await fn();
    await sleep(Math.min(Math.max(delayMs, MIN_DELAY_MS), MAX_CRAWL_DELAY_MS));
    return out;
  });
  hostChain.set(
    origin,
    next.catch(() => undefined),
  );
  return next;
}

/** One page → {html, finalUrl} | {blocked} | {unreachable}. */
async function readPage(url) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return { unreachable: "bad_url" };
  }
  // robots.txt is fetched in the host's queue too, so it counts as one of its requests.
  const robots = await onHost(origin, MIN_DELAY_MS, () => robotsFor(origin));
  if (robots.wall) return { blocked: "robots_wall" };
  if (robots.unreachable) return { unreachable: "robots_no_answer" };
  if (!allowed(robots, url)) return { blocked: "robots" };
  const page = await onHost(origin, robots.delayMs, () => get(url));
  if (page === null) return { unreachable: "no_answer" };
  if (isWall(page)) return { blocked: `wall_${page.status}` };
  if (page.status >= 400) return { unreachable: `http_${page.status}` };
  return { html: page.body, finalUrl: page.finalUrl };
}

// ── One government ────────────────────────────────────────────────────────────────────────────
async function rediscover(t) {
  const pages = [t.website_url, ...t.pages];
  const read = [];
  const refused = [];
  const links = [];
  const unread = new Set();
  for (const url of pages) {
    const r = await readPage(url);
    if (r.html === undefined) {
      refused.push({ url, ...r });
      continue;
    }
    read.push(url);
    links.push(...platformLinksOn(r.html, r.finalUrl));
    for (const v of unreadPlatformsOn(r.html, r.finalUrl)) unread.add(v);
  }
  const fresh = newPlatformLinks(links, t.sources, t.website_url);
  const base = {
    government_id: t.government_id,
    name: t.name,
    state: t.state,
    population: t.population,
    governing_latest: t.governing_latest,
    other_latest: t.other_latest,
    reason: t.reason,
    sources: t.sources,
    read,
    refused,
    links: links.map((l) => ({
      platform: l.platform,
      tenant: l.tenant,
      url: l.url,
      on: l.foundOn,
    })),
    unread_platforms: [...unread].sort(),
  };
  if (read.length === 0) {
    const outcome = refused.every((r) => r.blocked) ? "blocked" : "unreachable";
    return outcome === "blocked"
      ? { ...base, outcome: "blocked", proposals: [] }
      : { ...base, outcome: "unreachable", proposals: [] };
  }
  if (fresh.length > 0) {
    return {
      ...base,
      outcome: "new_platform",
      proposals: fresh.map((l) => rediscoveryResearchItem(t, l)),
    };
  }
  if (unread.size > 0) return { ...base, outcome: "other_platform", proposals: [] };
  return links.length > 0
    ? { ...base, outcome: "known_platforms_only", proposals: [] }
    : { ...base, outcome: "no_platform_link", proposals: [] };
}

// ── Run ───────────────────────────────────────────────────────────────────────────────────────
const targets = await readQueue();
process.stderr.write(`governments ${targets.length}, ${concurrency} at a time\n`);
const results = new Array(targets.length);
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (next < targets.length) {
      const i = next++;
      results[i] = await rediscover(targets[i]);
      process.stderr.write(
        `${i + 1}/${targets.length} ${targets[i].government_id} ${results[i].outcome}\n`,
      );
    }
  }),
);

const counts = {};
for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
const proposals = results.flatMap((r) => r.proposals);
let posted = null;
if (post && proposals.length > 0) {
  posted = [];
  for (let i = 0; i < proposals.length; i += MAX_ESSENTIALS_RESEARCH) {
    const body = {
      session,
      source: "ai",
      items: proposals.slice(i, i + MAX_ESSENTIALS_RESEARCH),
      none: [],
    };
    posted.push(await api("POST", "/admin/essentials/research", body));
  }
}
writeFileSync(
  outFile,
  JSON.stringify(
    { ran_at: new Date().toISOString(), counts, proposals: proposals.length, posted, results },
    null,
    2,
  ),
);
process.stdout.write(
  `${JSON.stringify({ governments: results.length, counts, proposals: proposals.length, posted: posted?.map((p) => p.counts) ?? null })}\n`,
);
if (posted) {
  process.stdout.write(
    "next: essentials-verify.mjs --category meetings; POST /admin/meetings/sources/refresh; " +
      "meetings-load.mjs --sources <new source ids> --since <date>\n",
  );
}
