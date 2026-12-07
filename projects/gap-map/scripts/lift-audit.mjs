#!/usr/bin/env node
// Undoes wrong audit verdicts (POST /admin/websites/lift-audit): each listed candidate that an
// audit rejected (reject.mjs) goes back to `pending` with the reason `lifted:<slug>`, together
// with any candidate the audit rejected only as its copy (`audit:same_site_as:<id>`), and every
// step is logged in flow_runs (status `audit_lifted`). Websites are not touched: verification
// judges the lifted candidates again by the rules, and only an accepted one becomes a website.
// With --verify, the lifted candidates are checked right away (POST /admin/websites/verify);
// otherwise the cron checks those of governments without a website within minutes.
//
//   node projects/gap-map/scripts/lift-audit.mjs IDS_FILE --reason <slug> [--verify] [--api URL] [--secret-file PATH]
//
// IDS_FILE holds candidate ids separated by commas, spaces or newlines.
import { readFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";

/** Candidates per /admin/websites/verify call: well inside MAX_VERIFY_BATCH and a Worker's time. */
const VERIFY_CHUNK = 10;

const args = process.argv.slice(2);
const file = args[0];
const reason = option(args, "reason", undefined);
if (!file || !reason) {
  process.stderr.write("usage: lift-audit.mjs IDS_FILE --reason <slug> [--verify]\n");
  process.exit(2);
}
const ids = readFileSync(file, "utf8")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map(Number);
const call = adminClient(args);
const total = { lifted: 0, copiesLifted: 0, liftedIds: [], skipped: [] };
for (let i = 0; i < ids.length; i += 200) {
  const s = await call("POST", "/admin/websites/lift-audit", {
    candidate_ids: ids.slice(i, i + 200),
    reason,
  });
  total.lifted += s.lifted;
  total.copiesLifted += s.copiesLifted;
  total.liftedIds.push(...s.liftedIds);
  total.skipped.push(...s.skipped);
}
if (args.includes("--verify")) {
  total.verify = { checked: 0, verdicts: {}, websitesFound: 0 };
  for (let i = 0; i < total.liftedIds.length; i += VERIFY_CHUNK) {
    const v = await call("POST", "/admin/websites/verify", {
      candidate_ids: total.liftedIds.slice(i, i + VERIFY_CHUNK),
      limit: VERIFY_CHUNK,
    });
    total.verify.checked += v.checked;
    total.verify.websitesFound += v.websitesFound;
    for (const [k, n] of Object.entries(v.verdicts))
      total.verify.verdicts[k] = (total.verify.verdicts[k] ?? 0) + n;
  }
}
process.stdout.write(`${JSON.stringify(total)}\n`);
