#!/usr/bin/env node
// Keeps layer 2 honest after lane A withdraws or replaces websites (POST /admin/essentials/stale):
// government_essentials rows keyed to a website that is no longer the government's current one are
// set `stale` (kept with their candidate and location, logged as flow `essentials_stale`, counted
// nowhere); stale rows whose website is current again are re-derived. A replaced website is
// crawled by the normal first-crawl queue. Idempotent; essentials-wave.mjs runs it first.
//
//   node projects/gap-map/scripts/essentials-stale.mjs --reason <slug> [--limit 200]
//       [--api URL] [--secret-file PATH]
//
// Prints one totals line: {stale_governments, stale_cells, stale_found, restored_governments, calls}.
import { adminClient, option } from "./lib/admin.mjs";
import { startHeartbeat } from "./lib/retry.mjs";
import "./lib/polite.mjs"; // re-runs this script with the egress proxy flag when one is configured

const args = process.argv.slice(2);
const reason = option(args, "reason", undefined);
const limit = Number(option(args, "limit", "200"));
if (!reason) {
  process.stderr.write("usage: essentials-stale.mjs --reason <slug> [--limit 200]\n");
  process.exit(2);
}
const MAX_CALLS = 500; // 200 governments each: a runaway guard
const heartbeat = startHeartbeat(() => ({ inflight: [] }));
const call = adminClient(args, { timeoutMs: 120_000 });
const total = { stale_governments: 0, stale_cells: 0, stale_found: 0, restored_governments: 0 };
let calls = 0;
for (; calls < MAX_CALLS; ) {
  const r = await call("POST", "/admin/essentials/stale", { reason, limit });
  calls++;
  for (const k of Object.keys(total)) total[k] += r[k] ?? 0;
  heartbeat.notify();
  if (!r.more) break;
}
heartbeat.stop();
process.stdout.write(`${JSON.stringify({ ...total, calls })}\n`);
