#!/usr/bin/env node
// Loads a state directory of local governments (scripts/directories/<slug>.mjs) as a source:
// fetches its pages, stores them together raw as one snapshot (source `directory_<slug>`), parses
// them into rows of name + county + website, and posts the rows for matching. Matched rows become
// `directory` candidates the cron verifies; a row listed without a website records that the
// directory says the government has none (an absence: one of the two voices that confirm "no
// website"). Re-runnable: an unchanged bundle is not stored twice, and a candidate or absence
// already recorded is a duplicate.
//
//   node projects/gap-map/scripts/load-directory.mjs <slug> [--bundle FILE] [--dry-run]
//       [--api URL] [--secret-file PATH]     (admin key: see lib/admin.mjs)
//   node projects/gap-map/scripts/load-directory.mjs <st>_wikipedia …
//       [--type municipal]
//       (the state's township — or city, town, village and borough — articles and their
//        infobox websites: directories/wikipedia.mjs)
//   node projects/gap-map/scripts/load-directory.mjs <st>_county_pages --pages FILE …
//       (the county-pages check: scripts/county-pages.mjs, directories/county_pages.mjs)
//   node projects/gap-map/scripts/load-directory.mjs <st>_county_listings --listings FILE …
//       (county pages listing their townships, read by a research agent:
//        directories/county_listings.mjs)
//
// --bundle re-parses a bundle saved earlier (no refetch); --dry-run parses and prints counts and
// a sample without uploading or loading anything.
//
// A directory module exports:
//   sourceUrl            the directory's public address (the snapshot's source_url)
//   fetchPages(get, post) → [{ url, body }], using get(url) / post(url, form) → text (polite,
//                        sequential)
//   parse(pages)         → [{ name, county, website, ref? }] (website "" when the directory lists
//                        the government without one; omit rows the directory does not list)
//   blanksAreEvidence    optional; false when the directory's blanks mean "not filled in"
//                        rather than "no website" (the load's stale-blank rate shows it: the
//                        New York open-data sets run 37–46%, the others 1–13%). Its blank rows
//                        are then not sent.
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { adminClient, adminSecret, apiBase, option } from "./lib/admin.mjs";
import { politeFetcher } from "./lib/polite-request.mjs";
import { waitOutExport } from "./lib/retry.mjs";

const args = process.argv.slice(2);
const VALUED = new Set(["--bundle", "--api", "--secret-file", "--listings", "--type", "--pages"]);
const slug = args.find((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1] ?? ""));
if (!slug || !/^[a-z]{2}_[a-z0-9_]{2,40}$/.test(slug)) {
  process.stderr.write("usage: load-directory.mjs <state>_<name> [--bundle FILE] [--dry-run]\n");
  process.exit(2);
}
// Generic modules serve every state: <st>_county_listings, <st>_county_pages, <st>_wikipedia.
const countyListings = slug.endsWith("_county_listings");
const generic = countyListings
  ? "county_listings"
  : slug.endsWith("_county_pages")
    ? "county_pages"
    : slug.endsWith("_wikipedia")
      ? "wikipedia"
      : "";
const dir = await import(`./directories/${generic || slug}.mjs`);
if (generic) dir.configure(args, slug.slice(0, 2));
const sourceUrl = generic ? dir.sourceUrlFor(slug.slice(0, 2)) : dir.sourceUrl;
// One state's county listings arrive in several batches: each batch is its own file.
const listingsFile = option(args, "listings", "");
const fileStem = countyListings
  ? `${slug}-${basename(listingsFile).replace(/\.json$/, "")}`
  : (dir.fileStemFor?.(slug) ?? slug);
const { politeFetch } = politeFetcher();

async function get(url) {
  const res = await politeFetch(url, {
    headers: { Accept: "text/html,application/json,*/*" },
    timeoutMs: 30_000,
  });
  if (!res.ok) throw new Error(`GET ${url} → HTTP ${res.status}`);
  return res.text();
}

async function post(url, form) {
  const res = await politeFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    timeoutMs: 60_000,
  });
  if (!res.ok) throw new Error(`POST ${url} → HTTP ${res.status}`);
  return res.text();
}

const bundleFile = option(args, "bundle", undefined);
let bundle;
if (bundleFile) {
  bundle = readFileSync(bundleFile, "utf8");
} else {
  const pages = await dir.fetchPages(get, post);
  bundle = JSON.stringify({
    source_url: sourceUrl,
    fetched_at: new Date().toISOString(),
    pages,
  });
  const saved = join(tmpdir(), `${fileStem}-bundle.json`);
  writeFileSync(saved, bundle);
  process.stdout.write(`fetched ${pages.length} page(s); bundle saved to ${saved}\n`);
}
const parsed = dir
  .parse(JSON.parse(bundle).pages)
  .map((r) => ({ ...r, website: (r.website ?? "").trim() }))
  .filter((r) => r.website || dir.blanksAreEvidence !== false);
// A website listed for two or more governments (a county page shared by its townships) is no
// one's own site; the listing rule must not accept it for each of them.
const siteKey = (u) =>
  u
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "");
const perSite = new Map();
for (const r of parsed.filter((r) => r.website)) {
  perSite.set(siteKey(r.website), (perSite.get(siteKey(r.website)) ?? 0) + 1);
}
const rows = parsed.filter((r) => !r.website || perSite.get(siteKey(r.website)) === 1);
const blank = parsed.filter((r) => !r.website).length;
process.stdout.write(
  `parsed ${parsed.length} rows: ${parsed.length - blank} with a website ` +
    `(${parsed.length - rows.length} share a site and are skipped), ${blank} listed without one\n`,
);
if (args.includes("--dry-run")) {
  process.stdout.write(`${JSON.stringify(rows.slice(0, 5), null, 1)}\n`);
  process.exit(0);
}

const call = adminClient(args);
// The upload body is the bundle itself, byte for byte — gzipped when it would not fit the
// upload limit (a county-pages bundle holds every page read).
const gzip = Buffer.byteLength(bundle) > 15_000_000;
const body = gzip ? gzipSync(bundle) : bundle;
const qs = new URLSearchParams({
  source: `directory_${slug}`,
  source_url: sourceUrl,
  filename: `${fileStem}.json${gzip ? ".gz" : ""}`,
});
const uploadOnce = async () => {
  const upload = await fetch(`${apiBase(args)}/admin/sources/upload?${qs}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${adminSecret(args)}`,
      "Content-Type": gzip ? "application/gzip" : "application/json",
    },
    body,
  });
  const snap = await upload.json();
  if (!upload.ok) throw new Error(`upload → ${upload.status} ${JSON.stringify(snap)}`);
  return snap;
};
const snap = await waitOutExport("upload", uploadOnce);
process.stdout.write(
  `snapshot ${snap.snapshotId} duplicate=${snap.duplicate} bytes=${snap.bytes}\n`,
);

const totals = {};
const samples = [];
let contradicted = 0;
let statusChanged = 0;
for (let i = 0; i < rows.length; i += 500) {
  const r = await call("POST", "/admin/directories/load", {
    snapshot_id: snap.snapshotId,
    rows: rows.slice(i, i + 500),
  });
  for (const [k, v] of Object.entries(r.counts)) totals[k] = (totals[k] ?? 0) + v;
  contradicted += r.contradicted ?? 0;
  statusChanged += r.statusChanged ?? 0;
  samples.push(...r.samples);
}
process.stdout.write(`done ${JSON.stringify(totals)}\n`);
const listedBlank = (totals.absent ?? 0) + (totals.absent_duplicate ?? 0);
if (listedBlank > 0) {
  // How far this directory's blanks can be trusted: listed without a website, yet verified.
  process.stdout.write(
    `listed without a website: ${listedBlank} matched, ${contradicted} of them have a verified ` +
      `website (${((100 * contradicted) / listedBlank).toFixed(1)}%); ` +
      `${statusChanged} government status(es) changed\n`,
  );
}
for (const s of samples.slice(0, 25)) process.stdout.write(`  ${s.outcome}: ${s.row}\n`);
