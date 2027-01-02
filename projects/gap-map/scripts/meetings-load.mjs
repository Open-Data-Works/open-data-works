#!/usr/bin/env node
// Meetings index loader (.claude/skills/civic-essentials/SKILL.md, "Meetings index"): for each
// meeting source (a government's Legistar client, CivicClerk tenant or AgendaCenter site), fetch
// its listing politely from this container and post every raw response to the api, which stores it
// in R2 + source_snapshots and shapes it into `meetings` rows. Runs here, not in a Worker: CivicClerk
// refuses Cloudflare Worker IPs.
//
//   node projects/gap-map/scripts/meetings-load.mjs [--refresh] [--platform legistar] [--state CO]
//       [--limit 50] [--since YYYY-MM-DD] [--hosts 1] [--api URL] [--secret-file PATH]
//       (--limit may exceed one sources page: pages are read with offset until it is met)
//   node projects/gap-map/scripts/meetings-load.mjs --sources sources.tsv [--out DIR] [--since ...]
//       (exactly the sources listed, all of them unless --limit is given: tab-separated id,
//        platform, tenant and, if known, the government's id per line, e.g. to re-load
//        the few a fix touched. With --out it is a dry run, no admin key: raw responses and a
//        summary.json of parsed counts are written to DIR, nothing is posted)
//
// --hosts N reads up to N hosts side by side (default 1: one source at a time). Only AgendaCenter
// sites are read side by side, one queue per site; every Legistar, CivicClerk and eScribe source
// stays in one queue per platform, as each is one vendor's service (core meetingLoadQueue). Each queue's sources run one after another (core runHostQueues, largest queue first), so
// a host never gets two requests from us at once and its robots rules and Crawl-delay hold as
// before; a server with many sites gets one request every 2 seconds for all of them
// (lib/agendacenter-pace.mjs). Each response is still posted to the api on its own, one page per request.
//
// --refresh first turns new meetings locations (layer 2) into sources. --since defaults to 12
// months ago (Legistar, CivicClerk and eScribe; AgendaCenter's page shows each board's latest year).
//
// Withdrawn meetings (migration 0021): after a source's listing is read in full — every page
// loaded, nothing truncated, no failure — the loader posts /admin/meetings/complete, and meetings
// in the window the load no longer listed are marked withdrawn (core recordMeetingListingComplete;
// Legistar, CivicClerk and eScribe only). --no-sweep skips that step. Each source with something to
// mark, or held by the 25% rule, gets a `sweep` line.
//   --sweep-dry-run FILE   load as usual, but mark nothing: the lines say what a sweep would mark,
//                          and every sweep is saved to FILE. With --due an existing FILE is kept
//                          and its sources are skipped, so the same command resumes
//   --apply-sweeps FILE    post the sweeps saved there, and nothing else: no listing is read. One
//                          whose source was asked again since is not applied. With --max-minutes
//                          the same command resumes: what is settled is noted in FILE.done (a
//                          source held after its lookup stopped too), and not posted again
//
// Takes the run marker (lib/run-marker.mjs): exit 3 when another long run has it.
//
// A held CivicClerk or Legistar source is settled by asking for each held meeting at its own address, at the
// same pace, LOOKUP_CONTROLS listed ones among them: those that answer 404 are marked. A wall, a
// robots rule, an error, a listed one that does not open, or more than MAX_LOOKUPS of them: held.
// Out of time: nothing is posted, so the source stays due (or in FILE).
//
// --due reads what the daily reload lists today (GET /admin/meetings/due): each source from its own
// day, the one not read whole for longest first. scripts/meetings-reload.mjs runs it.
//   --max-minutes N        start no new source after N minutes; the rest stays due
//   --progress-minutes N   a line on how far it is, this often (default 3)
//
// A platform that refuses us (core platform-refusal.ts: REFUSALS_TO_STOP clients in a row, 401, 403,
// 429 or a challenge page) is asked no more in
// this run, whatever the mode. That is recorded once, for the platform. A source's own refusal is
// recorded only once the platform has answered another after it; else it stays due, untouched. A
// source that never let us in, or whose last answer was a failure, counts less toward the stop.
// Municode Meetings and iQM2 are asked no more after its first refusal: a wall, or a robots.txt that keeps us
// out, is walled, or no longer states a Crawl-delay (core strictRobotsFailure).
//
// An AgendaCenter is on the town's own site. One whose site refused another of our readers
// (core site-refusals.ts) is not asked, in any mode: it keeps its meetings, nothing is recorded, and
// it stays due. The vendors' platforms go by the rule above alone.
//
// Etiquette, never relaxed: our real User-Agent; robots.txt honoured per host (our group, else
// `*`; Crawl-delay, at least 2 s between requests to one host); a wall (401/403/429 or a challenge
// page) is recorded as a fetch failure and never worked around; at most MAX_PAGES pages a source.
// An AgendaCenter or iQM2 site whose https gives no answer is read once over http (plainHttpUrl);
// TLS checks are never relaxed, and no cookie or credential is ever sent.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { adminClient, hasAdmin, option } from "./lib/admin.mjs";
import { logUncaught, withDeadline, withRetry } from "./lib/retry.mjs";
import { endRefusals, refusalOf, robotsRefusal, startRefusals } from "./lib/platform-refusal.mjs";
import { holdRunMarker, holdRunMarkerIfKeyed } from "./lib/run-marker.mjs";
import { agendaCenterPace } from "./lib/agendacenter-pace.mjs";
import { shareServers } from "./lib/shared-servers.mjs";
import { askRobots, followRedirects, redirectOf, siteOf } from "./lib/redirects.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import {
  allowed,
  isWall,
  keeperRefused,
  parseRobots,
  sleep,
  MIN_DELAY_MS,
  USER_AGENT,
} from "./lib/polite.mjs";
import {
  maxPlatformDelayMs,
  vendorPace,
  platformDelayMs,
  REFUSALS_TO_STOP,
  REFUSALS_TO_STOP_KNOWN,
  REFUSALS_TO_STOP_NEW,
  isOtherHostsCertificate,
  plainHttpUrl,
  reloadOrder,
  meetingFetchRequest,
  meetingSweepBody,
  hostQueues,
  runHostQueues,
  MAX_LISTING_PAGES,
  MAX_MEETING_RESPONSE_BYTES,
  MAX_MEETING_SOURCES_PAGE,
  MEETING_DATE_FLAGS,
  checkMeetingDates,
  isMeetingPlatform,
  parseSourcesTsv,
  WITHDRAWAL_MAX_SHARE,
  MAX_LOOKUP_CHARS,
  RELOAD_MAX_MINUTES,
  lookupControls,
  lookupProblem,
  meetingLookupUrl,
  meetingListingFormat,
  meetingListingUrl,
  meetingLoadQueue,
  nextListingUrl,
  parseMeetingListing,
  urlMatchesTenant,
} from "../core/dist/index.js";

const TIMEOUT_MS = 30_000;
/** The egress proxy's own error (not the site's): no answer, never posted as the site's failure. */
const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;

logUncaught();
const args = process.argv.slice(2);
const sourcesFile = option(args, "sources", undefined);
const outDir = option(args, "out", undefined);
const platform = option(args, "platform", undefined);
const state = option(args, "state", undefined)?.toUpperCase();
/** GET /admin/meetings/sources page size (core MAX_MEETING_SOURCES_PAGE). */
const SOURCES_PAGE = MAX_MEETING_SOURCES_PAGE;
const limitArg = option(args, "limit", undefined);
const limit = Number(limitArg ?? "50");
const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
const defaultSince = option(args, "since", yearAgo);
const sweep = !args.includes("--no-sweep");
const sweepsFile = option(args, "sweep-dry-run", undefined);
const applyFile = option(args, "apply-sweeps", undefined);
const due = args.includes("--due");
const maxMinutes = Number(option(args, "max-minutes", "0"));
const progressMinutes = Number(option(args, "progress-minutes", "3"));
const startedAt = Date.now();
if (!Number.isFinite(maxMinutes) || maxMinutes < 0) {
  process.stderr.write("--max-minutes must be a number ≥ 0\n");
  process.exit(2);
}
if (!(progressMinutes > 0 && progressMinutes <= 1440)) {
  process.stderr.write("--progress-minutes must be above 0 and at most 1440\n");
  process.exit(2);
}
const notWithDue = ["sources", "since", "state", "limit", "refresh", "no-sweep", "apply-sweeps"];
const clash = notWithDue.find((o) => args.includes(`--${o}`));
if (due && clash) {
  // The list and each source's first day come from the api; a load that is not swept stays due.
  process.stderr.write(`--due goes without --${clash}\n`);
  process.exit(2);
}
const hostSlots = Number(option(args, "hosts", "1"));
if (!Number.isInteger(hostSlots) || hostSlots < 1 || hostSlots > 32) {
  process.stderr.write("--hosts must be an integer from 1 to 32\n");
  process.exit(2);
}
if (platform !== undefined && !isMeetingPlatform(platform)) {
  process.stderr.write(`unknown --platform ${platform}\n`);
  process.exit(2);
}
if (!Number.isInteger(limit) || limit < 1) {
  process.stderr.write("--limit must be a positive integer\n");
  process.exit(2);
}
if (state !== undefined && !/^[A-Z]{2}$/.test(state)) {
  process.stderr.write("--state must be a two-letter USPS code\n");
  process.exit(2);
}
if (!/^\d{4}-\d{2}-\d{2}$/.test(defaultSince)) {
  process.stderr.write("--since must be YYYY-MM-DD\n");
  process.exit(2);
}
const dryRun = outDir !== undefined;
if (dryRun && sourcesFile === undefined) {
  process.stderr.write("--out (dry run) needs --sources FILE\n");
  process.exit(2);
}
for (const [flag, file] of [
  ["--sweep-dry-run", sweepsFile],
  ["--apply-sweeps", applyFile],
])
  if (args.includes(flag) && (file === undefined || file.startsWith("--"))) {
    // Without it the run would be an ordinary one, and mark.
    process.stderr.write(`${flag} needs a FILE\n`);
    process.exit(2);
  }
if (sweepsFile !== undefined && (dryRun || !sweep || applyFile !== undefined)) {
  process.stderr.write("--sweep-dry-run goes without --out, --no-sweep and --apply-sweeps\n");
  process.exit(2);
}
const admin = dryRun ? null : adminClient(args);
const api = (method, path, body) => withRetry(`${method} ${path}`, () => admin(method, path, body));
await (dryRun ? holdRunMarkerIfKeyed(args) : holdRunMarker(args));

// ── Polite fetching ────────────────────────────────────────────────────────────────────────

const robotsByHost = new Map();
/** What one pace is kept for: a site (http, https and www. alike), or all of a vendor's (core vendorPace). */
const paceKey = (url) => vendorPace(url)?.key ?? siteOf(url);
/** By paceKey. */
const lastHitByHost = new Map();
/** The longest delay a site's robots.txt asked for: kept before its other robots.txt files too. */
const delayBySite = new Map();
/** Many AgendaCenter sites, and a vendor's cities, share a server. */
const pace = agendaCenterPace({
  minDelayMs: MIN_DELAY_MS,
  share: await shareServers(args),
});
/**
 * Waits until `delayMs` after the site's last request, and MIN_DELAY_MS after its server's; books the
 * time first, so none share it.
 */
async function turn(url, delayMs = MIN_DELAY_MS) {
  const site = paceKey(url);
  const now = Date.now();
  const at = Math.max(
    now,
    (lastHitByHost.get(site) ?? 0) +
      Math.max(delayMs, delayBySite.get(site) ?? 0, vendorPace(url)?.delayMs ?? 0),
  );
  lastHitByHost.set(site, at);
  if (at > now) await sleep(at - now);
  await pace.turn(new URL(url).hostname);
}

/** Origins that showed another host's certificate. */
const otherHosts = new Set();

/**
 * Raw response (up to MAX_MEETING_RESPONSE_BYTES), or null when there was no answer at all. A GET,
 * or the POST a platform's listing needs (core meetingFetchRequest: eScribe's calendar).
 */
async function fetchRaw(url, accept, post) {
  try {
    return await withDeadline(
      (async () => {
        const headers = { "User-Agent": USER_AGENT, Accept: accept };
        if (post) headers["Content-Type"] = post.contentType;
        const res = await fetch(url, {
          method: post ? "POST" : "GET",
          body: post ? post.body : undefined,
          redirect: "manual",
          headers,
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
  } catch (err) {
    if (isOtherHostsCertificate(err)) otherHosts.add(new URL(url).origin);
    return null;
  }
}

/**
 * The host's robots rules; null when robots.txt gave no answer (try again later), or
 * {unreachable} on a 5xx (RFC 9309: an unreachable robots.txt disallows everything). A 404 means
 * no robots.txt: nothing disallowed, the 2 s floor still applies. A 401, 403, 429 or a wall in its
 * place is a refusal ({failure, robotsRefused}, lib/platform-refusal.mjs): nothing else is asked there.
 */
let siteRefuses = () => false; // AgendaCenter only (withoutRefusingSites)
async function robotsFor(origin, platform) {
  if (robotsByHost.get(origin)?.until < Date.now()) robotsByHost.delete(origin);
  if (!robotsByHost.has(origin)) {
    // After a refused robots.txt it is asked for again: no sooner than any other request.
    const r = await askRobots(
      origin,
      (at) => fetchRaw(at, "text/plain,*/*;q=0.5"),
      turn,
      platform === "agendacenter" ? siteRefuses : undefined,
    );
    if (!r) return null; // not cached: the next source on this host asks again
    if (r.leftAlone) return r;
    lastHitByHost.set(paceKey(origin), Date.now());
    // The vendor that keeps this town's file refused us, not the town.
    if (platform === "agendacenter" && keeperRefused(origin, r.at, r)) return { leftAlone: r.at };
    const refused = robotsRefusal(platform, r, origin);
    if (refused) return refused;
    if (r.status >= 500) {
      // Held for 5 minutes, then asked again: one 503 must not fail every source on a shared
      // host (all Legistar clients are on webapi.legistar.com) for the whole run.
      robotsByHost.set(origin, { unreachable: true, until: Date.now() + 300_000 });
    } else {
      const text = r.status === 200 && !/<html/i.test(r.body.slice(0, 500)) ? r.body : "";
      const robots = parseRobots(text);
      const delayMs = platformDelayMs(platform, robots.delayMs);
      robotsByHost.set(origin, { ...robots, delayMs });
      if (delayMs <= maxPlatformDelayMs(platform))
        delayBySite.set(paceKey(origin), Math.max(delayMs, delayBySite.get(paceKey(origin)) ?? 0));
    }
  }
  return robotsByHost.get(origin);
}

/**
 * {page}, whatever its status, or {failure: reason}. Waits out the host's delay first. robots.txt
 * rules the fetched URL, and every address it redirects to that `stays` accepts; any other is not
 * asked for ({failure: offSite}).
 */
async function politeAsk(url, accept, platform, { stays, offSite }) {
  const ask = async (req) => {
    const origin = new URL(req.url).origin;
    const robots = await robotsFor(origin, platform);
    if (!robots) return { failure: "no_answer" };
    if (robots.robotsRefused || robots.leftAlone) return robots;
    if (robots.unreachable) return { failure: "robots_unreachable" };
    if (robots.delayMs > maxPlatformDelayMs(platform)) return { failure: "robots_crawl_delay" };
    if (!allowed(robots, req.url)) return { failure: "robots" };
    await turn(req.url, robots.delayMs);
    const page = await fetchRaw(req.url, accept, req.method === "POST" ? req : undefined);
    lastHitByHost.set(paceKey(origin), Date.now());
    if (!page) return { failure: "no_answer" };
    if (page.redirect) return { page };
    if (isWall(page)) return { failure: `wall_${page.status}` };
    if (page.body.length > MAX_MEETING_RESPONSE_BYTES) return { failure: "too_large" };
    return { page };
  };
  return followRedirects(meetingFetchRequest(platform, url), ask, { stays, offSite });
}

/** politeAsk, for a page that has to be there. */
async function politeGet(url, accept, { platform, tenant }) {
  // A redirect off the tenant (a site moved its AgendaCenter elsewhere) is not this source's data.
  const offSite = "redirected_off_tenant";
  const onTenant = (at) => urlMatchesTenant(platform, tenant, at);
  const r = await politeAsk(url, accept, platform, { stays: onTenant, offSite });
  if (r.page && r.page.status !== 200) return { failure: `http_${r.page.status}` };
  return r.page && !onTenant(r.page.finalUrl) ? { failure: offSite } : r;
}

// ── One source ─────────────────────────────────────────────────────────────────────────────

const totals = {
  sources: 0,
  responses: 0,
  failures: 0,
  noAnswer: 0,
  httpFallbacks: 0,
  truncated: 0,
  inserted: 0,
  updated: 0,
  meetings: 0,
  // Load-time date check (core checkMeetingDate): corrected from the title, or flagged.
  dateFlags: Object.fromEntries(MEETING_DATE_FLAGS.map((f) => [f, 0])),
  // Listed entries left out as vendor placeholders (core isPlaceholderMeeting).
  placeholders: 0,
  documents: 0,
  // Complete loads swept for withdrawn meetings, and the meetings they marked.
  swept: 0,
  withdrawn: 0,
  suspicious: 0,
  // --sweep-dry-run: the meetings the sweeps would mark.
  wouldWithdraw: 0,
  // Held meetings asked for one by one: marked, still open, past ones left alone.
  lookedUp: 0,
  gone: 0,
  open: 0,
  kept: 0,
  // Sources read whole: every page loaded.
  complete: 0,
  // AgendaCenter sources not asked: their site refused another of our readers.
  closedSites: 0,
  // AgendaCenter sites that moved: meetings that may now show twice (core meetingsAfterMove).
  maybeTwice: [],
  errors: 0,
};
const addDateFlags = (counts) => {
  for (const f of MEETING_DATE_FLAGS) totals.dateFlags[f] += counts?.[f] ?? 0;
};
const summary = [];

async function deliver(source, url, result) {
  if (dryRun) {
    const base = `${source.id}-${summary.filter((s) => s.id === source.id).length}`;
    if (result.page) {
      const ext = meetingListingFormat(source.platform);
      writeFileSync(join(outDir, `${base}.${ext}`), result.page.body);
      let parsed;
      try {
        parsed = parseMeetingListing(source.platform, source.tenant, result.page.body);
      } catch (err) {
        summary.push({ id: source.id, url, outcome: "parse_failed", error: String(err.message) });
        return { nextUrl: null };
      }
      // The same check the api applies when it stores them.
      const dates = checkMeetingDates(parsed.meetings, new Date());
      addDateFlags(dates.counts);
      totals.placeholders += dates.placeholders;
      const withAgenda = dates.meetings.filter((m) => m.agendaUrl).length;
      const withMinutes = dates.meetings.filter((m) => m.minutesUrl).length;
      summary.push({
        id: source.id,
        url,
        outcome: "loaded",
        meetings: dates.meetings.length,
        skipped: parsed.skipped,
        withAgenda,
        withMinutes,
        documents: dates.meetings.reduce((n, m) => n + m.documents.length, 0),
        ...(dates.examples.length > 0 ? { dateFlagged: dates.examples } : {}),
        ...(dates.placeholders > 0 ? { placeholders: dates.placeholderExamples } : {}),
        sample: dates.meetings.slice(0, 2),
      });
      totals.meetings += dates.meetings.length;
      return { nextUrl: parsed.nextUrl };
    }
    summary.push({ id: source.id, url, outcome: "fetch_failed", reason: result.failure });
    return { nextUrl: null };
  }
  if (result.page) {
    const out = await api("POST", "/admin/meetings/responses", {
      meeting_source_id: source.id,
      url,
      content_type: result.page.contentType,
      body: result.page.body,
    });
    totals.inserted += out.inserted ?? 0;
    totals.updated += out.updated ?? 0;
    addDateFlags(out.dateFlags);
    totals.placeholders += out.placeholders ?? 0;
    totals.documents += out.documents ?? 0;
    totals.maybeTwice.push(...(out.maybeTwice ?? []));
    return {
      nextUrl: out.nextUrl ?? null,
      loaded: out.outcome === "loaded",
      page: {
        outcome: out.outcome,
        loadedAt: out.loadedAt,
        snapshotId: out.snapshotId ?? null,
        nextRefused: out.nextRefused === true,
        listedIds: out.listedIds,
      },
    };
  }
  // No answer at all (timeout, proxy down) says nothing about the site: not posted, retried next run.
  if (result.failure === "no_answer") return { nextUrl: null };
  await api("POST", "/admin/meetings/responses", {
    meeting_source_id: source.id,
    url,
    failure: result.failure,
  });
  return { nextUrl: null };
}

const refusals = await startRefusals(args);
const outOfTime = () => maxMinutes > 0 && Date.now() - startedAt >= maxMinutes * 60_000;
const left = [];

async function loadSource(source) {
  if (
    outOfTime() ||
    refusals.stopped(source.platform) ||
    refusals.refused(source.platform, source.tenant)
  ) {
    left.push(source);
    return;
  }
  totals.sources++;
  const since = source.since ?? defaultSince;
  const accept =
    meetingListingFormat(source.platform) === "html"
      ? "text/html,*/*;q=0.8"
      : "application/json,*/*;q=0.5";
  const maxPages = MAX_LISTING_PAGES[source.platform];
  const firstUrl = meetingListingUrl(source.platform, source.tenant, since);
  let url = firstUrl;
  // Every page the api took (core meetingSweepBody decides whether the load was whole).
  const pages = [];
  for (let page = 0; url; page++) {
    if (page >= maxPages) {
      // More pages than a run reads: report it, never pass it off as the whole listing.
      totals.truncated++;
      process.stderr.write(`source ${source.id}: stopped after ${maxPages} pages\n`);
      return;
    }
    let result = await politeGet(url, accept, source);
    // An AgendaCenter or iQM2 site whose https gave no answer at all (broken handshake, expired
    // cert) is read over plain http, once, and stored under that URL (core plainHttpUrl).
    const httpUrl = result.robotsRefused
      ? null
      : plainHttpUrl(source.platform, url, result.failure, otherHosts.has(new URL(url).origin));
    if (httpUrl) {
      totals.httpFallbacks++;
      url = httpUrl;
      result = await politeGet(url, accept, source);
    }
    if (result.leftAlone) {
      // Its robots.txt is on a site we may not ask: as withoutRefusingSites.
      totals.sources--;
      totals.closedSites++;
      return;
    }
    // A source that failed last time too is no news about the platform (7 eScribe clients always
    // answer 401), nor is one never read; their answers still count. Without the due list's word
    // (--sources, or sources new to us) it takes more of them.
    const known =
      source.failing === true || source.status === "failing" || source.lastComplete === null;
    const refused = refusalOf(source.platform, result);
    if (refused || !(known && result.failure))
      refusals.note(
        source.platform,
        source.tenant,
        refused ?? result.failure ?? null,
        known
          ? REFUSALS_TO_STOP_KNOWN
          : source.lastComplete === undefined
            ? REFUSALS_TO_STOP_NEW
            : REFUSALS_TO_STOP,
      );
    if (refused && !dryRun) {
      refusals.hold(
        source.platform,
        source.tenant,
        guarded(source, async () => {
          if (result.failure === "no_answer") totals.noAnswer++;
          else totals.failures++;
          await deliver(source, url, result);
        }),
        () => {
          totals.sources--;
          left.push(source);
        },
      );
      await refusals.settle();
      return;
    }
    await refusals.settle();
    if (result.failure === "no_answer") totals.noAnswer++;
    else if (result.failure) totals.failures++;
    else totals.responses++;
    const out = await deliver(source, url, result);
    if (!result.page) return;
    if (!dryRun) {
      pages.push(out.page);
      if (!out.loaded) return; // a page that did not parse: the listing is not whole
    }
    url = nextListingUrl(source.platform, source.tenant, since, page, result.page.body);
  }
  // Every page read and loaded: the load is complete, and meetings in the window it no longer lists
  // are withdrawn. A refused next page, a failed page or the page cap: core says no sweep (null).
  if (dryRun || !sweep) return;
  const body = meetingSweepBody({
    meetingSourceId: source.id,
    platform: source.platform,
    since,
    firstUrl,
    pages,
    truncated: false,
  });
  if (!body) return;
  if (sweepsFile !== undefined)
    appendFileSync(
      sweepsFile,
      `${JSON.stringify({ platform: source.platform, tenant: source.tenant, body })}\n`,
    );
  if (!(await postSweep(source, body, () => totals.complete++))) left.push(source);
}

/** Settled in another source's turn, so an error is this one's, not that one's. */
const guarded = (source, record) => async () => {
  try {
    await record();
  } catch (err) {
    totals.failures++;
    process.stderr.write(
      `source ${source.id} (${source.platform} ${source.tenant}): ${err.message}\n`,
    );
  }
};

/**
 * Asks the platform for each held meeting, a listed one (a control) first, last and in between.
 * {answers}, {failure: reason} at the first answer that settles nothing ({failure, refused} when the
 * platform refused us), or {outOfTime}.
 */
async function lookUp(source, heldIds, listedIds) {
  const controls = lookupControls(listedIds);
  const half = Math.ceil(heldIds.length / 2);
  const order = [
    ...controls.slice(0, 1),
    ...heldIds.slice(0, half),
    ...controls.slice(1, -1),
    ...heldIds.slice(half),
    ...controls.slice(1).slice(-1),
  ];
  // A robots delay so long that no run could finish would leave the source due for ever.
  const robots = await robotsFor(
    new URL(meetingLookupUrl(source.platform, source.tenant, "1")).origin,
    source.platform,
  );
  if (robots?.robotsRefused) {
    refusals.note(source.platform, source.tenant, robots.robotsRefused);
    return { failure: robots.robotsRefused, refused: true };
  }
  if (robots?.delayMs && order.length * robots.delayMs > RELOAD_MAX_MINUTES * 60_000)
    return { failure: "robots_crawl_delay" };
  const answers = [];
  let chars = 0;
  for (const id of order) {
    if (outOfTime()) return { outOfTime: true };
    if (refusals.stopped(source.platform) || refusals.refused(source.platform, source.tenant))
      return { failure: `${source.platform} refuses us`, refused: true };
    const url = meetingLookupUrl(source.platform, source.tenant, id);
    if (!url) return { failure: `${id} is not a meeting number` };
    const at = new Date().toISOString();
    const asked = await politeAsk(url, "application/json", source.platform, {
      stays: () => false,
      offSite: "redirected",
    });
    if (asked.page && asked.page.finalUrl !== url) asked.failure = "redirected";
    const { page, failure } = asked;
    const refused = refusalOf(source.platform, asked);
    // A redirect is the platform answering, if not with the meeting.
    const unanswered = failure === "redirected" ? null : (failure ?? null);
    refusals.note(source.platform, source.tenant, refused ?? unanswered);
    await refusals.settle();
    if (failure) return { failure, refused: refused !== null };
    const answer = { id, url, status: page.status, at, body: page.body };
    const problem = lookupProblem(source.platform, answer, controls.includes(id));
    if (problem) return { failure: problem };
    chars += page.body.length;
    if (chars > MAX_LOOKUP_CHARS) return { failure: "too_large" };
    answers.push(answer);
  }
  return { answers };
}

/**
 * Posts one source's sweep (or its dry run), says what it marked, would mark, or held, and calls
 * `whole`. False when there was no time to look its held meetings up: nothing was written. A lookup
 * the platform refused settles nothing until it answers again (then: held, and `whole`); else the
 * source is left.
 */
async function postSweep(source, body, whole) {
  const dry = sweepsFile !== undefined;
  const post = (more) => api("POST", "/admin/meetings/complete", { ...body, ...more });
  const say = (text) =>
    process.stdout.write(`sweep ${source.id} ${source.platform} ${source.tenant}: ${text}\n`);
  let done = await post(dry ? { dry_run: true } : { can_look_up: true });
  if (done.outcome === "needs_lookup") {
    const ids = done.lookupIds;
    const asked = await lookUp(source, ids, body.listed_ids);
    if (asked.outOfTime) {
      say(`out of time to look up ${ids.length} meetings: nothing marked, run it again`);
      return false;
    }
    if (asked.failure) say(`lookup of ${ids.length} meetings stopped: ${asked.failure}`);
    if (asked.refused) {
      refusals.hold(
        source.platform,
        source.tenant,
        guarded(source, async () => {
          reportSweep(source, body, await post({}));
          whole();
        }),
        () => {
          say(`nothing settled: ${source.platform} did not answer again; run it again`);
          left.push(source);
        },
      );
      await refusals.settle();
      return true;
    }
    try {
      done = await post(asked.failure ? {} : { lookup: asked.answers });
    } catch (err) {
      if (asked.failure || !/→ 400 /.test(err.message)) throw err;
      say(`the api did not take the lookup: ${err.message}`);
      done = await post({});
    }
  }
  reportSweep(source, body, done);
  whole();
  return true;
}

/** Counts and says what a posted sweep did. */
function reportSweep(source, body, done) {
  const dry = sweepsFile !== undefined;
  const say = (text) =>
    process.stdout.write(`sweep ${source.id} ${source.platform} ${source.tenant}: ${text}\n`);
  if (dry && done.outcome === "swept") {
    process.stderr.write(
      `source ${source.id}: the api does not know dry runs and marked ${done.withdrawn} meetings; stopped\n`,
    );
    process.exit(1);
  }
  if (done.outcome === "swept") totals.swept++;
  totals.withdrawn += done.withdrawn ?? 0;
  const share = Math.round(WITHDRAWAL_MAX_SHARE * 100);
  if (done.reason === "suspicious") {
    totals.suspicious++;
    say(`held by the ${share}% rule, ${done.unseen} of ${done.unseen + done.listed} not listed`);
  }
  if (done.reason === "newer_load") say("not applied: the source was asked again since");
  if (done.heldUndetailed) {
    totals.suspicious++;
    say(`held by the ${share}% rule, ${done.heldUndetailed} with no details row`);
  }
  if (done.overLookupCap) say(`${done.overLookupCap} are too many to look up`);
  if (done.tooFewListed) say("too few listed meetings to check a lookup by");
  totals.open += done.open ?? 0;
  totals.kept += done.kept ?? 0;
  if (done.lookedUp === undefined && done.kept)
    say(`${done.kept} past ones with an agenda or minutes are never looked up`);
  if (done.lookedUp !== undefined) {
    totals.lookedUp += done.lookedUp;
    totals.gone += done.gone;
    say(
      `looked up ${done.lookedUp}: ${done.gone} gone, ${done.open} still open; ` +
        `${done.kept} past ones with an agenda or minutes kept` +
        (done.refused > 0 ? `; ${done.refused} refused by the api` : ""),
    );
  }
  const marked = dry ? (done.outcome === "would_sweep" ? done.unseen : 0) : (done.withdrawn ?? 0);
  if (dry) totals.wouldWithdraw += marked;
  if (marked > 0)
    say(`${dry ? "would mark" : "marked"} ${marked} (${done.undetailed ?? 0} with no details row)`);
}

// ── Main ───────────────────────────────────────────────────────────────────────────────────

if (applyFile !== undefined) {
  const doneFile = `${applyFile}.done`;
  // With the time: an unchanged listing keeps its snapshot from one week to the next.
  const keyOf = (body) => `${body.meeting_source_id} ${body.snapshot_id} ${body.loaded_through}`;
  let before = 0;
  const applied = new Set(existsSync(doneFile) ? readFileSync(doneFile, "utf8").split("\n") : []);
  for (const line of readFileSync(applyFile, "utf8").split("\n").filter(Boolean)) {
    const { platform: p, tenant, body } = JSON.parse(line);
    if (applied.has(keyOf(body))) {
      before++;
      continue;
    }
    const source = { id: body.meeting_source_id, platform: p, tenant };
    try {
      const settled = () => appendFileSync(doneFile, `${keyOf(body)}\n`);
      if (outOfTime() || refusals.stopped(p) || !(await postSweep(source, body, settled)))
        left.push(source);
    } catch (err) {
      totals.failures++;
      process.stderr.write(`source ${body.meeting_source_id} (${p} ${tenant}): ${err.message}\n`);
    }
  }
  if (before > 0) process.stdout.write(`skipped ${before} sweeps ${doneFile} says are settled\n`);
  const refusedBy = await endRefusals(refusals, api);
  if (left.length > 0)
    process.stdout.write(
      `${left.length} sweeps not applied, out of time${refusedBy.length > 0 ? " or refused" : ""}: run it again\n`,
    );
  process.stdout.write(
    `done ${JSON.stringify({ ...totals, left: left.length, refusedBy, leftAlone: refusals.leftAlone() })}\n`,
  );
  // process.exitCode: a refusal that could not be written down (startRefusals).
  process.exit(totals.failures > 0 || refusedBy.length > 0 ? 1 : process.exitCode);
}

let sources;
/**
 * Sources whose sweep FILE already holds. A dry run records no complete load, so --due lists them
 * still: a resumed one goes on with the others and keeps FILE. Any other load starts FILE anew.
 */
const saved = new Set();
if (sweepsFile !== undefined) {
  if (due && existsSync(sweepsFile))
    for (const line of readFileSync(sweepsFile, "utf8").split("\n").filter(Boolean))
      saved.add(JSON.parse(line).body.meeting_source_id);
  else {
    writeFileSync(sweepsFile, "");
    rmSync(`${sweepsFile}.done`, { force: true });
  }
}
if (dryRun) mkdirSync(outDir, { recursive: true });
if (sourcesFile !== undefined) {
  // Every listed source unless --limit is given (parseSourcesTsv).
  sources = parseSourcesTsv(readFileSync(sourcesFile, "utf8"), {
    ...(platform === undefined ? {} : { platform }),
  });
} else if (due) {
  sources = [];
  for (let after = 0; after !== null; ) {
    const page = await api(
      "GET",
      `/admin/meetings/due?after_id=${after}${platform ? `&platform=${platform}` : ""}`,
    );
    sources.push(...page.items);
    after = page.next_after_id;
  }
  if (saved.size > 0) {
    sources = sources.filter((s) => !saved.has(s.id));
    process.stdout.write(
      `skipped ${saved.size} sources whose sweeps ${sweepsFile} already holds\n`,
    );
  }
  sources = reloadOrder(sources);
} else {
  if (args.includes("--refresh")) {
    let afterId = 0;
    const sum = {
      scanned: 0,
      changed: 0,
      noTenant: 0,
      unchecked: 0,
      offSite: 0,
      shared: 0,
      held: 0,
    };
    const holds = [];
    while (afterId !== null) {
      const r = await api("POST", "/admin/meetings/sources/refresh", { after_id: afterId });
      for (const k of Object.keys(sum)) sum[k] += r[k] ?? 0;
      holds.push(...(r.holds ?? []));
      afterId = r.nextAfterId;
    }
    process.stdout.write(`refresh ${JSON.stringify(sum)}\n`);
    // A held source shows no meetings: name each, so a wrong hold is seen.
    for (const h of holds) process.stdout.write(`held ${JSON.stringify(h)}\n`);
  }
  // Every page is read before any source loads: loading moves a source to the end of the order.
  sources = [];
  let offset = 0;
  // The closed ones stay at the head of this list, as nothing asks them: --limit counts the others.
  const enough = () =>
    platform !== undefined && platform !== "agendacenter" && sources.length >= limit;
  while (offset !== null && !enough()) {
    const q = new URLSearchParams({
      limit: String(SOURCES_PAGE),
      offset: String(offset),
    });
    if (platform) q.set("platform", platform);
    if (state) q.set("state", state);
    const page = await api("GET", `/admin/meetings/sources?${q.toString()}`);
    sources.push(...page.items);
    offset = page.next_offset ?? null;
  }
}

/** The sources less the AgendaCenters on a site that refused another of our readers. */
async function withoutRefusingSites(list) {
  const own = list.filter((s) => s.platform === "agendacenter");
  // Without a key no AgendaCenter site is asked at all (startRefusals).
  if (own.length === 0 || !hasAdmin(args)) return list;
  const governmentOf = (s) => s.governmentId ?? s.government_id;
  const unnamed = own.filter((s) => !governmentOf(s)).length;
  // Without them the api knows only the refusals on record for the host, not those in their own logs.
  if (unnamed > 0 && sourcesFile === undefined)
    throw new Error("the api does not say whose the sources are: it is older than this script");
  if (unnamed > 0)
    process.stderr.write(
      `${unnamed} AgendaCenter lines without a government id: only refusals on record for their host are known\n`,
    );
  siteRefuses = await refusingSites(args, {
    items: own.map((s) => ({ governmentId: governmentOf(s), urls: [s.tenant] })),
    retry: withRetry,
  });
  const closed = new Set(own.filter((s) => siteRefuses(s.tenant)));
  totals.closedSites = closed.size;
  if (closed.size > 0)
    process.stdout.write(
      `${closed.size} AgendaCenter sources not asked: their site refused another of our readers\n`,
    );
  return list.filter((s) => !closed.has(s));
}
sources = await withoutRefusingSites(sources);
if (!due && (sourcesFile === undefined || limitArg !== undefined))
  sources = sources.slice(0, limit);
const closedBefore = totals.closedSites;

const queues = hostQueues(sources, (s) => meetingLoadQueue(s.platform, s.tenant));
process.stderr.write(
  `sources ${sources.length} on ${queues.size} hosts, ${Math.min(hostSlots, queues.size)} at a time\n`,
);
const progress = setInterval(() => {
  const done = totals.sources;
  process.stdout.write(
    `progress ${Math.round((Date.now() - startedAt) / 60_000)} min: ${done} of ${sources.length} sources started, ${totals.complete} read whole, ${totals.failures} failed\n`,
  );
}, progressMinutes * 60_000);
await runHostQueues(queues, hostSlots, loadSource, (source, err) => {
  totals.failures++;
  totals.errors++;
  process.stderr.write(
    `source ${source.id} (${source.platform} ${source.tenant}): ${err.message}\n`,
  );
});
clearInterval(progress);
if (dryRun)
  writeFileSync(
    join(outDir, "summary.json"),
    JSON.stringify({ since: defaultSince, totals, summary }, null, 1),
  );
const refusedBy = await endRefusals(refusals, dryRun ? null : api, outDir);
if (refusedBy.length > 0) process.exitCode = 1;
const oldestLeft = left.map((s) => s.lastComplete ?? null).filter((d) => d !== null);
process.stdout.write(
  `done ${JSON.stringify({ ...totals, due: sources.length - (totals.closedSites - closedBefore), left: left.length, oldestLeft: oldestLeft.sort()[0] ?? null, refusedBy, leftAlone: refusals.leftAlone() })}\n`,
);
