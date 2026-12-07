#!/usr/bin/env node
// Sends accepted website candidates back to be checked again (POST /admin/websites/requeue):
// after a rule change, or when their acceptance turns out to rest on bad evidence. Each goes
// to `pending`, the website it gave is withdrawn until a check accepts it again (the
// government's best other accepted candidate stands in meanwhile, status `promoted`), and every
// step is logged in flow_runs (status `requeued`).
//
//   node projects/gap-map/scripts/requeue.mjs IDS_FILE --reason <slug> [--api URL] [--secret-file PATH]
//
// IDS_FILE holds candidate ids separated by commas, spaces or newlines.
import { readFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const file = args[0];
const reason = option(args, "reason", undefined);
if (!file || !reason) {
  process.stderr.write("usage: requeue.mjs IDS_FILE --reason <slug>\n");
  process.exit(2);
}
const ids = readFileSync(file, "utf8")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map(Number);
const call = adminClient(args);
const total = {
  requeued: 0,
  websitesWithdrawn: 0,
  websitesPromoted: 0,
  alternatesRechecked: 0,
  skipped: [],
};
for (let i = 0; i < ids.length; i += 200) {
  const s = await call("POST", "/admin/websites/requeue", {
    candidate_ids: ids.slice(i, i + 200),
    reason,
  });
  total.requeued += s.requeued;
  total.websitesWithdrawn += s.websitesWithdrawn;
  total.websitesPromoted += s.websitesPromoted ?? 0;
  total.alternatesRechecked += s.alternatesRechecked ?? 0;
  total.skipped.push(...s.skipped);
}
process.stdout.write(`${JSON.stringify(total)}\n`);
