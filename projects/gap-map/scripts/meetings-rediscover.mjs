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
//       [--scope stale|no_source] [--queue queue.json] [--days 90] [--offset 0 | --after CURSOR]
//       [--limit 200]
//       [--concurrency 4]
//       (dry run: reads the queue, fetches, writes results; nothing is posted)
//   node projects/gap-map/scripts/meetings-rediscover.mjs --out results.json --post
//       --session <this session's link>
//       (also posts every new link as an essentials research item from source `scan` (no model): a `pending` meetings location
//        with the page that links it as evidence, stored raw like any research file)
//
// --queue reads the targets from a file shaped like the queue route's `items` instead of the api.
// --scope no_source (discovery) reads every government with a found website and no meeting source
// yet instead of the stale ones, most populous first. A long run goes in chunks (background jobs
// stop at 2 h): `--limit M` reads M governments and the summary's `next` says where the next chunk
// starts (`--after <cursor>` for no_source, keyset, so governments leaving the queue mid-run skip
// nothing; `--offset N` for stale and --queue files). `next` null: the queue is read to its end.
//
// After --post, the proposals go the way of every meetings location: verify them
// (essentials-verify.mjs --category meetings), turn confirmed ones into sources
// (POST /admin/meetings/sources/refresh, or meetings-load.mjs --refresh) and load them
// (meetings-load.mjs --sources ids.tsv --since <date>). The script prints those steps.
//
// Etiquette, never relaxed (scripts/lib/polite.mjs): our real User-Agent; robots.txt honoured
// per origin (an unreadable one, a wall or a Crawl-delay over MAX_CRAWL_DELAY_MS refuses it, and a
// redirect to another host is used only if that host's robots.txt allows the page); requests to
// one host (www and apex together) one at a time, at least 2 s apart (more when Crawl-delay asks);
// a wall is recorded as `blocked` and never worked around. Where a page redirects to is asked its
// own robots.txt first (get in scripts/lib/polite.mjs). Each queue page is computed afresh, so a
// government whose status changes during a run can be skipped or read twice.
import { readFileSync, writeFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import { withoutRefusing } from "./lib/refusing-sites.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import {
  allowed,
  get,
  isWall,
  parseRobots,
  robotsAnswer,
  sleep,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
  NO_ROBOTS,
} from "./lib/polite.mjs";
import {
  MAX_ESSENTIALS_RESEARCH,
  MAX_REDISCOVERY_QUEUE,
  MAX_STALE_REDISCOVERY_QUEUE,
  REDISCOVERY_SCOPES,
  isMeetingPlatform,
  newPlatformLinks,
  platformKey,
  platformLinksOn,
  rediscoveryResearchItem,
  researchFiles,
  unreadPlatformsOn,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const outFile = option(args, "out", undefined);
const queueFile = option(args, "queue", undefined);
const days = option(args, "days", undefined);
const scope = option(args, "scope", "stale");
const offset0 = Number(option(args, "offset", "0"));
const after0 = option(args, "after", undefined);
const limit = Number(option(args, "limit", "1000"));
const concurrency = Math.max(1, Number(option(args, "concurrency", "4")));
const post = args.includes("--post");
const session = option(args, "session", undefined);
if (!outFile) {
  process.stderr.write("--out <results.json> is required\n");
  process.exit(2);
}
if (!REDISCOVERY_SCOPES.includes(scope) || (scope === "no_source" && days !== undefined)) {
  process.stderr.write(
    `--scope must be one of ${REDISCOVERY_SCOPES.join(", ")} (--days: stale only)\n`,
  );
  process.exit(2);
}
if (!Number.isInteger(offset0) || offset0 < 0 || !Number.isInteger(limit) || limit < 1) {
  process.stderr.write("--offset must be an integer ≥ 0 and --limit ≥ 1\n");
  process.exit(2);
}
if (after0 !== undefined && (scope !== "no_source" || queueFile)) {
  process.stderr.write("--after (a next cursor) applies to --scope no_source read from the api\n");
  process.exit(2);
}
if (scope === "no_source" && !queueFile && args.includes("--offset")) {
  process.stderr.write("--scope no_source pages by --after <cursor>, not --offset\n");
  process.exit(2);
}
if (post && !session) {
  process.stderr.write("--post needs --session <link to the session running it>\n");
  process.exit(2);
}
const api = queueFile && !post ? null : adminClient(args);

// ── Targets ───────────────────────────────────────────────────────────────────────────────────
/** Where the next chunk starts (`--offset` or `--after`), or null when the queue is read to its end. */
let resumeAt = null;

async function readQueue() {
  if (queueFile) {
    const all = JSON.parse(readFileSync(queueFile, "utf8"));
    const items = all.slice(offset0, offset0 + limit);
    resumeAt = offset0 + items.length < all.length ? { offset: offset0 + items.length } : null;
    return items;
  }
  const items = [];
  // stale pages by offset, no_source by keyset (governments leave it while a run goes on).
  let at = scope === "no_source" ? { after: after0 } : { offset: offset0 };
  // The stale list is recomputed per call, a heavy read: take all of it (or --limit) in one.
  const pageMax = scope === "no_source" ? MAX_REDISCOVERY_QUEUE : MAX_STALE_REDISCOVERY_QUEUE;
  while (at !== null && items.length < limit) {
    const size = Math.min(pageMax, limit - items.length);
    const q = new URLSearchParams({ scope, limit: String(size) });
    if (at.offset !== undefined) q.set("offset", String(at.offset));
    if (at.after) q.set("after", at.after);
    if (days) q.set("days", days);
    // A read: retried on a 5xx or no answer (D1 answered 500 once mid-run, 2026-12-21).
    const path = `/admin/meetings/rediscover-queue?${q}`;
    const page = await withRetry(`GET ${path}`, () => api("GET", path));
    items.push(...page.items);
    // The route's own position, not ours: it may list fewer items than positions it passed.
    at =
      scope === "no_source"
        ? page.next_cursor === null
          ? null
          : { after: page.next_cursor }
        : page.next_offset === null
          ? null
          : { offset: page.next_offset };
  }
  resumeAt = at;
  return items;
}

// ── Polite fetching ───────────────────────────────────────────────────────────────────────────
const robotsByOrigin = new Map();
/** Per host (www and apex are one server): a chain, so its requests run one at a time, spaced. */
const hostChain = new Map();

const hostKey = (origin) => new URL(origin).hostname.toLowerCase().replace(/^www\./, "");

function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    robotsByOrigin.set(
      origin,
      onHost(origin, MIN_DELAY_MS, async () => {
        const page = await get(`${origin}/robots.txt`);
        if (page === null) return { unreachable: true };
        const kind = robotsAnswer(page);
        if (kind === "wall") return { wall: true };
        if (kind !== "file") return NO_ROBOTS;
        const robots = parseRobots(page.body);
        // The host's first page waits the Crawl-delay too (onHost waits MIN_DELAY_MS after this).
        const extra = Math.min(robots.delayMs, MAX_CRAWL_DELAY_MS) - MIN_DELAY_MS;
        if (extra > 0) await sleep(extra);
        return robots;
      }),
    );
  }
  return robotsByOrigin.get(origin);
}

/** Runs `fn` on `origin`'s host after the host's previous request and its delay. */
function onHost(origin, delayMs, fn) {
  const key = hostKey(origin);
  const prev = hostChain.get(key) ?? Promise.resolve();
  const next = prev.then(async () => {
    try {
      return await fn();
    } finally {
      await sleep(Math.max(delayMs, MIN_DELAY_MS));
    }
  });
  hostChain.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

/** What robots.txt says about `url`: null when it may be read, else why not. */
async function robotsRefusal(url) {
  const origin = new URL(url).origin;
  const robots = await robotsFor(origin);
  if (robots.wall) return { blocked: "robots_wall" };
  if (robots.unreachable) return { unreachable: "robots_no_answer" };
  // A Crawl-delay longer than we wait is a refusal, as in the crawl and the verifier.
  if (robots.delayMs > MAX_CRAWL_DELAY_MS) return { blocked: "robots_delay" };
  if (!allowed(robots, url)) return { blocked: "robots" };
  return null;
}

/** One page → {html, finalUrl} | {blocked} | {unreachable}. */
async function readPage(url) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return { unreachable: "bad_url" };
  }
  const refusal = await robotsRefusal(url);
  if (refusal) return refusal;
  const robots = await robotsFor(origin);
  const page = await onHost(origin, robots.delayMs, () => get(url, { refusals: true }));
  if (page === null) return { unreachable: "no_answer" };
  if (page.refused === "site_refused") return { blocked: "wall_403" };
  if (page.refused) return { blocked: page.refused === "crawl_delay" ? "robots_delay" : "robots" };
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
      proposed_platforms: fresh.map((l) => l.platform),
    };
  }
  if (unread.size > 0) return { ...base, outcome: "other_platform", proposals: [] };
  // Links into its own sources only (a county's off-host AgendaCenter is neither).
  const own = new Set(
    t.sources
      .filter((x) => isMeetingPlatform(x.platform))
      .map((x) => platformKey(x.platform, x.tenant)),
  );
  return links.some((l) => own.has(platformKey(l.platform, l.tenant)))
    ? { ...base, outcome: "known_platforms_only", proposals: [] }
    : { ...base, outcome: "no_platform_link", proposals: [] };
}

// ── Run ───────────────────────────────────────────────────────────────────────────────────────
const targets = await withoutRefusing(args, await readQueue(), {
  id: (t) => t.government_id,
  urls: (t) => [t.website_url, ...(t.pages ?? [])],
});
process.stderr.write(
  `scope ${scope}, from ${after0 ?? offset0}: governments ${targets.length}, ` +
    `${concurrency} at a time\n`,
);
const results = new Array(targets.length);
let next = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
    while (next < targets.length) {
      const i = next++;
      try {
        results[i] = await rediscover(targets[i]);
      } catch (err) {
        // One government's surprise never loses the run's other results.
        results[i] = {
          government_id: targets[i].government_id,
          name: targets[i].name,
          state: targets[i].state,
          outcome: "unreachable",
          error: String(err),
          proposals: [],
        };
      }
      process.stderr.write(
        `${i + 1}/${targets.length} ${targets[i].government_id} ${results[i].outcome}\n`,
      );
    }
  }),
);

const counts = {};
for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
const proposals = results.flatMap((r) => r.proposals);
// Counts only, for the report: new links per platform we read, governments per platform we don't.
const byPlatform = {};
for (const r of results) {
  for (const p of r.proposed_platforms ?? []) byPlatform[p] = (byPlatform[p] ?? 0) + 1;
}
const unreadPlatforms = {};
for (const r of results) {
  for (const u of r.unread_platforms ?? []) unreadPlatforms[u] = (unreadPlatforms[u] ?? 0) + 1;
}
const report = {
  ran_at: new Date().toISOString(),
  scope,
  from: after0 ?? offset0,
  // Pass as --after (no_source) or --offset to read the next chunk; null: the queue is done.
  next: resumeAt,
  counts,
  proposals: proposals.length,
  proposals_by_platform: byPlatform,
  unread_platforms: unreadPlatforms,
  results,
};
// Written before anything is posted, so a refused post loses no fetch.
writeFileSync(outFile, JSON.stringify({ ...report, posted: null }, null, 2));
let posted = null;
if (post && proposals.length > 0) {
  posted = [];
  // The route takes one item per government and category a file: a second link goes in the next.
  for (const items of researchFiles(proposals, MAX_ESSENTIALS_RESEARCH)) {
    posted.push(
      await api("POST", "/admin/essentials/research", { session, source: "scan", items, none: [] }),
    );
    writeFileSync(outFile, JSON.stringify({ ...report, posted }, null, 2));
  }
}
process.stdout.write(
  `${JSON.stringify({ governments: results.length, next: resumeAt, counts, proposals: proposals.length, proposals_by_platform: byPlatform, unread_platforms: unreadPlatforms, posted: posted?.map((p) => p.counts) ?? null })}\n`,
);
if (posted) {
  process.stdout.write(
    "next: essentials-verify.mjs --category meetings; POST /admin/meetings/sources/refresh; " +
      "meetings-load.mjs --sources <new source ids> --since <date>\n",
  );
}
