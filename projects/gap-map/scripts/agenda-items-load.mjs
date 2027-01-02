#!/usr/bin/env node
// Agenda items loader (migration 0024; .claude/skills/civic-essentials/SKILL.md, "Agenda items"):
// for meetings already in the meetings index on Legistar, CivicClerk, eScribe and AgendaCenter,
// fetch each meeting's agenda items politely from this container and post every raw response to
// the api, which stores it in R2 + source_snapshots and shapes it into agenda_items,
// agenda_item_votes and agenda_item_attachments. Runs here, not in a Worker: CivicClerk refuses
// Cloudflare Worker IPs. AgendaCenter's agenda is a PDF (meetings.agenda_url): it is read HERE
// (@gap-map/core/agenda-pdf, pdf.js; the api never reads a PDF) and the reading (an AgendaPdfPost:
// items, the PDF's sha256 and size, the parser version) is what is posted and stored; the PDF
// itself is not stored (Desk ruling odw-agendacenter-gate). A PDF over MAX_AGENDA_PDF_BYTES (a
// whole packet) is not downloaded past the cap: recorded too_large.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-load.mjs
//       [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--platform legistar] [--state CO]
//       [--pending] [--limit 500] [--max-votes 60] [--hosts 6]
//       [--after-id 0] [--not-read-since 2026-12-02T15:45:00Z] [--max-minutes 110]
//       [--backoff]   (with --pending: a meeting whose reads keep failing, or keep finding no
//       agenda, is asked for again after 1, 2, 4, 8, then 16 days, not every run)
//       (AgendaCenter, with --pending and the rule reader: a PDF already read after its meeting, or
//       already refused by this same parser version, is not fetched again)
//       [--max-population 9999]   (only governments this small)
//       [--first-only]   (only governments with no agenda item yet, newest meeting first, and no
//       more of a government once one of its agendas was read)
//       [--span 50000]   (list the meetings this many ids at a time, with a pause in between)
//       [--oldest-first]   (the oldest meetings first across all hosts, so a run stopped by
//       --max-minutes leaves the newest; Legistar, one host, keeps one of the --hosts slots)
//       [--progress-minutes 3]   (a line saying how far the run is, this often)
//       [--ids meeting-ids.txt]   (only these meetings: one id per line, e.g. a pilot sample)
//       [--catch-up --platform civicclerk]   (meetings with an agenda link that no run has asked
//       about yet, from 2026 up to the daily re-read's window unless --since/--until say otherwise,
//       the biggest governments first. All of the vendor's city hosts are asked as one server, and
//       the first refusal, or the first time the database is busy, ends the run with exit 1)
//   AgendaCenter is read only with --platform agendacenter (its agendas are PDFs, packets to 20 MB).
//       [--reader ai --budget-usd 1.5]  read the PDFs with the AI reader (core/src/agenda-ai.ts,
//       .claude/rules/ai-readers.md) instead of the rule reader: needs the admin key even in a dry
//       run (the model runs in the api, POST /admin/ai-read/agenda-items). The run stops starting
//       AI calls before --budget-usd (required) could be crossed, counting each call at its cost
//       and a failed call at the worst case; a failed AI call is not posted (retried next run).
//   node projects/gap-map/scripts/agenda-items-load.mjs --tenants tenants.tsv --out DIR
//       [--since ...] [--until ...] [--per-tenant 3]
//       (dry run, no admin key, nothing posted: meetings come from each tenant's own listing,
//        tab-separated platform and tenant per line; raw responses and a summary.json of parsed
//        counts are written to DIR)
//
// --since/--until default to 60 days back and 30 days ahead. --pending skips meetings whose items
// were read after the meeting was held (a resumed run). A re-read that cannot finish in one go
// (background jobs stop at 2 h) is resumed: --not-read-since skips meetings whose items were
// loaded at or after that time (the re-read's own start), --after-id starts past a meeting id
// (the "last" a progress line printed), and --max-minutes stops starting new meetings after that
// long, so a chunk ends cleanly. --not-read-since is the safe resume; the "last" id a progress line
// prints (one host only) is a starting point for --after-id. Legistar roll calls are one request per
// item with a recorded result: at most --max-votes per meeting (0 turns them off); the ones the cap
// leaves out are counted in votesSkipped. CivicClerk's item tree is keyed by the
// event's agendaId, which the index does not store: the loader reads the tenant's event listing
// right before its first meeting, for the days its meetings to read span (one request per 15 events).
//
// Etiquette, never relaxed (as scripts/meetings-load.mjs): our real User-Agent; robots.txt honoured
// per host (Crawl-delay, at least 2 s between requests to one host); a wall (401/403/429 or a
// challenge page) is recorded as a fetch failure and never worked around; no cookie or credential
// is ever sent. Different hosts are read side by side (--hosts at a time), one request at a time
// per host; every Legistar tenant is on webapi.legistar.com, so Legistar is read one request at a
// time overall. A platform that refuses us (core platform-refusal.ts: REFUSALS_TO_STOP clients in a
// row) is asked no more in this run: that is recorded
// once, for the platform, the rest stays pending and the script exits 1. A meeting's own refusal is
// recorded only once the platform has answered another after it, and until then its city's other
// meetings wait. One refusing city never trips it.
// An AgendaCenter site is a government's own website: one that refused any reader of ours (crawl, page
// check, ...) is left out before the first request, and its meetings stay due (lib/refusing-sites.mjs).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminClient, hasAdmin, option } from "./lib/admin.mjs";
import { onStopSignal } from "./lib/proxy-relaunch.mjs";
import { isOverloaded, logUncaught, withDeadline, withRetry } from "./lib/retry.mjs";
import { endRefusals, refusalOf, robotsRefusal, startRefusals } from "./lib/platform-refusal.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import { holdRunMarker, holdRunMarkerIfKeyed } from "./lib/run-marker.mjs";
import {
  allowed,
  isWall,
  keeperRefused,
  parseRobots,
  sleep,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
  USER_AGENT,
} from "./lib/polite.mjs";
import { agendaCenterPace } from "./lib/agendacenter-pace.mjs";
import { serverPace } from "./lib/server-pace.mjs";
import { shareServers } from "./lib/shared-servers.mjs";
import { askRobots, followRedirects, redirectOf, siteOf } from "./lib/redirects.mjs";
import {
  AGENDA_ITEM_PLATFORMS,
  AGENDA_SETTLE_DAYS,
  MAX_AGENDA_MEETINGS_PAGE,
  MAX_AGENDA_PDF_BYTES,
  MAX_AGENDA_PDF_POST_ITEMS,
  MAX_LISTING_PAGES,
  MAX_MEETING_RESPONSE_BYTES,
  REREAD_ID_SPAN,
  agendaItemsUrl,
  catchUpWindow,
  civicClerkWindowUrl,
  isAgendaItemPlatform,
  legistarVotesUrl,
  meetingFetchRequest,
  meetingListingUrl,
  nextListingUrl,
  parseAgendaItems,
  parseLegistarVotes,
  parseMeetingListing,
  hostQueues,
  runOldestFirst,
  tagAgendaItem,
  urlMatchesTenant,
} from "../core/dist/index.js";
import {
  lineText,
  parseAgendaPdfLines,
  AGENDA_PDF_PARSER_VERSION,
  pdfTextLines,
  readAgendaPdf,
} from "../core/dist/agenda-pdf.js";
import {
  AGENDA_AI_MAX_CALL_USD,
  AiSpendLedger,
  agendaAiPost,
  fitSourceLines,
} from "../core/dist/index.js";

const TIMEOUT_MS = 30_000;
const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;
const DAY = 86_400_000;

logUncaught();
const args = process.argv.slice(2);
const tenantsFile = option(args, "tenants", undefined);
const outDir = option(args, "out", undefined);
const platform = option(args, "platform", undefined);
const state = option(args, "state", undefined)?.toUpperCase();
const catchUp = args.includes("--catch-up");
const window = catchUp
  ? catchUpWindow(new Date())
  : {
      since: new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10),
      until: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10),
    };
const since = option(args, "since", window.since);
const until = option(args, "until", window.until);
const limit = Number(option(args, "limit", "100000"));
const maxVotes = Number(option(args, "max-votes", "60"));
const hostSlots = Number(option(args, "hosts", "6"));
const perTenant = Number(option(args, "per-tenant", "3"));
const pending = args.includes("--pending");
const backoff = args.includes("--backoff");
const span = option(args, "span", catchUp ? String(REREAD_ID_SPAN) : undefined);
const oldestFirst = args.includes("--oldest-first");
const firstOnly = args.includes("--first-only");
const maxPopulation = option(args, "max-population", undefined);
const progressMinutes = Number(option(args, "progress-minutes", "3"));
/** Between two listing requests when --span spreads them out. */
const SPAN_PAUSE_MS = 1000;
const startAfterId = Number(option(args, "after-id", "0"));
const notReadSince = option(args, "not-read-since", undefined);
const maxMinutes = Number(option(args, "max-minutes", "0"));
const idsFile = option(args, "ids", undefined);
const reader = option(args, "reader", "rule");
const budgetUsd = option(args, "budget-usd", undefined);
const startedAt = Date.now();
const dryRun = outDir !== undefined;
/** The signal that asked this run to stop, if one did. */
let stopSignal = null;
/** --catch-up: the api said the database is overloaded. */
let databaseBusy = false;

const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
if (platform !== undefined && !isAgendaItemPlatform(platform))
  fail(`--platform must be one of ${AGENDA_ITEM_PLATFORMS.join(", ")}`);
if (state !== undefined && !/^[A-Z]{2}$/.test(state)) fail("--state must be a two-letter code");
if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until) || since > until)
  fail("--since and --until must be YYYY-MM-DD, since ≤ until");
for (const [name, v, min] of [
  ["limit", limit, 1],
  ["max-votes", maxVotes, 0],
  ["hosts", hostSlots, 1],
  ["per-tenant", perTenant, 1],
  ["after-id", startAfterId, 0],
]) {
  if (!Number.isInteger(v) || v < min) fail(`--${name} must be an integer ≥ ${min}`);
}
if (dryRun !== (tenantsFile !== undefined)) fail("--out and --tenants go together (dry run)");
if (reader !== "rule" && reader !== "ai") fail("--reader must be rule or ai");
if (reader === "ai" && platform !== "agendacenter")
  fail("--reader ai reads AgendaCenter PDFs only: add --platform agendacenter");
if (reader === "ai" && !(Number(budgetUsd) > 0))
  fail("--reader ai needs --budget-usd (a positive number): AI calls are billed");
if (reader !== "ai" && budgetUsd !== undefined) fail("--budget-usd goes with --reader ai");
const ledger = reader === "ai" ? new AiSpendLedger(Number(budgetUsd)) : null;
if (backoff && !pending) fail("--backoff goes with --pending");
if (firstOnly && oldestFirst) fail("--first-only reads the newest first: not with --oldest-first");
if (catchUp && (dryRun || pending || firstOnly || oldestFirst))
  fail(
    "--catch-up picks its own meetings: not with --out, --pending, --first-only, --oldest-first",
  );
if (catchUp && (platform === undefined || platform === "agendacenter"))
  fail("--catch-up needs --platform civicclerk, legistar or escribe");
if (maxPopulation !== undefined && !/^[1-9]\d{0,8}$/.test(maxPopulation))
  fail("--max-population must be a positive integer");
if (dryRun && (firstOnly || maxPopulation !== undefined))
  fail("--first-only and --max-population read the index: not with a dry run");
if (span !== undefined && !/^[1-9]\d{0,6}$/.test(span)) fail("--span must be a positive integer");
if (!Number.isFinite(maxMinutes) || maxMinutes < 0) fail("--max-minutes must be a number ≥ 0");
if (!(progressMinutes > 0 && progressMinutes <= 1440))
  fail("--progress-minutes must be above 0 and at most 1440");
if (notReadSince !== undefined && Number.isNaN(Date.parse(notReadSince)))
  fail("--not-read-since must be an ISO time (2026-12-02T15:45:00Z)");
if (dryRun && (startAfterId > 0 || notReadSince !== undefined || idsFile !== undefined))
  fail("--after-id, --not-read-since and --ids read the index: not with a dry run");
const onlyIds =
  idsFile === undefined
    ? null
    : new Set(
        readFileSync(idsFile, "utf8")
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => /^\d+$/.test(l))
          .map(Number),
      );

// Without withRetry only the paid AI call uses it: never repeated by itself, not even after an export.
const admin = dryRun && reader !== "ai" ? null : adminClient(args, { waitExport: false });
const api = async (method, path, body) => {
  try {
    return await withRetry(`${method} ${path}`, () => admin(method, path, body), {
      retryOverloaded: !catchUp,
    });
  } catch (err) {
    if (catchUp && isOverloaded(err)) databaseBusy = true;
    throw err;
  }
};
await (admin === null ? holdRunMarkerIfKeyed(args) : holdRunMarker(args));
// A stopped run finishes the meetings in hand, then prints its totals and gives the marker back. A
// second signal ends it at once.
onStopSignal((signal, n) => {
  if (n > 1) process.exit(130);
  stopSignal = signal;
  process.stdout.write(`${signal}: stopping after the meetings in hand\n`);
});

// ── Polite fetching (the same rules as meetings-load.mjs) ──────────────────────────────────

const robotsByHost = new Map();
/** By site (siteOf): http, https and www. are one server, asked at one pace. */
const lastHitByHost = new Map();
/** The longest delay a site's robots.txt asked for: kept before its other robots.txt files too. */
const delayBySite = new Map();
/** --catch-up goes on for hours: all of the vendor's city hosts take turns, whatever their addresses. */
const vendorTurns = catchUp
  ? serverPace({ minDelayMs: MIN_DELAY_MS, resolve: () => ["vendor"] })
  : null;
/** Otherwise the other platforms' city hosts are paced as before. */
const pace =
  platform === "agendacenter" || catchUp
    ? agendaCenterPace({ minDelayMs: MIN_DELAY_MS, share: await shareServers(args) })
    : null;
/**
 * Waits until `delayMs` after the site's last request, and MIN_DELAY_MS after its server's; books the
 * time first, so none share it.
 */
async function turn(url, delayMs = MIN_DELAY_MS) {
  const site = siteOf(url);
  const now = Date.now();
  const at = Math.max(
    now,
    (lastHitByHost.get(site) ?? 0) + Math.max(delayMs, delayBySite.get(site) ?? 0),
  );
  lastHitByHost.set(site, at);
  if (at > now) await sleep(at - now);
  await pace?.turn(new URL(url).hostname);
  // Last, so that nothing (a slow look-up) comes between this turn and the request.
  await vendorTurns?.turn(new URL(url).hostname);
}
const requestsByHost = new Map();

/** A response body as bytes, or null once it passes `cap` (the rest is never downloaded). */
async function readCapped(res, cap) {
  if (Number(res.headers.get("content-length") ?? "0") > cap) {
    await res.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > cap) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function fetchRaw(url, accept, post, binary = false) {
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
          signal: AbortSignal.timeout(binary ? TIMEOUT_MS * 4 : TIMEOUT_MS),
        });
        // Followed by followRedirects; what a redirect says besides its address is not read.
        const redirect = redirectOf(res, url);
        if (redirect) {
          await res.body?.cancel();
          return { status: res.status, finalUrl: url, redirect, contentType: "", body: "" };
        }
        if (binary) {
          // The agent proxy's own failure page is no answer from the site, as below.
          if (res.status >= 500 && !/pdf/i.test(res.headers.get("content-type") ?? "")) {
            const text = await res.text();
            if (PROXY_ERROR_RE.test(text)) return null;
            return {
              status: res.status,
              finalUrl: res.url || url,
              contentType: res.headers.get("content-type") ?? "",
              body: text.slice(0, 20_000),
              bytes: null,
              tooLarge: false,
            };
          }
          const bytes = await readCapped(res, MAX_AGENDA_PDF_BYTES);
          const pdf = bytes !== null && bytes.subarray(0, 5).toString("latin1") === "%PDF-";
          return {
            status: res.status,
            finalUrl: res.url || url,
            contentType: res.headers.get("content-type") ?? "",
            // Text for the wall and error checks; the bytes only when they are a PDF.
            body: bytes === null || pdf ? "" : bytes.subarray(0, 20_000).toString("utf8"),
            bytes: pdf ? bytes : null,
            tooLarge: bytes === null,
          };
        }
        const body = await res.text();
        if (res.status >= 500 && PROXY_ERROR_RE.test(body)) return null;
        return {
          status: res.status,
          finalUrl: res.url || url,
          contentType: res.headers.get("content-type") ?? "",
          body,
        };
      })(),
      (binary ? TIMEOUT_MS * 4 : TIMEOUT_MS) + 5_000,
      "fetch",
    );
  } catch {
    return null;
  }
}

/** AgendaCenter: may we not ask this address, as its site refused one of our readers? */
let siteRefuses = () => false;

/**
 * The rows less those of an AgendaCenter site that refused one of our readers. Before any site is
 * asked. Without a key no AgendaCenter site is asked at all (startRefusals).
 */
async function withoutRefusingSites(rows) {
  const own = rows.filter((m) => m.platform === "agendacenter");
  if (own.length === 0 || !hasAdmin(args)) return rows;
  const urls = (m) => [m.tenant, m.agendaUrl].filter(Boolean);
  siteRefuses = await refusingSites(args, {
    items: own.map((m) => ({ governmentId: m.governmentId, urls: urls(m) })),
  });
  const closed = new Set(own.filter((m) => urls(m).some(siteRefuses)));
  if (closed.size > 0)
    process.stdout.write(
      `${closed.size} left out, still due: ${new Set([...closed].map((m) => siteOf(m.tenant))).size} AgendaCenter sites refused one of our readers\n`,
    );
  return rows.filter((m) => !closed.has(m));
}

async function robotsFor(origin, p) {
  if (robotsByHost.get(origin)?.until < Date.now()) robotsByHost.delete(origin);
  if (!robotsByHost.has(origin)) {
    // After a refused robots.txt it is asked for again: no sooner than any other request.
    const r = await askRobots(
      origin,
      // Another host's queue may have met the last refusal during the wait.
      (at) => (refusals.stopped(p) ? null : fetchRaw(at, "text/plain,*/*;q=0.5")),
      turn,
      siteRefuses,
    );
    if (r?.leftAlone) return r;
    // No answer is a request too: the next one, here or at the vendor's next city, waits for it.
    lastHitByHost.set(siteOf(origin), Date.now());
    if (!r) return null;
    // The vendor that keeps this town's file refused us, not the town.
    if (p === "agendacenter" && keeperRefused(origin, r.at, r)) return { leftAlone: r.at };
    // Asked again next time, but counted as the refusal it is.
    const refused = robotsRefusal(p, r, origin);
    if (refused) return refused;
    if (r.status >= 500) {
      robotsByHost.set(origin, { unreachable: true, until: Date.now() + 300_000 });
    } else {
      const text = r.status === 200 && !/<html/i.test(r.body.slice(0, 500)) ? r.body : "";
      const robots = parseRobots(text);
      robotsByHost.set(origin, robots);
      if (robots.delayMs <= MAX_CRAWL_DELAY_MS)
        delayBySite.set(
          siteOf(origin),
          Math.max(robots.delayMs, delayBySite.get(siteOf(origin)) ?? 0),
        );
    }
  }
  return robotsByHost.get(origin);
}

const refusals = await startRefusals(args);

/** Clients whose robots.txt was refused: left alone for the rest of the run. */
const refusedClients = new Set();
const leftAlone = (p, tenant) =>
  refusals.stopped(p) ||
  refusals.refused(p, tenant) ||
  refusals.waits(p, tenant) ||
  refusedClients.has(`${p}|${tenant}`);

/**
 * politeFetch for one client of a platform, counted toward the platform's stop. {failure:
 * "left_alone"} means the client or its platform refused earlier and nothing was asked.
 */
async function fetchFor(p, tenant, req, accept, binary = false) {
  if (leftAlone(p, tenant)) return { failure: "left_alone" };
  const r = await politeFetch(p, req, accept, binary, () => leftAlone(p, tenant));
  if (r.failure === "left_alone") return r;
  if (r.robotsRefused) refusedClients.add(`${p}|${tenant}`);
  // --catch-up: one refusal closes the platform.
  const failure = r.page ? null : (refusalOf(p, r) ?? r.failure);
  refusals.note(p, tenant, failure, catchUp ? 1 : undefined);
  await refusals.settle();
  return r;
}

/** {page} or {failure}. `req` is {method, url, contentType?, body?} (core meetingFetchRequest). */
async function politeFetch(p, req, accept, binary = false, isLeftAlone = () => false) {
  // AgendaCenter: www and the bare domain are one site, and an http tenant may upgrade to https
  // (urlMatchesTenant, as the meetings index reads it); other platforms stay on their origin.
  const { origin } = new URL(req.url);
  const onTenant = (at) =>
    binary ? urlMatchesTenant("agendacenter", origin, at) : new URL(at).origin === origin;
  const offSite = "redirected_off_tenant";
  const ask = (at) => askOnce(p, at, accept, binary, isLeftAlone);
  const r = await followRedirects(req, ask, { stays: onTenant, offSite });
  return r.page && !onTenant(r.page.finalUrl) ? { failure: offSite } : r;
}

/** One request of politeFetch, by its own site's robots.txt; `page.redirect` when it redirects. */
async function askOnce(p, req, accept, binary, isLeftAlone) {
  const origin = new URL(req.url).origin;
  const robots = await robotsFor(origin, p);
  if (!robots) return { failure: refusals.stopped(p) ? "left_alone" : "no_answer" };
  if (robots.leftAlone) return { failure: "left_alone" };
  if (robots.robotsRefused) return robots;
  if (robots.unreachable) return { failure: "robots_unreachable" };
  if (robots.delayMs > MAX_CRAWL_DELAY_MS) return { failure: "robots_crawl_delay" };
  if (!allowed(robots, req.url)) return { failure: "robots" };
  await turn(req.url, robots.delayMs);
  // Another host's queue may have met the last refusal during the wait.
  if (isLeftAlone()) return { failure: "left_alone" };
  requestsByHost.set(origin, (requestsByHost.get(origin) ?? 0) + 1);
  const page = await fetchRaw(req.url, accept, req.method === "POST" ? req : undefined, binary);
  lastHitByHost.set(siteOf(origin), Date.now());
  if (!page) return { failure: "no_answer" };
  if (page.redirect) return { page };
  if (isWall(page)) return { failure: `wall_${page.status}` };
  if (page.status !== 200) return { failure: `http_${page.status}` };
  if (binary && page.tooLarge) return { failure: "too_large" };
  // AgendaCenter answers a removed file with its HTML page: not an agenda.
  if (binary && !page.bytes) return { failure: "not_pdf" };
  if (page.body.length > MAX_MEETING_RESPONSE_BYTES) return { failure: "too_large" };
  return { page };
}

const JSON_ACCEPT = "application/json,*/*;q=0.5";
const acceptFor = (p) =>
  p === "escribe"
    ? "text/html,*/*;q=0.8"
    : p === "agendacenter"
      ? "application/pdf,*/*;q=0.5"
      : JSON_ACCEPT;

// ── Totals ─────────────────────────────────────────────────────────────────────────────────

const totals = {
  // Listed to read; started; started without an answer we could store; not started, and the date of
  // the oldest of those.
  due: 0,
  meetings: 0,
  meetingsFailed: 0,
  left: 0,
  oldestLeft: null,
  // --first-only: meetings of a government whose agenda this run already read.
  notNeeded: 0,
  itemResponses: 0,
  items: 0,
  inserted: 0,
  updated: 0,
  dropped: 0,
  parseFailed: 0,
  noAgenda: 0,
  voteResponses: 0,
  votesSkipped: 0,
  votes: 0,
  attachments: 0,
  failures: {},
  noAnswer: 0,
  // --reader ai only
  aiReads: 0,
  aiFailed: 0,
  aiEmpty: 0,
  aiBudgetStopped: 0,
  aiCostUsd: 0,
};
const countFailure = (reason) => {
  if (reason === "no_answer") totals.noAnswer++;
  else totals.failures[reason] = (totals.failures[reason] ?? 0) + 1;
};
const summary = [];

// ── Listings (CivicClerk agendaIds; every platform in a dry run) ───────────────────────────

/** The listing's first page for a tenant's meetings from one day through another. */
const listingUrl = (p, tenant, from, through) =>
  p === "civicclerk"
    ? civicClerkWindowUrl(tenant, from, through)
    : meetingListingUrl(p, tenant, from);

/** [{vendorEventId, meetingDate, agendaRef}] for a tenant's meetings in the window. */
async function listingMeetings(p, tenant, from = since, through = until) {
  const out = [];
  let url = listingUrl(p, tenant, from, through);
  for (let page = 0; url && page < MAX_LISTING_PAGES[p]; page++) {
    const r = await fetchFor(p, tenant, meetingFetchRequest(p, url), JSON_ACCEPT);
    if (!r.page) {
      // Counted by the meetings that needed it (failMeeting); a dry run has none.
      if (dryRun && r.failure !== "left_alone") countFailure(r.failure);
      return { meetings: out, failure: r.failure };
    }
    if (p === "civicclerk") {
      let data;
      try {
        data = JSON.parse(r.page.body);
      } catch {
        return { meetings: out, failure: "listing_not_json" };
      }
      for (const e of Array.isArray(data?.value) ? data.value : []) {
        const date = String(e.startDateTime ?? e.eventDate ?? "").slice(0, 10);
        if (typeof e.id !== "number" || date > through || e.isDeleted === true) continue;
        out.push({
          vendorEventId: String(e.id),
          meetingDate: date,
          agendaRef: Number.isInteger(e.agendaId) && e.agendaId > 0 ? String(e.agendaId) : null,
        });
      }
    } else {
      const parsed = parseMeetingListing(p, tenant, r.page.body);
      for (const m of parsed.meetings) {
        if (m.meetingDate > through || m.cancelled) continue;
        out.push({
          vendorEventId: m.vendorEventId,
          meetingDate: m.meetingDate,
          // AgendaCenter: the agenda PDF itself is the items answer.
          agendaRef: p === "agendacenter" ? m.agendaUrl : m.vendorEventId,
        });
      }
    }
    url = nextListingUrl(p, tenant, from, page, r.page.body);
    if (url && !urlMatchesTenant(p, tenant, url)) url = null;
  }
  return { meetings: out };
}

/** CivicClerk city → the first and last date of its meetings to read, and its listing once read. */
const civicClerkCities = new Map();
const dayFrom = (date, days) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** Adds a CivicClerk city's events from one day through another to what is known of the city. */
async function listCity(tenant, city, from, through) {
  const { meetings: listed, failure } = await listingMeetings("civicclerk", tenant, from, through);
  city.refs ??= new Map();
  for (const x of listed) city.refs.set(x.vendorEventId, x.agendaRef);
  city.failure = failure;
  city.url = listingUrl("civicclerk", tenant, from, through);
}

/**
 * Gives a CivicClerk meeting its agendaId, from the city's listing: read right before the city's
 * first meeting, by the slot that is on the city's host, and only for the days its meetings span
 * (a day more on either side). An event not in it was moved or deleted since the index was read:
 * the run's whole window is then listed, once for the city.
 */
async function findAgendaRef(m) {
  if (m.platform !== "civicclerk" || m.agendaRef !== undefined) return;
  const city = civicClerkCities.get(m.tenant);
  if (!city.refs) await listCity(m.tenant, city, dayFrom(city.first, -1), dayFrom(city.last, 1));
  if (!city.refs.has(m.vendorEventId) && !city.failure && !city.whole) {
    city.whole = true;
    await listCity(m.tenant, city, since, until);
  }
  m.agendaRef = city.refs.get(m.vendorEventId) ?? null;
  m.listingUrl = city.url;
  if (city.failure) m.listingFailure = city.failure;
  else if (!m.agendaRef)
    m.noAgendaReason = city.refs.has(m.vendorEventId) ? "no_agenda" : "not_listed";
}

// ── The AI reader (--reader ai) ────────────────────────────────────────────────────────────

/**
 * Reads one AgendaCenter PDF with the AI reader. Returns {post, lines} (the AgendaPdfPost to store
 * and the numbered lines the model saw), null to post the rule reading instead (no text to read:
 * a scan or a damaged PDF, which the rule reading already records as a parse failure), or "skip"
 * (budget reached or the AI call failed: nothing posted, the meeting is read again next run).
 * Never retried: every call is billed.
 */
async function readWithAi(bytes, rule) {
  if (rule.error !== null && /not a readable PDF|unreadable PDF page/.test(rule.error)) return null;
  let lines;
  let found = [];
  try {
    const pdfLines = (await pdfTextLines(bytes)).lines;
    const raw = pdfLines.map((l) => ({ page: l.page, text: lineText(l) }));
    // Not rule.items: a refused reading ("layout not read") has none, but what the rules saw still
    // tells an empty model answer apart from an empty agenda (ai_empty) and an agreed value.
    found = raw.some((l) => /[A-Za-z]{2}/.test(l.text)) ? parseAgendaPdfLines(pdfLines).items : [];
    // Fitted here exactly as the api fits them (whole pages, under the size caps), so the line ids
    // saved for the hand check are the ones the model cited.
    lines = fitSourceLines(raw).lines;
  } catch {
    return null;
  }
  if (lines.length === 0) return null;
  const ruleItems = found.slice(0, MAX_AGENDA_PDF_POST_ITEMS).map((i) => ({
    number: i.itemNumber,
    section: i.section,
    title: i.title,
  }));
  // Reserved before the call and settled after: host queues run side by side, and a check-then-add
  // would let several calls pass the last affordable slot at once.
  if (!ledger.reserve(AGENDA_AI_MAX_CALL_USD)) {
    totals.aiBudgetStopped++;
    return "skip";
  }
  let reading;
  try {
    reading = await admin("POST", "/admin/ai-read/agenda-items", {
      lines: lines.map((l) => ({ page: l.page, text: l.text })),
      rule_items: ruleItems,
    });
  } catch (err) {
    // A 4xx was refused before any model call; anything else (5xx, network) may have been
    // billed: count it at its worst case.
    // A failure the api priced (the model ran: ai_empty, no JSON) is charged at that price.
    const status = Number(/→ (\d{3}) /.exec(String(err.message))?.[1] ?? 0);
    const priced = Number(/"cost_usd":([0-9.eE+-]+)/.exec(String(err.message))?.[1]);
    const billed = !(status >= 400 && status < 500 && status !== 429);
    ledger.settle(
      AGENDA_AI_MAX_CALL_USD,
      Number.isFinite(priced) && priced >= 0 ? priced : billed ? AGENDA_AI_MAX_CALL_USD : 0,
    );
    if (String(err.message).includes("ai_empty")) totals.aiEmpty++;
    totals.aiFailed++;
    totals.aiCostUsd = Math.round(ledger.spentUsd * 1e4) / 1e4;
    process.stderr.write(`ai read failed: ${String(err.message).slice(0, 200)}\n`);
    return "skip";
  }
  ledger.settle(AGENDA_AI_MAX_CALL_USD, reading.costUsd);
  totals.aiReads++;
  totals.aiCostUsd = Math.round(ledger.spentUsd * 1e4) / 1e4;
  return { post: agendaAiPost(rule, reading), lines };
}

// ── Meetings left for the next run ─────────────────────────────────────────────────────────

/** A meeting this run did not read: still pending, so the next run lists it again. */
function leave(m) {
  totals.left++;
  if (m.meetingDate && (totals.oldestLeft === null || m.meetingDate < totals.oldestLeft))
    totals.oldestLeft = m.meetingDate;
}

// ── One meeting ────────────────────────────────────────────────────────────────────────────

/**
 * What loadMeeting answers when the platform stopped being asked while this meeting waited, or when
 * the meeting waits for the platform's next answer.
 */
const LEFT = "left";

/** --catch-up: a city that gave no answer this often in a run is not waited for again in it. */
const MAX_SILENCES = 2;
const silent = new Map();

/** Records a meeting's failed read (`url` null: only counts it). A refusal waits for that. */
async function failMeeting(m, reason, url) {
  if (catchUp && reason === "no_answer") silent.set(m.tenant, (silent.get(m.tenant) ?? 0) + 1);
  // --catch-up asks for a meeting once, so what says nothing about this meeting is not held against
  // it: its city's listing or robots.txt that did not come. A refusal goes on to be settled below.
  if (
    catchUp &&
    !/^wall_/.test(reason) &&
    (reason === m.listingFailure || reason === "robots_unreachable")
  ) {
    countFailure(reason);
    totals.meetings--;
    leave(m);
    return LEFT;
  }
  const count = () => {
    countFailure(reason);
    totals.meetingsFailed++;
    doneBy.get(m.platform).done++;
  };
  const record = async () => {
    if (!dryRun && url && reason !== "no_answer")
      await api("POST", "/admin/agenda-items/responses", {
        meeting_id: m.meetingId,
        kind: "items",
        url,
        failure: reason,
      });
  };
  if (dryRun || !/^wall_/.test(reason)) {
    await record();
    count();
  } else {
    refusals.hold(
      m.platform,
      m.tenant,
      async () => {
        await guarded(m, record)();
        count();
      },
      () => {
        totals.meetings--;
        leave(m);
      },
    );
    await refusals.settle();
  }
  return LEFT;
}

/** Runs in another meeting's turn, so an error is this one's, not that one's. */
const guarded = (m, record) => async () => {
  try {
    await record();
  } catch (err) {
    countFailure("script_error");
    process.stderr.write(`meeting ${m.meetingId} (${m.platform} ${m.tenant}): ${err.message}\n`);
  }
};

/** Meetings held on or before this day have settled. */
const settledBy = dayFrom(new Date().toISOString().slice(0, 10), -AGENDA_SETTLE_DAYS);

async function loadMeeting(m) {
  totals.meetings++;
  // CivicClerk: the listing that names this meeting's agenda did not come, which says nothing about
  // the agenda. Recorded as the meeting's failure, so --backoff widens its gap too.
  if (!m.agendaRef && m.listingFailure) return failMeeting(m, m.listingFailure, m.listingUrl);
  if (!m.agendaRef) {
    // Recorded once the meeting has settled, so --backoff asks for it less and less often. Before
    // that, an agenda not out yet says nothing.
    if (!dryRun && m.noAgendaReason && m.meetingDate <= settledBy)
      await api("POST", "/admin/agenda-items/responses", {
        meeting_id: m.meetingId,
        kind: "items",
        url: m.listingUrl,
        failure: m.noAgendaReason,
      });
    totals.noAgenda++;
    return;
  }
  const pdf = m.platform === "agendacenter";
  const url = pdf ? m.agendaRef : agendaItemsUrl(m.platform, m.tenant, m.agendaRef);
  const r = await fetchFor(
    m.platform,
    m.tenant,
    { method: "GET", url },
    acceptFor(m.platform),
    pdf,
  );
  if (r.failure === "left_alone") {
    totals.meetings--;
    leave(m);
    return LEFT;
  }
  if (!r.page) {
    if (dryRun) summary.push({ ...m, url, outcome: "fetch_failed", reason: r.failure });
    // No answer at all says nothing about the site: not posted, retried next run.
    return failMeeting(m, r.failure, url);
  }
  totals.itemResponses++;
  // AgendaCenter: read the PDF here; its reading is the answer posted (and parsed) from now on.
  let answer;
  let aiLines = null;
  if (pdf) {
    const bytes = new Uint8Array(r.page.bytes);
    let reading = await readAgendaPdf(bytes);
    if (ledger) {
      const ai = await readWithAi(bytes, reading);
      if (ai === "skip") return;
      if (ai) ({ post: reading, lines: aiLines } = ai);
    }
    answer = { contentType: "application/json", body: JSON.stringify(reading) };
  } else answer = { contentType: r.page.contentType, body: r.page.body };
  let voteItemIds = [];
  if (dryRun) {
    const base = `${m.platform}-${m.tenant}-${m.vendorEventId}`.replace(/[^\w.-]+/g, "_");
    writeFileSync(
      join(outDir, `${base}.${pdf ? "pdf" : m.platform === "escribe" ? "html" : "json"}`),
      pdf ? r.page.bytes : r.page.body,
    );
    // An AI reading keeps its post and the numbered lines the model saw: the hand check's input.
    if (aiLines) {
      writeFileSync(join(outDir, `${base}.ai.json`), answer.body);
      writeFileSync(join(outDir, `${base}.lines.json`), JSON.stringify(aiLines));
    }
    let parsed;
    try {
      parsed = parseAgendaItems(m.platform, m.tenant, answer.body);
    } catch (err) {
      totals.parseFailed++;
      summary.push({ ...m, url, outcome: "parse_failed", error: String(err.message) });
      return;
    }
    if (!parsed.recognized) {
      totals.parseFailed++;
      summary.push({
        ...m,
        url,
        outcome: "parse_failed",
        error: pdf ? "no numbered items" : "no item markup",
      });
      return;
    }
    totals.items += parsed.items.length;
    totals.dropped += parsed.dropped;
    totals.attachments += parsed.items.reduce((n, i) => n + i.attachments.length, 0);
    totals.votes += parsed.items.reduce((n, i) => n + i.votes.length, 0);
    voteItemIds =
      m.platform === "legistar"
        ? parsed.items.filter((i) => i.outcome !== null).map((i) => i.vendorItemId)
        : [];
    summary.push({
      ...m,
      url,
      outcome: "loaded",
      items: parsed.items.length,
      dropped: parsed.dropped,
      withOutcome: parsed.items.filter((i) => i.outcome !== null).length,
      matterLinked: parsed.items.filter((i) => i.matterId || i.matterFile).length,
      sample: parsed.items.slice(0, 3).map((i) => ({
        number: i.itemNumber,
        section: i.section,
        title: i.title.slice(0, 120),
        matter: i.matterFile,
        outcome: i.outcome,
        ...tagAgendaItem(i.title, i.matterType),
      })),
    });
  } else {
    const out = await api("POST", "/admin/agenda-items/responses", {
      meeting_id: m.meetingId,
      kind: "items",
      url,
      content_type: answer.contentType,
      body: answer.body,
    });
    if (out.outcome !== "loaded") {
      totals.parseFailed++;
      m.failed = true;
      return;
    }
    if ((out.items ?? 0) > 0) gained.add(m.governmentId);
    totals.items += out.items ?? 0;
    totals.inserted += out.inserted ?? 0;
    totals.updated += out.updated ?? 0;
    totals.dropped += out.dropped ?? 0;
    totals.votes += out.votes ?? 0;
    totals.attachments += out.attachments ?? 0;
    voteItemIds = out.voteItemIds ?? [];
  }
  totals.votesSkipped += Math.max(0, voteItemIds.length - maxVotes);
  for (const itemId of voteItemIds.slice(0, maxVotes)) {
    const vurl = legistarVotesUrl(m.tenant, itemId);
    const v = await fetchFor(m.platform, m.tenant, { method: "GET", url: vurl }, JSON_ACCEPT);
    // Left to the roll-call pass (scripts/agenda-rollcalls.mjs), as those past the cap are.
    if (v.failure === "left_alone") {
      totals.votesSkipped++;
      continue;
    }
    if (!v.page) {
      const record = async () => {
        countFailure(v.failure);
        if (!dryRun && v.failure !== "no_answer")
          await api("POST", "/admin/agenda-items/responses", {
            meeting_id: m.meetingId,
            kind: "votes",
            url: vurl,
            vendor_item_id: itemId,
            failure: v.failure,
          });
      };
      if (dryRun || !/^wall_/.test(v.failure)) await record();
      else {
        refusals.hold(m.platform, m.tenant, guarded(m, record), () => totals.votesSkipped++);
        await refusals.settle();
      }
      continue;
    }
    totals.voteResponses++;
    if (dryRun) {
      try {
        totals.votes += parseLegistarVotes(v.page.body).length;
      } catch {
        totals.parseFailed++;
      }
      continue;
    }
    const out = await api("POST", "/admin/agenda-items/responses", {
      meeting_id: m.meetingId,
      kind: "votes",
      url: vurl,
      vendor_item_id: itemId,
      content_type: v.page.contentType,
      body: v.page.body,
    });
    totals.votes += out.votes ?? 0;
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────────────────

/** The meetings to read, each {meetingId, platform, tenant, vendorEventId, meetingDate, agendaRef?}. */
async function meetingsToLoad() {
  if (dryRun) {
    mkdirSync(outDir, { recursive: true });
    const listed = readFileSync(tenantsFile, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => {
        const [p, tenant] = l.split("\t");
        if (!isAgendaItemPlatform(p) || !tenant) throw new Error(`bad tenants line: ${l}`);
        return { platform: p, tenant };
      })
      .filter((t) => !platform || t.platform === platform);
    const tenants = await withoutRefusingSites(listed);
    const all = [];
    for (const t of tenants) {
      const { meetings, failure } = await listingMeetings(t.platform, t.tenant);
      if (failure) summary.push({ ...t, outcome: "listing_failed", reason: failure });
      // The most recent meetings already held (their agendas are out), with an agenda key.
      const today = new Date().toISOString().slice(0, 10);
      const pick = meetings
        .filter((m) => m.agendaRef && m.meetingDate <= today)
        .sort((a, b) => b.meetingDate.localeCompare(a.meetingDate))
        .slice(0, perTenant);
      all.push(...pick.map((m) => ({ ...m, ...t, meetingId: null })));
    }
    return all.slice(0, limit);
  }
  let rows = [];
  let afterId = startAfterId;
  // Meetings read at or after this time are done (a resumed re-read).
  const doneSince = notReadSince === undefined ? null : Date.parse(notReadSince);
  // --first-only and --catch-up need every meeting listed before they can take the newest or biggest.
  const most = firstOnly || catchUp ? Infinity : limit;
  while (afterId !== null && rows.length < most && stopSignal === null) {
    const q = new URLSearchParams({
      since,
      until,
      after_id: String(afterId),
      limit: String(Math.min(MAX_AGENDA_MEETINGS_PAGE, most - rows.length)),
    });
    if (platform) q.set("platform", platform);
    if (state) q.set("state", state);
    if (pending) q.set("pending", "1");
    if (backoff) q.set("backoff", "1");
    // The AI reader is asked about what the rules refused, so it gets those too (with --backoff,
    // once their gap has passed).
    if (pending && platform === "agendacenter" && reader === "rule")
      q.set("parser", AGENDA_PDF_PARSER_VERSION);
    if (maxPopulation) q.set("max_population", maxPopulation);
    if (firstOnly) q.set("without_items", "1");
    if (catchUp) q.set("never_asked", "1");
    if (span) q.set("span", span);
    const page = await api("GET", `/admin/agenda-items/meetings?${q.toString()}`);
    // An api older than this script ignores never_asked and would list every meeting.
    if (catchUp && page.items.some((m) => m.population === undefined))
      throw new Error("--catch-up needs the api of the same version: deploy it first");
    rows.push(
      ...page.items.filter(
        (m) =>
          // AgendaCenter PDFs (up to MAX_AGENDA_PDF_BYTES each, 1,779 governments) are read only
          // when asked for: --platform agendacenter.
          (platform === "agendacenter" || m.platform !== "agendacenter") &&
          (onlyIds === null || onlyIds.has(m.meetingId)) &&
          (doneSince === null ||
            m.itemsLoadedAt === null ||
            Date.parse(m.itemsLoadedAt) < doneSince),
      ),
    );
    afterId = page.next_after_id ?? null;
    if (span && afterId !== null) await sleep(SPAN_PAUSE_MS);
  }
  rows = await withoutRefusingSites(rows);
  if (firstOnly) rows.sort((a, b) => b.meetingDate.localeCompare(a.meetingDate));
  if (catchUp)
    rows.sort(
      (a, b) =>
        (b.population ?? 0) - (a.population ?? 0) || b.meetingDate.localeCompare(a.meetingDate),
    );
  rows.splice(limit);
  for (const m of rows) {
    if (m.platform === "agendacenter") m.agendaRef = m.agendaUrl;
    else if (m.platform !== "civicclerk") m.agendaRef = m.vendorEventId;
    else {
      // Its agendaId comes from the city's listing, when its turn comes (findAgendaRef).
      const c = civicClerkCities.get(m.tenant) ?? { first: m.meetingDate, last: m.meetingDate };
      if (m.meetingDate < c.first) c.first = m.meetingDate;
      if (m.meetingDate > c.last) c.last = m.meetingDate;
      civicClerkCities.set(m.tenant, c);
    }
  }
  return rows;
}

/** Runs fn over items, at most hostSlots at a time. */
async function inParallel(items, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (err) {
        countFailure("script_error");
        process.stderr.write(`${JSON.stringify(item).slice(0, 200)}: ${err.message}\n`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(hostSlots, items.length) }, worker));
}

const meetings = await meetingsToLoad();
totals.due = meetings.length;
const LEGISTAR_HOST = "webapi.legistar.com";
const hostOf = (m) =>
  m.platform === "legistar"
    ? LEGISTAR_HOST
    : m.platform === "civicclerk"
      ? `${m.tenant}.api.civicclerk.com`
      : m.platform === "agendacenter"
        ? new URL(m.tenant).host
        : `${m.tenant}.escribemeetings.com`;
const queues = hostQueues(meetings, hostOf);
process.stdout.write(
  `meetings ${meetings.length} on ${queues.size} hosts (${since} .. ${until})${dryRun ? " [dry run]" : ""}\n`,
);
// One worker per host at a time; each host's meetings in order.
let stopped = 0;
let lastDone = 0;
const timeUp = () =>
  databaseBusy ||
  stopSignal !== null ||
  (maxMinutes > 0 && Date.now() - startedAt > maxMinutes * 60_000);
/** Governments an agenda was loaded for in this run (--first-only). */
const gained = new Set();
/** Meetings of a city that refused, until the platform answers another: read after the rest. */
const postponed = [];
let last = false;
/** Reads one meeting, or leaves it for the next run. */
async function readOne(m) {
  // --first-only: this government has an agenda now.
  if (firstOnly && gained.has(m.governmentId)) return void totals.notNeeded++;
  if (timeUp()) {
    stopped++;
    return leave(m);
  }
  if (refusals.stopped(m.platform) || refusals.refused(m.platform, m.tenant)) return leave(m);
  if ((silent.get(m.tenant) ?? 0) >= MAX_SILENCES) return leave(m);
  if (refusals.waits(m.platform, m.tenant)) return last ? leave(m) : void postponed.push(m);
  try {
    await findAgendaRef(m);
    if (
      leftAlone(m.platform, m.tenant) &&
      (m.agendaRef || !m.listingFailure || m.listingFailure === "left_alone")
    )
      return leave(m);
    if ((await loadMeeting(m)) === LEFT) return;
  } catch (err) {
    // Not recorded, so still due.
    if (databaseBusy && isOverloaded(err)) {
      totals.meetings--;
      return leave(m);
    }
    countFailure("script_error");
    m.failed = true;
    process.stderr.write(
      `meeting ${m.meetingId ?? m.vendorEventId} (${m.platform} ${m.tenant}): ${err.message}\n`,
    );
  }
  // Counted once per meeting, however many of its steps failed.
  if (m.failed) totals.meetingsFailed++;
  // For the progress line: read, failed or without an agenda.
  doneBy.get(m.platform).done++;
  // A resume point only when one host is read in id order (Legistar): host queues run side by
  // side, so the highest id done elsewhere says nothing about a slower queue.
  if (m.meetingId) lastDone = Math.max(lastDone, m.meetingId);
  if (totals.meetings % 100 === 0 && !oldestFirst)
    process.stdout.write(
      `progress ${totals.meetings}/${meetings.length}${queues.size === 1 ? ` last ${lastDone}` : ""}\n`,
    );
}

// How far the run is, by platform, every few minutes: done = read, failed or without an agenda.
const doneBy = new Map();
for (const m of meetings) {
  const p = doneBy.get(m.platform) ?? { done: 0, due: 0 };
  p.due++;
  doneBy.set(m.platform, p);
}
const progress = setInterval(() => {
  const by = [...doneBy].map(([p, n]) => `${p} ${n.done}/${n.due}`).join(", ");
  const done = [...doneBy.values()].reduce((n, p) => n + p.done, 0);
  process.stdout.write(
    `progress ${Math.round((Date.now() - startedAt) / 60_000)} min: ${done} of ${meetings.length} done, ${totals.meetingsFailed} failed (${by})\n`,
  );
}, progressMinutes * 60_000);
if (oldestFirst)
  await runOldestFirst(queues, hostSlots, readOne, {
    dateOf: (m) => m.meetingDate,
    always: LEGISTAR_HOST,
    // CivicClerk and eScribe give every city a host of its own: a slot that goes from one to
    // another asks the vendor no faster than one that stays.
    pause: async (host) => {
      const wait = (lastHitByHost.get(siteOf(`https://${host}`)) ?? 0) + MIN_DELAY_MS - Date.now();
      if (wait > 0 && !timeUp()) await sleep(wait);
    },
  });
else
  await inParallel([...queues.values()], async (queue) => {
    for (const m of queue) await readOne(m);
  });
last = true;
await inParallel([...hostQueues(postponed, hostOf).values()], async (queue) => {
  for (const m of queue) await readOne(m);
});
const refusedBy = await endRefusals(refusals, dryRun ? null : api, outDir);
clearInterval(progress);
if (stopped > 0)
  process.stdout.write(
    `stopped ${databaseBusy ? "because the database is busy" : stopSignal === null ? `after ${maxMinutes} min` : `by ${stopSignal}`} with ${stopped} meetings left: ${catchUp ? "the same command goes on" : "resume with the same --not-read-since"}\n`,
  );
const requests = Object.fromEntries(requestsByHost);
if (dryRun)
  writeFileSync(
    join(outDir, "summary.json"),
    JSON.stringify({ since, until, totals, requests, summary }, null, 1),
  );
process.stdout.write(
  `done ${JSON.stringify({ ...totals, ...(databaseBusy ? { databaseBusy } : {}), refusedBy, leftAlone: refusals.leftAlone(), requests: [...requestsByHost.values()].reduce((a, b) => a + b, 0) })}\n`,
);
if (refusedBy.length > 0 || databaseBusy) process.exitCode = 1;
if (stopSignal !== null) process.exitCode = 130;
