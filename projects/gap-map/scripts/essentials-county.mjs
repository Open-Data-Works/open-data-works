#!/usr/bin/env node
// Proposes a county's confirmed elections office page for the towns in it whose own website, read
// in full, offers no elections page, in states where counties run elections
// (POST /admin/essentials/county-elections; core/src/essentials-county.ts). No fetch here: the
// proposals are `pending`, and the next essentials-verify.mjs judges them like any location.
//
//   node projects/gap-map/scripts/essentials-county.mjs --reason <slug> [--api URL] [--secret-file PATH]
//
// Idempotent and paged: rerun it after a crawl or verify pass to pick up new towns and counties.
import { adminClient, option } from "./lib/admin.mjs";
import "./lib/polite.mjs"; // re-runs this script with the egress proxy flag when one is configured

const args = process.argv.slice(2);
const reason = option(args, "reason", undefined);
if (!reason) {
  process.stderr.write("usage: essentials-county.mjs --reason <slug>\n");
  process.exit(2);
}
const call = adminClient(args);
const total = { proposed: 0, skipped: 0 };
for (let after = ""; ; ) {
  const r = await call("POST", "/admin/essentials/county-elections", { reason, after_id: after });
  total.proposed += r.proposed;
  total.skipped += r.skipped;
  if (r.next === null) break;
  after = r.next;
}
process.stdout.write(`${JSON.stringify(total)}\n`);
