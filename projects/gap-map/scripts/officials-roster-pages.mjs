#!/usr/bin/env node
// Officials roster: governments' own council pages (docs/research/officials-roster/README.md,
// "Roster pages"; core/src/roster-pages.ts). For each reviewed page in core ROSTER_PAGES: fetch it
// politely from this container, post the raw page to the api (R2 + source_snapshots, never shaped
// on the way in), then ask the api to shape official_terms (source roster_page) from what is
// stored. Then run scripts/officials-verify.mjs.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/officials-roster-pages.mjs --gov 177090
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/officials-roster-pages.mjs --all
//       [--write] [--shape-only] [--max-requests 150] [--out summary.json]
//
// Shaping is a dry run (counts only) unless --write. --shape-only fetches nothing.
//
// Local probe (no api, nothing stored): fetch candidate pages and match them against officials
// read from a file, to review candidates before they go into ROSTER_PAGES:
//
//   node projects/gap-map/scripts/officials-roster-pages.mjs --probe candidates.json \
//       --officials officials.json [--save-dir dir] [--max-requests 150] [--out probe.json]
//
// candidates.json: [{gid, url}]; officials.json: [{gid, id, name_key, display_name}].
//
// Etiquette, never relaxed: our real User-Agent; each host's robots.txt read first and honoured
// (its Crawl-delay used when longer); at least 2 s between requests to one host and one request at
// a time; a page's redirect is not followed (reported, so the page can be reviewed; robots.txt
// redirects are followed, up to 5); a bot wall skips
// that page (never worked around); the run STOPS at the first 429 or 5xx. --max-requests caps the run's GETs, robots.txt included.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminClient, option } from "./lib/admin.mjs";
import { metRefusal } from "./lib/polite-request.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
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
import { logUncaught, withDeadline, withRetry } from "./lib/retry.mjs";
import {
  MAX_ROSTER_PAGE_BYTES,
  ROSTER_PAGES,
  decodePage,
  matchRosterPage,
  rosterPageText,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const fail = (m) => {
  process.stderr.write(`${m}\n`);
  process.exit(2);
};

const probe = option(args, "probe", undefined);
const officialsFile = option(args, "officials", undefined);
const saveDir = option(args, "save-dir", undefined);
const gov = option(args, "gov", undefined);
const all = args.includes("--all");
const write = args.includes("--write");
const shapeOnly = args.includes("--shape-only");
const maxRequests = Number(option(args, "max-requests", "150"));
const out = option(args, "out", undefined);
if (probe ? gov || all : Boolean(gov) === all)
  fail("give exactly one of --gov <id>, --all or --probe <candidates.json>");
if (probe && !officialsFile) fail("--probe needs --officials <file>");
if (!Number.isInteger(maxRequests) || maxRequests < 1)
  fail("--max-requests must be an integer ≥ 1");

const TIMEOUT_MS = 30_000;

let requests = 0;
/** host → {robots, lastHit} */
const hosts = new Map();

/** Sites that refused one of our readers before: not asked. Set before the first page. */
let refusedBefore = () => true;

class Stop extends Error {}

async function rawGet(url, accept, host) {
  const h = hosts.get(host) ?? { robots: null, lastHit: 0 };
  hosts.set(host, h);
  const wait = h.lastHit + Math.max(MIN_DELAY_MS, h.robots?.delayMs ?? 0) - Date.now();
  if (wait > 0) await sleep(wait);
  if (requests >= maxRequests) throw new Stop(`--max-requests ${maxRequests} reached`);
  requests++;
  try {
    return await withDeadline(
      (async () => {
        const res = await fetch(url, {
          headers: { "User-Agent": USER_AGENT, Accept: accept },
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        // The bytes as sent: stored as they are, decoded only for reading.
        const raw = new Uint8Array(await res.arrayBuffer());
        const contentType = res.headers.get("content-type") ?? "";
        return {
          status: res.status,
          location: res.headers.get("location"),
          contentType,
          raw,
          body: decodePage(raw, contentType),
        };
      })(),
      TIMEOUT_MS + 5_000,
      "fetch",
    );
  } catch (err) {
    // No answer is not a refusal: recorded for this page, the run goes on.
    return { status: 0, error: String(err?.message ?? err), body: "", raw: new Uint8Array() };
  } finally {
    h.lastHit = Date.now();
  }
}

/** At most this many redirects are followed for robots.txt (RFC 9309 §2.3.1.2: at least five). */
const MAX_ROBOTS_REDIRECTS = 5;

/** Null when the file is kept on a site that refused us, now or before: that is not asked again. */
async function robotsFor(origin, host) {
  const h = hosts.get(host);
  if (h?.robots) return h.robots;
  let url = `${origin}/robots.txt`;
  let r;
  for (let hop = 0; ; hop++) {
    r = await rawGet(url, "text/plain,*/*;q=0.5", new URL(url).host);
    if (r.status === 429) metRefusal(url, r);
    if (r.status === 429 || r.status >= 500) throw new Stop(`${url} answered ${r.status}`);
    if (r.status < 300 || r.status >= 400 || !r.location) break;
    // A redirected robots.txt is still this host's file (RFC 9309): followed, spaced per host.
    if (hop >= MAX_ROBOTS_REDIRECTS) throw new Stop(`${origin}/robots.txt redirects too often`);
    url = new URL(r.location, url).toString();
    if (refusedBefore(url)) return null;
  }
  if (keeperRefused(origin, url, r)) return null;
  if (!hosts.has(host)) hosts.set(host, { robots: null, lastHit: 0 });
  // Only a 200 text file has rules; any other answer means none (RFC 9309 "unavailable").
  const text = r.status === 200 && !/<html|<!doctype/i.test(r.body.slice(0, 500)) ? r.body : "";
  const robots = parseRobots(text);
  hosts.get(host).robots = robots;
  return robots;
}

/** Fetches one page: {page} or {failure}. Stops the run at the first 429, 5xx or wall. */
async function fetchPage(url) {
  const u = new URL(url);
  if (refusedBefore(url)) return { failure: "refused_before" };
  const robots = await robotsFor(u.origin, u.host);
  if (!robots) return { failure: "refused_before" };
  if (robots.delayMs > MAX_CRAWL_DELAY_MS)
    return { failure: `robots crawl-delay ${robots.delayMs}` };
  if (!allowed(robots, url)) return { failure: "robots" };
  const page = await rawGet(url, "text/html,application/xhtml+xml,*/*;q=0.8", u.host);
  if (page.status === 0) return { failure: `no_answer: ${page.error}` };
  if (isWall(page)) metRefusal(url, page);
  if (page.status === 429 || page.status >= 500) throw new Stop(`${url} answered ${page.status}`);
  // A bot wall is never worked around: that site's page is skipped, the run goes on.
  if (isWall(page)) return { failure: `wall_${page.status}` };
  if (page.status >= 300 && page.status < 400)
    return { failure: `redirect ${page.status} -> ${page.location ?? "?"}` };
  if (page.status !== 200) return { failure: `http_${page.status}` };
  if (page.raw.byteLength > MAX_ROSTER_PAGE_BYTES) return { failure: "too_large" };
  return { page };
}

const summary = {
  startedAt: new Date().toISOString(),
  write,
  shapeOnly,
  rows: [],
  stoppedAt: null,
};

async function runProbe() {
  const candidates = JSON.parse(readFileSync(probe, "utf8"));
  const officials = JSON.parse(readFileSync(officialsFile, "utf8"));
  if (saveDir) mkdirSync(saveDir, { recursive: true });
  refusedBefore = await refusingSites(args, {
    governmentIds: candidates.map((c) => c.gid),
    urls: candidates.flatMap((c) => (c.url ? [c.url] : [])),
  });
  for (const c of candidates) {
    if (!c.url) continue;
    const row = { gid: c.gid, url: c.url };
    summary.rows.push(row);
    const f = await fetchPage(c.url);
    if (f.failure) {
      row.failure = f.failure;
      process.stdout.write(`${c.gid}: ${f.failure}\n`);
      continue;
    }
    if (saveDir) writeFileSync(join(saveDir, `${c.gid}.html`), f.page.raw);
    const mine = officials
      .filter((o) => o.gid === c.gid)
      .map((o) => ({ id: o.id, nameKey: o.name_key, displayName: o.display_name }));
    const m = matchRosterPage(rosterPageText(f.page.body), mine);
    row.bytes = f.page.raw.byteLength;
    row.officials = mine.length;
    row.listed = m.listed.map((o) => o.displayName);
    process.stdout.write(`${c.gid}: ${m.listed.length}/${mine.length} listed\n`);
  }
}

async function runRegistry() {
  const admin = adminClient(args);
  const api = (method, path, body) =>
    withRetry(`${method} ${path}`, () => admin(method, path, body));
  let list = ROSTER_PAGES;
  if (gov) {
    list = list.filter((p) => p.governmentId === gov);
    if (list.length === 0) fail(`${gov} has no reviewed roster page (core ROSTER_PAGES)`);
  }
  if (!shapeOnly)
    refusedBefore = await refusingSites(args, { governmentIds: list.map((p) => p.governmentId) });
  process.stdout.write(`${list.length} page(s); shaping is ${write ? "REAL" : "a dry run"}\n`);
  for (const p of list) {
    const row = { gid: p.governmentId, url: p.url };
    summary.rows.push(row);
    if (!shapeOnly) {
      const f = await fetchPage(p.url);
      if (f.failure) {
        row.failure = f.failure;
        process.stdout.write(`${p.governmentId}: not fetched (${f.failure})\n`);
        continue;
      }
      const s = await api("POST", "/admin/officials/roster-page", {
        government_id: p.governmentId,
        url: p.url,
        content_type: f.page.contentType,
        body_base64: Buffer.from(f.page.raw).toString("base64"),
      });
      row.stored = { snapshotId: s.snapshotId, duplicate: s.duplicate, bytes: s.bytes };
    }
    // Never retried: a retry after a client-side timeout could run beside a shape still writing.
    const t = await admin("POST", "/admin/officials/roster-terms", {
      government_id: p.governmentId,
      dry_run: !write,
    });
    row.shape = t;
    process.stdout.write(
      `${p.governmentId}: ${t.status} listed ${t.listed}/${t.officials} terms +${t.termsInserted} ` +
        `~${t.termsUpdated} =${t.termsUnchanged}\n`,
    );
  }
}

try {
  if (probe) await runProbe();
  else await runRegistry();
} catch (err) {
  if (!(err instanceof Stop)) throw err;
  summary.stoppedAt = err.message;
  process.stdout.write(`STOPPED: ${err.message}\n`);
} finally {
  summary.requests = requests;
  summary.finishedAt = new Date().toISOString();
  process.stdout.write(`${requests} GET(s)\n`);
  if (out) writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
}
