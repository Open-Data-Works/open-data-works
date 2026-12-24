#!/usr/bin/env node
// Document-text check for self-hosted meeting rows (core/src/meetings-doc-text.ts, tasks/odw-
// meetings-doc-text-check): fetch each sampled row's agenda and minutes file (PDF or Word), store it raw (PUT
// /admin/meetings/documents: R2 + source_snapshots), read page 1's text (core/pdf-text, core/word-text) and
// post it (POST /admin/meetings/doc-texts). The publish gate then judges the text against each
// row (GET /admin/meetings/extractions?with_links=1: a contradicted link is dropped).
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-doc-text.mjs
//       --states WI,PA [--version page-v13] [--max-docs 2000] [--seed 20261205] [--ids FILE]
//       [--recheck] [--concurrency 6] [--dry-run] [--out FILE] [--api URL] [--secret-file PATH]
//
// Which links: link-passing rows' (publish.linksOk) agenda and minutes links the gate keeps (live:
// a row publishes only once one of them is read and fits, ruling B), rows taken in a
// seeded order until --max-docs documents (at most MAX_DOCS, the chief's cap) are planned. --ids
// FILE limits the rows to those extraction ids (a JSON array, e.g. a hand-check sample). A
// document already read is skipped unless --recheck.
// --per-government N (1 or 2) picks by government instead of by row: up to N documents for each
// government none of whose documents was ever opened (core documentsByGovernment), so a run adds
// governments, not more meetings of one.
// --dry-run stores and posts nothing but a refusal it meets: it reads each document in memory, judges it locally with
// core classifyDocText against its row and government, and writes everything to --out (the
// projection before the api routes are deployed).
//
// Etiquette, never relaxed (scripts/lib/polite.mjs): our real User-Agent; robots.txt honoured on
// every redirect hop; at least 2 s, or the site's Crawl-delay, between two requests to one host;
// a site that refused any of our readers before is not asked; a wall is recorded
// not_read/blocked_waf, written down for every reader and never worked around; the WHOLE run stops at the
// first 429 from any host (answers so far are kept); a file over 10 MB is not read past the cap;
// the run also stops when the api says the storage budget is spent (507).
import { readFileSync, writeFileSync } from "node:fs";
import { API_TIMEOUT_MS, adminClient, apiBase, adminSecret, option } from "./lib/admin.mjs";
import { metRefusal } from "./lib/polite-request.mjs";
import { dryRunWrote, refusalsRecorded, refusingSites } from "./lib/refusing-sites.mjs";
import { logUncaught, startHeartbeat, withDeadline, withRetry } from "./lib/retry.mjs";
import {
  USER_AGENT,
  allowed,
  get,
  isWall,
  leaveAlone,
  parseRobots,
  robotsAnswer,
  sleep,
  MAX_CRAWL_DELAY_MS,
  MIN_DELAY_MS,
  NO_ROBOTS,
} from "./lib/polite.mjs";
import {
  DOC_TEXT_MAX_CHARS,
  MAX_DOC_TEXTS_POST,
  MAX_MEETING_DOCUMENT_BYTES,
  MEETING_DOCUMENT_TYPES,
  classifyDocText,
  documentsByGovernment,
  isSiteRefusal,
  meetingDocumentKind,
  siteHostOf,
} from "../core/dist/index.js";
import { pdfPageOneText } from "../core/dist/pdf-text.js";
import { wordPageOneText } from "../core/dist/word-text.js";

/** The chief's cap on documents one run reads (2026-12-05). */
const MAX_DOCS = 2000;

logUncaught();
const args = process.argv.slice(2);
const states = (option(args, "states", option(args, "state", "")) ?? "")
  .toUpperCase()
  .split(",")
  .filter(Boolean);
const version = option(args, "version", undefined);
const idsFile = option(args, "ids", undefined);
const outFile = option(args, "out", undefined);
const maxDocs = Number(option(args, "max-docs", String(MAX_DOCS)));
const seed = Number(option(args, "seed", "20261205"));
const concurrency = Number(option(args, "concurrency", "6"));
const recheck = args.includes("--recheck");
const perGovernment = Number(option(args, "per-government", "0"));
if (![0, 1, 2].includes(perGovernment) || (perGovernment > 0 && (idsFile || recheck))) {
  process.stderr.write("--per-government must be 1 or 2, without --ids or --recheck\n");
  process.exit(2);
}
const dryRun = args.includes("--dry-run");
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
if (states.length === 0 || !states.every((s) => /^[A-Z]{2}$/.test(s))) {
  process.stderr.write("--states must list two-letter USPS codes (WI,PA)\n");
  process.exit(2);
}
if (!Number.isInteger(maxDocs) || maxDocs < 1 || maxDocs > MAX_DOCS) {
  process.stderr.write(`--max-docs must be 1..${MAX_DOCS}\n`);
  process.exit(2);
}
if (!Number.isInteger(concurrency) || concurrency < 1 || !Number.isInteger(seed)) {
  process.stderr.write("--concurrency must be ≥ 1 and --seed an integer\n");
  process.exit(2);
}
if (dryRun && !outFile) {
  process.stderr.write("--dry-run writes its results to --out FILE: name one\n");
  process.exit(2);
}
const onlyIds = idsFile ? new Set(JSON.parse(readFileSync(idsFile, "utf8")).map(Number)) : null;
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });

// ── Rows, their governments, and which documents to read ────────────────────────────────────
const rows = [];
const govIds = new Set();
/** Governments with a document opened before, on any row: a row's own links may fail the gate now. */
const openedGovs = new Set();
/** Word files were answered "unreadable" before word-text (2026-12-23): not opened, so read them. */
const wordUnread = (url, verdict) =>
  verdict?.verdict === "unreadable" && /\.docx?(?:$|[?#])/i.test(url ?? "");
const opened = (r, kind) => {
  const v = r.publish?.docText?.[kind];
  return Boolean(v) && !wordUnread(kind === "agenda" ? r.agenda_url : r.minutes_url, v);
};
for (const state of states) {
  let afterId = 0;
  for (;;) {
    const q = new URLSearchParams({
      state,
      after_id: String(afterId),
      limit: "500",
      with_links: "1",
    });
    if (version) q.set("version", version);
    const { items } = await withRetry("GET /admin/meetings/extractions", () =>
      call("GET", `/admin/meetings/extractions?${q}`),
    );
    for (const r of items) {
      if (opened(r, "agenda") || opened(r, "minutes")) openedGovs.add(r.government_id);
      if (onlyIds && !onlyIds.has(r.id)) continue;
      // Rows whose links pass (linksOk): the ones a read document can make publishable (ruling B,
      // 2026-12-05). An api from before linksOk answers publishable, which was the link gate.
      if (!(r.publish?.linksOk ?? r.publish?.publishable)) continue;
      rows.push({ ...r, state });
      govIds.add(r.government_id);
    }
    if (items.length < 500) break;
    afterId = items[items.length - 1].id;
  }
}

/** Government identities (name, type, state) by id, from the state's government list. */
const govs = new Map();
for (const state of states) {
  for (let offset = 0; ; offset += 500) {
    const { governments } = await withRetry("GET /admin/governments", () =>
      call("GET", `/admin/governments?state=${state}&limit=500&offset=${offset}`),
    );
    for (const g of governments) {
      if (govIds.has(g.id)) govs.set(g.id, { name: g.name, gov_type: g.gov_type, state: g.state });
    }
    if (governments.length < 500) break;
  }
}

/** A seeded shuffle (mulberry32): the same seed samples the same rows. */
function shuffled(list, s) {
  let a = s >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** --per-government: the links to open; a row's other links are left alone. */
const chosen =
  perGovernment > 0
    ? new Set(
        [
          ...documentsByGovernment(
            rows.map((r) => ({
              governmentId: r.government_id,
              meetingDate: r.meeting_date,
              opened: openedGovs.has(r.government_id),
              urls: [
                r.publish.links.agenda === "live" ? r.publish.agendaUrl : null,
                r.publish.links.minutes === "live" ? r.publish.minutesUrl : null,
              ].filter(Boolean),
            })),
            perGovernment,
            new Date().toISOString().slice(0, 10),
          ).values(),
        ].flat(),
      )
    : null;
const planned = new Map(); // url → [{row, kind}]
const sampledRows = [];
for (const r of onlyIds ? rows : shuffled(rows, seed)) {
  const links = [];
  for (const kind of ["agenda", "minutes"]) {
    const url = kind === "agenda" ? r.publish.agendaUrl : r.publish.minutesUrl;
    if (!url || r.publish.links[kind] !== "live") continue;
    if (!recheck && opened(r, kind)) continue; // already read
    if (chosen && !chosen.has(url)) continue;
    links.push({ kind, url });
  }
  if (chosen && links.length === 0) continue;
  const fresh = links.filter((l) => !planned.has(l.url)).length;
  if (planned.size + fresh > maxDocs) break;
  sampledRows.push(r);
  for (const l of links)
    planned.set(l.url, [...(planned.get(l.url) ?? []), { row: r, kind: l.kind }]);
}
process.stdout.write(
  `${rows.length} publishable rows in ${states.join(",")}; sampled ${sampledRows.length} rows, ` +
    `${planned.size} documents to read${dryRun ? " (dry run)" : ""}\n`,
);

// A site that refused one of our readers is not asked by another (core/src/site-refusals.ts): its
// documents are left out and nothing is recorded about them. One that refuses this run is closed
// for the rest of it, and for every reader.
const refuses = await refusingSites(args, {
  governmentIds: [...planned.values()].flat().map((p) => p.row.government_id),
  urls: [...planned.keys()],
});
leaveAlone(refuses);

// ── Polite fetching (as scripts/meetings-link-sweep.mjs) ────────────────────────────────────
const stop = { reason: null };
const robotsByOrigin = new Map();
function robotsFor(origin) {
  if (!robotsByOrigin.has(origin)) {
    robotsByOrigin.set(
      origin,
      (async () => {
        const page = await get(`${origin}/robots.txt`, {
          timeoutMs: REQUEST_TIMEOUT_MS,
          refusals: true,
        });
        // It is kept on a site that refused us: its rules are not known, and nothing is said of it.
        if (page?.refused === "site_refused") return { siteRefused: true };
        if (page === null || page.refused) return { unreachable: true };
        if (page.status === 429) return { rateLimited: true };
        const kind = robotsAnswer(page);
        if (kind === "wall") return { wall: true };
        return kind === "file" ? parseRobots(page.body) : NO_ROBOTS;
      })(),
    );
  }
  return robotsByOrigin.get(origin);
}
const nextSlot = new Map();
function claimSlot(host, delayMs) {
  const slot = Math.max(Date.now(), nextSlot.get(host) ?? 0);
  nextSlot.set(host, slot + delayMs);
  return slot - Date.now();
}
async function politeTurn(url) {
  const { origin } = new URL(url);
  const site = siteHostOf(url);
  if (stop.reason) return { stop: "stopped" };
  if (!robotsByOrigin.has(origin)) {
    const wait = claimSlot(site, MIN_DELAY_MS);
    if (wait > 0) await sleep(wait);
    if (stop.reason) return { stop: "stopped" }; // a 429 elsewhere while waiting
  }
  const robots = await robotsFor(origin);
  if (robots.rateLimited) return { stop: "rate_limited" };
  if (robots.siteRefused) return { stop: "site_refused" };
  if (robots.unreachable) return { stop: "no_answer" };
  if (robots.wall) return { stop: "wall" };
  if (!allowed(robots, url) || robots.delayMs > MAX_CRAWL_DELAY_MS) return { stop: "robots" };
  const wait = claimSlot(site, Math.max(robots.delayMs, MIN_DELAY_MS));
  if (wait > 0) await sleep(wait);
  if (stop.reason) return { stop: "stopped" }; // the whole run stops at the first 429
  return {};
}

/** One request, no redirects followed; the body read up to the cap (bytes). */
async function fetchOnce(url) {
  try {
    return await withDeadline(
      (async () => {
        const res = await fetch(url, {
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, Accept: "application/pdf,*/*" },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const location = res.headers.get("location");
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => {});
          return { status: res.status, location, bytes: null, tooLarge: false };
        }
        const declared = Number(res.headers.get("content-length") ?? "0");
        if (declared > MAX_MEETING_DOCUMENT_BYTES) {
          await res.body?.cancel().catch(() => {});
          return { status: res.status, location, bytes: null, tooLarge: true };
        }
        const chunks = [];
        let size = 0;
        if (res.body) {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_MEETING_DOCUMENT_BYTES) {
              await reader.cancel().catch(() => {});
              return { status: res.status, location, bytes: null, tooLarge: true };
            }
            chunks.push(value);
          }
        }
        const bytes = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          bytes.set(c, at);
          at += c.byteLength;
        }
        return {
          status: res.status,
          location,
          bytes,
          tooLarge: false,
          contentType: res.headers.get("content-type") ?? "",
        };
      })(),
      REQUEST_TIMEOUT_MS * 4,
      "document",
    );
  } catch {
    return null;
  }
}

/** Page 1's {pages, text}. A Word file does not say how many pages it has. */
const pageOne = async (kind, bytes) =>
  kind === "pdf" ? pdfPageOneText(bytes) : { pages: null, text: wordPageOneText(bytes) };

/** Fetches one document: {status, reason, bytes?, kind?}. Sets stop.reason on a 429. */
async function fetchDocument(url) {
  let at = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (refuses(at)) return { status: "not_read", reason: "site_refused" };
    const turn = await politeTurn(at);
    // Refused while this one waited for its turn, or its robots.txt is on a site that refused us.
    if (turn.stop === "site_refused" || (!turn.stop && refuses(at)))
      return { status: "not_read", reason: "site_refused" };
    if (turn.stop === "stopped") return { status: "not_read", reason: "rate_limited" };
    if (turn.stop === "rate_limited") {
      stop.reason ??= `429 from ${new URL(at).hostname} (robots.txt)`;
      return { status: "not_read", reason: "rate_limited" };
    }
    if (turn.stop === "no_answer") return { status: "not_read", reason: "no_answer" };
    if (turn.stop === "wall") return { status: "not_read", reason: "blocked_waf" };
    if (turn.stop === "robots") return { status: "not_read", reason: "blocked_robots" };
    const r = await fetchOnce(at);
    if (r === null) return { status: "not_read", reason: "no_answer" };
    const start = new TextDecoder().decode((r.bytes ?? new Uint8Array()).subarray(0, 32_000));
    const wall = r.bytes !== null && isWall({ status: r.status, body: start });
    if (isSiteRefusal({ status: r.status, contentType: r.contentType ?? null, body: start }))
      metRefusal(at, { status: r.status, body: start });
    if (r.status === 429) {
      stop.reason ??= `429 from ${new URL(at).hostname}`;
      return { status: "not_read", reason: "rate_limited" };
    }
    if (r.status >= 300 && r.status < 400 && r.location) {
      let next = null;
      try {
        next = new URL(r.location, at);
      } catch {
        next = null;
      }
      if (next && (next.protocol === "https:" || next.protocol === "http:")) {
        next.hash = "";
        at = next.toString();
        continue;
      }
      return { status: "not_read", reason: "http_error" };
    }
    if (r.tooLarge) return { status: "not_read", reason: "too_large" };
    const body = r.bytes ?? new Uint8Array();
    if (wall) return { status: "not_read", reason: "blocked_waf" };
    if (r.status < 200 || r.status >= 300) return { status: "not_read", reason: "http_error" };
    const kind = meetingDocumentKind(body);
    if (!kind) return { status: "unreadable", reason: "not_pdf" };
    return { status: "read", reason: "ok", bytes: body, kind };
  }
  return { status: "not_read", reason: "no_answer" }; // too many redirects
}

/** PUT the raw file; the snapshot id, or null when the api refused (507 stops the run). */
async function storeDocument(url, bytes, kind) {
  const api = apiBase(args);
  const secret = adminSecret(args);
  return withRetry("PUT /admin/meetings/documents", async () => {
    const res = await fetch(`${api}/admin/meetings/documents?url=${encodeURIComponent(url)}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": MEETING_DOCUMENT_TYPES[kind] },
      body: bytes,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    const json = await res.json();
    if (res.status === 507) {
      stop.reason ??= "storage budget spent (507)";
      return null;
    }
    if (!res.ok)
      throw new Error(`PUT /admin/meetings/documents → ${res.status} ${JSON.stringify(json)}`);
    return json.snapshotId;
  });
}

// ── Run: hosts in parallel, one host's documents one at a time ──────────────────────────────
const byHost = new Map();
for (const url of planned.keys()) {
  const host = siteHostOf(url);
  byHost.set(host, [...(byHost.get(host) ?? []), url]);
}
const hosts = [...byHost.values()];
const answers = [];
const buffer = [];
const totals = {
  read: 0,
  unreadable: 0,
  not_read: 0,
  notReached: 0,
  siteRefused: 0,
  posted: 0,
  failedPosts: 0,
};
const heartbeat = startHeartbeat(() => ({ done: answers.length, of: planned.size }));
let postChain = Promise.resolve();
function flush(all = false) {
  while (buffer.length >= MAX_DOC_TEXTS_POST || (all && buffer.length > 0)) {
    const batch = buffer.splice(0, MAX_DOC_TEXTS_POST);
    if (dryRun) continue;
    postChain = postChain.then(async () => {
      try {
        const r = await withRetry("POST /admin/meetings/doc-texts", () =>
          call("POST", "/admin/meetings/doc-texts", { texts: batch }),
        );
        totals.posted += r.inserted;
      } catch {
        totals.failedPosts += batch.length; // not recorded: the next run reads them again
      }
    });
  }
}

await Promise.all(
  Array.from({ length: Math.min(concurrency, hosts.length) }, async () => {
    while (hosts.length > 0 && !stop.reason) {
      const group = hosts.shift();
      for (const [i, url] of group.entries()) {
        if (stop.reason) {
          totals.notReached += group.length - i;
          break;
        }
        const got = await fetchDocument(url);
        if (got.reason === "rate_limited") {
          totals.notReached += group.length - i;
          break; // not recorded: a 429 is no answer about the document
        }
        if (got.reason === "site_refused") {
          totals.siteRefused++; // not asked, so there is nothing to record
          continue;
        }
        const answer = {
          url,
          status: got.status,
          reason: got.reason,
          checked_at: new Date().toISOString(),
        };
        if (got.bytes) {
          let page = null;
          try {
            page = await pageOne(got.kind, got.bytes);
          } catch {
            page = null;
          }
          if (!dryRun) {
            const snapshotId = await storeDocument(url, got.bytes, got.kind).catch(() => undefined);
            if (snapshotId === null) {
              totals.notReached += group.length - i;
              break; // budget spent: nothing stored, nothing recorded
            }
            if (snapshotId === undefined) {
              totals.notReached++;
              continue; // the store failed: read again next run
            }
            answer.snapshot_id = snapshotId;
          }
          answer.bytes = got.bytes.byteLength;
          if (page === null) {
            answer.status = "unreadable";
            answer.reason = "parse_error";
          } else {
            answer.pages = page.pages;
            answer.text = page.text.slice(0, DOC_TEXT_MAX_CHARS);
            if (!page.text.trim()) {
              answer.status = "unreadable";
              answer.reason = "no_text";
            }
          }
        }
        totals[answer.status]++;
        answers.push(answer);
        const { bytes: _bytes, ...post } = answer;
        buffer.push(post);
        flush();
        heartbeat.notify();
      }
    }
  }),
);
for (const group of hosts) totals.notReached += group.length; // never started (stopped)
flush(true);
await postChain;
await refusalsRecorded();
heartbeat.stop();

// ── Local verdicts: what the gate will say about each sampled row ───────────────────────────
const byUrl = new Map(answers.map((a) => [a.url, a]));
const verdicts = { fits: 0, contradicts: 0, unreadable: 0, no_signal: 0 };
const byReason = {};
const judged = [];
for (const r of sampledRows) {
  const gov = govs.get(r.government_id);
  const docText = {};
  for (const kind of ["agenda", "minutes"]) {
    const url = kind === "agenda" ? r.publish.agendaUrl : r.publish.minutesUrl;
    const a = url ? byUrl.get(url) : undefined;
    if (!a || a.status === "not_read") {
      // Read in an earlier run: the api's verdict stands (rows are re-judged on every read).
      if (r.publish.docText?.[kind]) docText[kind] = r.publish.docText[kind];
      continue;
    }
    const v =
      a.status === "unreadable" || !gov
        ? { verdict: "unreadable" }
        : classifyDocText(
            { meeting_date: r.meeting_date, title: r.title, body: r.body },
            gov,
            a.text ?? "",
            kind,
          );
    docText[kind] = v;
    verdicts[v.verdict]++;
    if (v.verdict === "contradicts") byReason[v.reason] = (byReason[v.reason] ?? 0) + 1;
  }
  // The gate after the check (core publishableMeeting, ruling B): a contradicting document or one
  // file under both links withholds the row; otherwise a kept document that fits publishes it.
  const contradicted = Object.values(docText).some((v) => v.verdict === "contradicts");
  const [aSnap, mSnap] = [r.publish.agendaUrl, r.publish.minutesUrl].map((u) =>
    u ? byUrl.get(u)?.snapshot_id : undefined,
  );
  const sameFile =
    (r.agenda_url != null && r.agenda_url === r.minutes_url) ||
    r.publish.withheld === "same_document" ||
    (aSnap != null && aSnap === mSnap);
  const fits = ["agenda", "minutes"].some(
    (k) => r.publish[`${k}Url`] && r.publish.links[k] === "live" && docText[k]?.verdict === "fits",
  );
  judged.push({
    id: r.id,
    state: r.state,
    government_id: r.government_id,
    government: gov?.name ?? null,
    meeting_date: r.meeting_date,
    title: r.title,
    body: r.body,
    page_url: r.page_url,
    agenda_url: r.publish.agendaUrl,
    minutes_url: r.publish.minutesUrl,
    video_url: r.publish.videoUrl,
    docText,
    stillPublishable: r.publish.withheld !== "wrong_date" && !contradicted && !sameFile && fits,
  });
}
const rowsDropped = judged.filter((j) => !j.stillPublishable).length;
const rowsPublishable = judged.length - rowsDropped;
const rowsTouched = judged.filter((j) =>
  Object.values(j.docText).some((v) => v.verdict === "contradicts"),
).length;
if (outFile) {
  writeFileSync(
    outFile,
    JSON.stringify(
      {
        states,
        seed,
        dryRun,
        stopped: stop.reason,
        totals,
        verdicts,
        byReason,
        rowsSampled: judged.length,
        rowsTouched,
        rowsDropped,
        rowsPublishable,
        rows: judged,
        answers: answers.map(({ bytes, ...a }) => ({ ...a, bytes })),
      },
      null,
      1,
    ),
  );
}
process.stdout.write(
  `done ${JSON.stringify({ states, dryRun, stopped: stop.reason, ...totals, verdicts, byReason, rowsSampled: judged.length, rowsTouched, rowsDropped, rowsPublishable })}\n`,
);
if (dryRun) process.stdout.write(`${await dryRunWrote()}\n`);
process.exit(totals.failedPosts > 0 || stop.reason ? 1 : (process.exitCode ?? 0));
