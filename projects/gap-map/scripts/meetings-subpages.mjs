#!/usr/bin/env node
// Read one step below own-site meetings pages that give no dated meeting (core
// src/meetings-subpages.ts): each page as it is today, then at most MAX_MEETING_SUBPAGES subpages of
// the same site, and what the page extractor reads on each. Without --post nothing is posted or
// stored outside --out: that measures and feeds a hand check.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-subpages.mjs --out DIR
//       [--states PA,WI] [--max-population 10000] [--limit N] [--hosts 12] [--pages FILE] [--post]
//
// --post records each visit that gave a dated meeting (POST /admin/meetings/subpages):
// the pages raw, and their rows. A visit with a page that did not come is not posted: its rows
// would replace a fuller earlier read.
//
// Which pages: GET /admin/meetings/undated-pages, one per government, the one with most document
// links. --pages FILE reads a saved list (DIR/pages.json of an earlier run) instead. The same
// command goes on where it stopped: a government already in DIR/results.jsonl is skipped.
//
// Etiquette, never relaxed (lib/polite-fetch.mjs): our real User-Agent, robots.txt before every
// request, at least 2 s or the Crawl-delay between requests to one host; a wall or a robots.txt
// refusal ends that site and is recorded, never worked around.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_SUBPAGE_READ_CHARS,
  MAX_UNDATED_PAGES,
  extractPageMeetings,
  meetingSubpages,
  refusedUrl,
  siteOfUrl,
} from "../core/dist/index.js";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import { serviceOf } from "./lib/stop-list.mjs";
import { createPoliteFetcher } from "./lib/polite-fetch.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";

logUncaught();
const STATES =
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY";
const MAX_PAGE_BYTES = 5_000_000;
const args = process.argv.slice(2);
const dir = option(args, "out", undefined);
const states = option(args, "states", STATES.replaceAll(" ", ",")).toUpperCase().split(",");
const maxPopulation = Number(option(args, "max-population", "Infinity"));
const limit = Number(option(args, "limit", "Infinity"));
const hosts = Number(option(args, "hosts", "12"));
const pagesFile = option(args, "pages", undefined);
if (!dir || !(maxPopulation > 0) || !(limit > 0) || !Number.isInteger(hosts) || hosts < 1) {
  process.stderr.write("--out DIR is needed; numbers must be above 0\n");
  process.exit(2);
}
mkdirSync(dir, { recursive: true });

async function undatedPages() {
  const call = adminClient(args);
  const best = new Map();
  for (const state of states) {
    let after = 0;
    for (;;) {
      const path = `/admin/meetings/undated-pages?state=${state}&after_id=${after}&limit=${MAX_UNDATED_PAGES}`;
      const { items } = await withRetry(`GET ${path}`, () => call("GET", path));
      for (const p of items) {
        const old = best.get(p.government_id);
        if (!old || p.document_links > old.document_links)
          best.set(p.government_id, { state, ...p });
      }
      if (items.length < MAX_UNDATED_PAGES) break;
      after = items.at(-1).location_id;
    }
  }
  return [...best.values()].filter((p) => (p.population ?? 0) < maxPopulation);
}

const pages = pagesFile ? JSON.parse(readFileSync(pagesFile, "utf8")) : await undatedPages();
writeFileSync(join(dir, "pages.json"), JSON.stringify(pages, null, 1));
const resultsFile = join(dir, "results.jsonl");
const done = new Set(
  existsSync(resultsFile)
    ? readFileSync(resultsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l).government_id)
    : [],
);
const todo = pages.filter((p) => !done.has(p.government_id)).slice(0, limit);
process.stdout.write(`${pages.length} pages, ${done.size} read before, ${todo.length} to read\n`);

const { politeFetch } = createPoliteFetcher({
  minDelayMs: 2_000,
  maxBytes: MAX_PAGE_BYTES,
  stopOnRefusal: true,
  serviceOf,
  refusedBefore: await refusingSites(args, {
    governmentIds: todo.map((p) => p.government_id),
    urls: todo.map((p) => p.url),
  }),
});
const now = new Date();
const post = args.includes("--post");
const api = post ? adminClient(args, { timeoutMs: API_TIMEOUT_MS }) : null;
const refused = (outcome) =>
  /^(wall|robots)/.test(outcome) || ["http_429", "host_stopped"].includes(outcome);

async function read(url) {
  const a = await politeFetch(url).catch(() => ({ outcome: "no_answer" }));
  // A file served at a page's address is no page to read.
  const page =
    a.outcome === "fetched" &&
    a.body &&
    !/pdf|msword|officedocument|octet-stream|image|video|audio/i.test(a.contentType ?? "");
  const html = page ? a.body.toString("utf8") : null;
  return { outcome: a.outcome, url: a.finalUrl ?? url, html };
}
function extracted(page) {
  const x = extractPageMeetings(page.html, page.url, now);
  return { document_links: x.documentLinks, undated: x.undated, meetings: x.meetings };
}

const totals = {
  read: 0,
  pageDated: 0,
  withSubpages: 0,
  onlyBySubpage: 0,
  rows: 0,
  requests: 0,
  posted: 0,
  stored: 0,
  notWhole: 0,
  otherSite: 0,
  unusable: 0,
};
const outcomes = {};
async function one(p) {
  const page = await read(p.url);
  totals.requests++;
  outcomes[page.outcome] = (outcomes[page.outcome] ?? 0) + 1;
  const result = { ...p, outcome: page.outcome, meetings: [], subpages: [] };
  const visit = [page];
  if (page.html) {
    totals.read++;
    Object.assign(result, extracted(page));
    if (result.meetings.length > 0) totals.pageDated++;
    const subs = meetingSubpages(page.html, page.url, now);
    if (subs.length > 0) totals.withSubpages++;
    for (const s of subs) {
      const sub = await read(s.url);
      totals.requests++;
      visit.push(sub);
      result.subpages.push({ ...s, outcome: sub.outcome, ...(sub.html ? extracted(sub) : {}) });
      if (refused(sub.outcome)) break;
    }
    const rows = result.subpages.reduce((n, s) => n + (s.meetings?.length ?? 0), 0);
    totals.rows += rows;
    if (rows > 0 && result.meetings.length === 0) totals.onlyBySubpage++;
    // A page gone (404) is the site's answer; anything else unread makes the visit a part of one.
    const whole = visit.every((v) => v.html || /^http_4(?:04|10)$/.test(v.outcome));
    if (!api || rows + result.meetings.length === 0) result.stored = null;
    else if (!whole) totals.notWhole++;
    // The page now answers from another site: its meetings may be another government's.
    else if (siteOfUrl(page.url) !== siteOfUrl(p.url)) totals.otherSite++;
    else if (
      refusedUrl(page.url) ||
      visit.reduce((n, v) => n + (v.html?.length ?? 0), 0) > MAX_SUBPAGE_READ_CHARS
    )
      totals.unusable++;
    else {
      const body = {
        location_id: p.location_id,
        fetched_at: new Date().toISOString(),
        // A subpage that sent us to another site is not this government's page.
        pages: visit
          .filter((v) => v.html && !refusedUrl(v.url) && siteOfUrl(v.url) === siteOfUrl(page.url))
          .map(({ url, html }) => ({ url, html })),
      };
      try {
        result.stored = await withRetry("POST /admin/meetings/subpages", () =>
          api("POST", "/admin/meetings/subpages", body),
        );
        totals.posted++;
        totals.stored += result.stored.inserted;
      } catch (err) {
        // Not written to results.jsonl: the same command tries this government again.
        process.stderr.write(`${p.government_id}: not recorded: ${err.message}\n`);
        process.exitCode = 1;
        return;
      }
    }
  }
  appendFileSync(resultsFile, `${JSON.stringify(result)}\n`);
}

let count = 0;
await Promise.all(
  Array.from({ length: hosts }, async () => {
    for (let p = todo.shift(); p; p = todo.shift()) {
      await one(p);
      if (++count % 100 === 0) process.stdout.write(`${count} ${JSON.stringify(totals)}\n`);
    }
  }),
);
process.stdout.write(`done ${JSON.stringify({ ...totals, outcomes })}\n`);
