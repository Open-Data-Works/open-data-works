#!/usr/bin/env node
// Officials roster, step 3 (docs/research/officials-roster/README.md; core/src/official-terms.ts):
// fetch each Legistar client's /bodies and /officerecords politely from this container, post every
// raw answer page to the api (stored in R2 + source_snapshots, never shaped on the way in), then
// ask the api to shape official_terms for that client from what is stored.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/officials-terms.mjs --client roundrock
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/officials-terms.mjs --all
//       [--write] [--shape-only] [--after <client>] [--max-requests 450] [--out summary.json]
//
// One client first (--client), then --all. Shaping is a dry run (counts only) unless --write.
// --shape-only fetches nothing: it re-shapes from the stored answers. --after resumes --all past a
// client (clients run in name order).
//
// Privacy: the only URLs fetched are core legistarRosterUrl's, whose $select names no email,
// phone, address, fax or URL field; the api refuses any other URL and any answer row carrying a
// field outside the $select.
//
// Etiquette, never relaxed: our real User-Agent; webapi.legistar.com's robots.txt honoured (a
// Crawl-delay above 5 s is used as given); at least 5 s between requests (the agenda backfill
// shares the host); one request at a time; the run STOPS at the first 429 or 5xx, or a bot wall,
// and prints where it stopped. --max-requests caps the run's Legistar GETs (robots.txt included).
import { writeFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import {
  allowed,
  isWall,
  parseRobots,
  sleep,
  MAX_CRAWL_DELAY_MS,
  USER_AGENT,
} from "./lib/polite.mjs";
import { robotsRefusal, startRefusals } from "./lib/platform-refusal.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import { logUncaught, withDeadline, withRetry } from "./lib/retry.mjs";
import {
  LEGISTAR_ROSTER_KINDS,
  LEGISTAR_ROSTER_PAGE,
  MAX_ROSTER_ANSWER_BYTES,
  MAX_ROSTER_PAGES,
  legistarRosterUrl,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const fail = (m) => {
  process.stderr.write(`${m}\n`);
  process.exit(2);
};

const one = option(args, "client", undefined);
const all = args.includes("--all");
const write = args.includes("--write");
const shapeOnly = args.includes("--shape-only");
const after = option(args, "after", "");
const maxRequests = Number(option(args, "max-requests", "450"));
const out = option(args, "out", undefined);
if (Boolean(one) === all) fail("give exactly one of --client <name> or --all");
if (!Number.isInteger(maxRequests) || maxRequests < 1)
  fail("--max-requests must be an integer ≥ 1");

/** At least this long between two requests to webapi.legistar.com. */
const MIN_GAP_MS = 5_000;
const TIMEOUT_MS = 30_000;
const ORIGIN = "https://webapi.legistar.com";

const admin = adminClient(args);
const api = (method, path, body) => withRetry(`${method} ${path}`, () => admin(method, path, body));

let requests = 0;
let lastHit = 0;
let robots = null;
let refusals = null;

class Stop extends Error {}

async function rawGet(url, accept) {
  const wait = lastHit + Math.max(MIN_GAP_MS, robots?.delayMs ?? 0) - Date.now();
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
        const body = await res.text();
        return {
          status: res.status,
          finalUrl: res.url || url,
          contentType: res.headers.get("content-type") ?? "",
          body,
        };
      })(),
      TIMEOUT_MS + 5_000,
      "fetch",
    );
  } catch (err) {
    throw new Stop(`no answer from ${url}: ${String(err?.message ?? err)}`);
  } finally {
    lastHit = Date.now();
  }
}

/** Writes a refusal down for every reader (core client-refusals.ts); the run itself ends at the first. */
async function noteRefusal(client, reason) {
  refusals.note("legistar", client, reason);
  await refusals.settle();
}

async function loadRobots() {
  const r = await rawGet(`${ORIGIN}/robots.txt`, "text/plain,*/*;q=0.5");
  const refused = robotsRefusal("legistar", r, ORIGIN);
  if (refused) await noteRefusal("robots.txt", refused.robotsRefused);
  if (refused || r.status >= 500) throw new Stop(`robots.txt answered ${r.status}`);
  const text = r.status === 200 && !/<html/i.test(r.body.slice(0, 500)) ? r.body : "";
  robots = parseRobots(text);
  if (robots.delayMs > MAX_CRAWL_DELAY_MS)
    throw new Stop(`robots Crawl-delay ${robots.delayMs} ms`);
  process.stdout.write(
    `robots.txt: ${r.status}, delay ${Math.max(MIN_GAP_MS, robots.delayMs)} ms\n`,
  );
}

/** Fetches one answer page; stops the run at the first 429, 5xx or wall. */
async function fetchPage(client, kind, skip) {
  const url = legistarRosterUrl(client, kind, skip);
  if (!allowed(robots, url)) return { failure: "robots" };
  const page = await rawGet(url, "application/json");
  if (page.status === 429 || isWall(page)) await noteRefusal(client, `wall_${page.status}`);
  if (page.status === 429 || page.status >= 500 || isWall(page)) {
    throw new Stop(`${url} answered ${page.status}`);
  }
  // Redirects are not followed (a redirect would be a second, unspaced request).
  if (page.status !== 200) return { failure: `http_${page.status}` };
  if (Buffer.byteLength(page.body, "utf8") > MAX_ROSTER_ANSWER_BYTES)
    return { failure: "too_large" };
  return { url, page };
}

/** Fetches and stores every page of both answers; {pages} or {failure}. */
async function fetchClient(client) {
  const stored = [];
  for (const kind of LEGISTAR_ROSTER_KINDS) {
    for (let p = 0; p < MAX_ROSTER_PAGES; p++) {
      const skip = p * LEGISTAR_ROSTER_PAGE;
      const got = await fetchPage(client, kind, skip);
      if (got.failure) return { failure: `${kind}: ${got.failure}`, stored };
      const s = await api("POST", "/admin/officials/roster-answer", {
        client,
        kind,
        skip,
        url: got.url,
        content_type: got.page.contentType,
        body: got.page.body,
      });
      stored.push({ kind, skip, snapshotId: s.snapshotId, rows: s.rows, duplicate: s.duplicate });
      if (s.lastPage) break;
    }
  }
  return { stored };
}

const summary = {
  startedAt: new Date().toISOString(),
  write,
  shapeOnly,
  clients: [],
  stoppedAt: null,
  requests: 0,
};
const totals = {
  linked: 0,
  officialsCreated: 0,
  termsInserted: 0,
  termsUpdated: 0,
  termsUnchanged: 0,
};

// Another reader of the same host would not see what refuses this run, nor this run what refuses it.
if (!shapeOnly) await holdRunMarker(args);

try {
  const { clients } = await api(
    "GET",
    `/admin/officials/legistar-clients${shapeOnly ? "" : "?open=1"}`,
  );
  let list = clients.map((c) => c.client);
  if (one) {
    if (!list.includes(one))
      fail(
        `${one} is not a Legistar client in the index${shapeOnly ? "" : ", or it or Legistar refused us and is left alone"}`,
      );
    list = [one];
  } else if (after) {
    list = list.filter((c) => c > after);
  }
  process.stdout.write(`${list.length} client(s); shaping is ${write ? "REAL" : "a dry run"}\n`);
  if (!shapeOnly) {
    refusals = await startRefusals(args);
    if (refusals.stopped("legistar")) throw new Stop("legistar is left alone after a refusal");
    await loadRobots();
  }
  for (const client of list) {
    const row = { client };
    summary.clients.push(row);
    if (!shapeOnly) {
      const f = await fetchClient(client);
      row.stored = f.stored;
      if (f.failure) {
        row.failure = f.failure;
        process.stdout.write(`${client}: not fetched (${f.failure})\n`);
        continue;
      }
    }
    // Never retried: a retry after a client-side timeout could run beside a shape still writing.
    const t = await admin("POST", "/admin/officials/terms", { client, dry_run: !write });
    row.shape = t;
    for (const k of Object.keys(totals)) totals[k] += t[k] ?? 0;
    process.stdout.write(
      `${client}: ${t.status} records ${t.records} (gov ${t.byBodyKind?.governing ?? 0}) ` +
        `linked ${t.linked} new ${t.officialsCreated} terms +${t.termsInserted} ` +
        `~${t.termsUpdated} =${t.termsUnchanged} stale ${t.termsStale} ` +
        `unlinked ${JSON.stringify(t.unlinked)}` +
        (t.reviewedGoverning?.length
          ? ` reviewed-governing ${t.reviewedGoverning.join(",")}`
          : "") +
        // A reviewed body the stored answer no longer supports (core governing-bodies.ts).
        (t.reviewedMismatches?.length
          ? ` REVIEWED-NOT-APPLIED ${JSON.stringify(t.reviewedMismatches)}`
          : "") +
        "\n",
    );
  }
} catch (err) {
  if (!(err instanceof Stop)) throw err;
  summary.stoppedAt = err.message;
  process.stdout.write(`STOPPED: ${err.message}\n`);
  process.exitCode = 1;
} finally {
  summary.requests = requests;
  summary.totals = totals;
  summary.finishedAt = new Date().toISOString();
  process.stdout.write(`Legistar requests: ${requests}; totals ${JSON.stringify(totals)}\n`);
  if (out) writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
}
