#!/usr/bin/env node
// Self-hosted meetings extractor (ADR 0026, Trial B): for one state, read every confirmed own-site
// meetings page that layer-2 verification already stored in R2 into page_meeting_extractions
// (unpublished). The api does the work (POST /admin/meetings/extract); this script only pages
// through it. No site is fetched.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-extract.mjs --state CO
//       [--dry-run] [--batch 10] [--out FILE] [--api URL] [--secret-file PATH]
//
// --dry-run extracts and reports without writing (no snapshot, rows or flow run). --out writes the
// per-location results (with the rows, on a dry run) as JSON for hand checks.
import { writeFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";

logUncaught();
const args = process.argv.slice(2);
const state = option(args, "state", "")?.toUpperCase();
const batch = Number(option(args, "batch", "10"));
const out = option(args, "out", undefined);
const dryRun = args.includes("--dry-run");
if (!/^[A-Z]{2}$/.test(state)) {
  process.stderr.write("--state must be a two-letter USPS code\n");
  process.exit(2);
}
if (!Number.isInteger(batch) || batch < 1) {
  process.stderr.write("--batch must be a positive integer\n");
  process.exit(2);
}
const admin = adminClient(args);
const api = (body) =>
  withRetry("POST /admin/meetings/extract", () => admin("POST", "/admin/meetings/extract", body));

const totals = {
  scanned: 0,
  platform: 0,
  bySubpages: 0,
  extracted: 0,
  no_meetings: 0,
  no_evidence: 0,
  rows: 0,
  inserted: 0,
};
const locations = [];
let afterId = 0;
while (afterId !== null) {
  const r = await api({ state, after_id: afterId, limit: batch, dry_run: dryRun });
  totals.scanned += r.scanned;
  totals.platform += r.platform;
  totals.bySubpages += r.bySubpages ?? 0;
  for (const [k, n] of Object.entries(r.byOutcome)) totals[k] += n;
  totals.rows += r.rows;
  totals.inserted += r.inserted;
  locations.push(...r.locations);
  afterId = r.nextAfterId;
  process.stdout.write(`after ${afterId ?? "end"} ${JSON.stringify(totals)}\n`);
}
if (out) writeFileSync(out, JSON.stringify({ state, dryRun, totals, locations }, null, 1));
process.stdout.write(`done ${JSON.stringify({ state, dryRun, ...totals })}\n`);
