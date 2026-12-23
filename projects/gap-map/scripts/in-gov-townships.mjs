#!/usr/bin/env node
// Finds Indiana townships that have a page on the state's township platform (in.gov), so they can
// be proposed as websites. A township may have www.in.gov/townships/<name><county number>/ and a
// host <name>township<county number>.in.gov that redirects to it (core/src/in-gov-townships.ts).
// Re-run it when the state adds pages: the first run (2026-10-15) found 3 new real pages
// (Miami/Cass, Salt Creek/Monroe, Greene/St. Joseph) among ~850 townships without a website.
// Needs core built: pnpm turbo build --filter=@gap-map/core
//
//   node projects/gap-map/scripts/in-gov-townships.mjs --rows FILE [--out FILE]
//
// FILE is JSON rows [{ "id", "name", "fips_county" }] (or the D1 result of
//   SELECT g.id, replace(g.name,'TOWNSHIP OF ','') AS name, g.fips_county FROM governments g
//   LEFT JOIN government_websites w ON w.government_id = g.id WHERE g.state = 'IN'
//   AND g.gov_type = 'township' AND g.is_active = 1 AND COALESCE(w.status,'u') <> 'found').
// Prints the townships whose in.gov page answers 200 and, separately, the hosts that exist in
// DNS but whose page does not (a site that is down or not yet published: retry later). Reads only.
import { readFileSync, writeFileSync } from "node:fs";
import { option } from "./lib/admin.mjs";
import { inGovTownshipAddresses } from "../core/dist/index.js";
import { RobotsRefused, politeFetcher } from "./lib/polite-request.mjs";

const args = process.argv.slice(2);
const rowsFile = option(args, "rows", "");
const outFile = option(args, "out", "");
if (!rowsFile) {
  process.stderr.write("usage: in-gov-townships.mjs --rows FILE [--out FILE]\n");
  process.exit(2);
}
const parsed = JSON.parse(readFileSync(rowsFile, "utf8"));
const rows = Array.isArray(parsed) && parsed[0]?.results ? parsed[0].results : parsed;

async function dnsExists(host) {
  const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json();
  return Boolean(body.Answer?.length);
}

const { politeFetch } = politeFetcher("Mozilla/5.0 (compatible; OpenDataWorks research)");
async function pageTitle(url) {
  try {
    const res = await politeFetch(url, { timeoutMs: 20_000 });
    if (res.status !== 200) return { status: res.status, title: null };
    const html = (await res.text()).slice(0, 200000);
    return { status: 200, title: /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1].trim() ?? null };
  } catch (err) {
    // Closed by in.gov itself: no township's page can be read. Closed where one redirects: that one.
    if (err instanceof RobotsRefused && new URL(err.url).host === new URL(url).host) throw err;
    if (err instanceof RobotsRefused) return { status: "closed by robots.txt", title: null };
    return { status: null, title: null };
  }
}

const found = [];
const dnsOnly = [];
let next = 0;
async function worker() {
  while (next < rows.length) {
    const r = rows[next++];
    const a = inGovTownshipAddresses(r.name, r.fips_county ?? r.fc);
    if (!a) continue;
    const page = await pageTitle(a.pageUrl);
    if (page.status === 200) {
      found.push({ id: r.id, name: r.name, pageUrl: a.pageUrl, title: page.title });
      continue;
    }
    for (const host of a.hosts) {
      if (await dnsExists(host).catch(() => false)) {
        dnsOnly.push({ id: r.id, name: r.name, host, pageStatus: page.status });
        break;
      }
    }
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
const result = { found, dnsOnly };
if (outFile) writeFileSync(outFile, JSON.stringify(result, null, 2));
process.stdout.write(
  `${found.length} townships with an in.gov page, ${dnsOnly.length} hosts in DNS without a page\n`,
);
for (const f of found) process.stdout.write(`${f.id} ${f.name} ${f.pageUrl} ${f.title ?? ""}\n`);
for (const d of dnsOnly)
  process.stdout.write(`dns-only ${d.id} ${d.name} ${d.host} page ${d.pageStatus}\n`);
