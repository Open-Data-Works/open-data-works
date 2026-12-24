#!/usr/bin/env node
// Read-only: towns whose published website is a page on ANOTHER government's site although that
// page links the town's own website (2026-12-24: 13 of 394, East Palo Alto CA the largest; most
// because the real site refused our reader or answered with an error, so the county's page won).
// Reads the stored copies through the api and asks no government's site for anything. Each hit is
// a lead for a person: propose the address as a candidate (website-research skill), never write it.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/own-website-scan.mjs \
//     [--rows export.json] [--out leads.json] [--pause-ms 100]
//
// --rows FILE  the release export's rows, saved earlier, instead of reading /admin/export/page. The
//              export is a full pass over the database: take the slot first (one heavy job at a time).
// Prints one JSON line: pages in scope, read, missing, unreadable (the stored copy is a wall or an
// error page, from a later check the site refused: it says nothing about links) and towns with a lead. --out holds the leads:
// government, population, published page, candidate id and each linked address with its words.
// `other_kind` marks a link naming another kind of government ("City Website" for a town): often
// only the county's template, sometimes the same-named city next door. Look before proposing.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { isCountyHost, ownSiteLeads } from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
const rowsFile = option(args, "rows", undefined);
const out = option(args, "out", undefined);
const pauseRaw = option(args, "pause-ms", "100");
if (!/^\d+$/.test(pauseRaw)) fail("--pause-ms must be a whole number");
if (rowsFile && !existsSync(rowsFile)) fail(`--rows ${rowsFile}: no such file`);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
if (out && resolve(out).startsWith(`${repo}/`)) fail("--out must be outside the repository");

const call = adminClient(args, { timeoutMs: 60_000 });
const get = (path) => withRetry(path, () => call("GET", path));
async function paged(path, rowsOf) {
  const all = [];
  for (let after = ""; after !== null; ) {
    const page = await get(`${path}?limit=1000${after === "" ? "" : `&after=${after}`}`);
    all.push(...rowsOf(page));
    after = page.next_after;
  }
  return all;
}
const urlOf = (u) => {
  try {
    return new URL(u);
  } catch {
    return null;
  }
};
const hostOf = (u) =>
  urlOf(u)
    ?.hostname.toLowerCase()
    .replace(/^www\./, "") ?? "";
/** An address below the site's homepage, by path or by query (?SEC=...). */
const deeper = (u) => {
  const at = urlOf(u);
  return at !== null && (at.pathname.length > 1 || at.search !== "");
};

const rows = rowsFile
  ? JSON.parse(readFileSync(rowsFile, "utf8"))
  : await paged("/admin/export/page", (p) => p.rows);
const found = rows.filter((g) => g.website_url && g.website_status === "found");
/** Hosts whose homepage, or a page of a county, is some government's website. */
const owners = new Map();
for (const g of found) {
  const host = hostOf(g.website_url);
  if (deeper(g.website_url) && g.gov_type !== "county") continue;
  owners.set(host, [...(owners.get(host) ?? []), g.government_id]);
}
const scope = new Map(
  found
    .filter((g) => g.gov_type !== "county" && deeper(g.website_url))
    .filter((g) => {
      const host = hostOf(g.website_url);
      return isCountyHost(host) || (owners.get(host) ?? []).some((id) => id !== g.government_id);
    })
    .map((g) => [g.government_id, g]),
);
const stored = (await paged("/admin/websites/stored-pages", (p) => p.items)).filter(
  (c) => !c.audited && scope.has(c.government_id),
);

const leads = [];
let read = 0;
let unreadable = 0;
const isRefusal = (c) =>
  c.http_status < 200 || c.http_status > 299 || (c.reasons ?? "").includes('"blocked:');
let missing = scope.size - new Set(stored.map((c) => c.government_id)).size;
for (const c of stored) {
  const g = scope.get(c.government_id);
  if (isRefusal(c)) {
    unreadable++;
    continue;
  }
  let body;
  try {
    ({ body } = await get(`/admin/websites/stored-pages/${c.id}`));
  } catch (err) {
    missing++;
    process.stderr.write(`page ${c.id}: ${String(err?.message ?? err).slice(0, 200)}\n`);
    continue;
  }
  read++;
  const links = ownSiteLeads(g, body, c.final_url ?? c.url);
  if (links.length > 0)
    leads.push({
      government_id: g.government_id,
      name: g.name,
      state: g.state,
      population: g.population ?? null,
      candidate_id: c.id,
      website_url: g.website_url,
      links: links.map((l) => ({ url: l.url, text: l.text, other_kind: l.otherKind })),
    });
  await new Promise((r) => setTimeout(r, Number(pauseRaw)));
}
leads.sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
if (out) writeFileSync(out, JSON.stringify(leads, null, 1));
process.stdout.write(
  `${JSON.stringify({ in_scope: scope.size, read, missing, unreadable, towns_with_a_lead: leads.length })}\n`,
);
