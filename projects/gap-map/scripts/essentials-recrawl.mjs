#!/usr/bin/env node
// Puts already-crawled websites back in the crawl queue after a crawl-scope or crawler fix
// (POST /admin/essentials/recrawl), logged in flow_runs (flow `essentials_recrawl`). Their earlier
// crawl absences are superseded: kept, renamed `crawl_superseded:<id>`, no longer counted.
//
//   node projects/gap-map/scripts/essentials-recrawl.mjs IDS_FILE --reason <slug>
//       [--api URL] [--secret-file PATH]
//   then: node projects/gap-map/scripts/essentials-crawl.mjs --recrawl --limit 200
//   then: verify (essentials-verify.mjs, or essentials-wave.mjs --round-passes 0)
//
// IDS_FILE holds government ids separated by commas, spaces or newlines; at most 200 per call
// (the script batches). Re-sending ids whose re-crawl is still open changes nothing.
import { readFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import "./lib/polite.mjs"; // re-runs this script with the egress proxy flag when one is configured

const args = process.argv.slice(2);
const file = args[0];
const reason = option(args, "reason", undefined);
if (!file || file.startsWith("--") || !reason) {
  process.stderr.write("usage: essentials-recrawl.mjs IDS_FILE --reason <slug>\n");
  process.exit(2);
}
const ids = [
  ...new Set(
    readFileSync(file, "utf8")
      .split(/[\s,]+/)
      .filter(Boolean),
  ),
];
const call = adminClient(args);
const total = {};
for (let i = 0; i < ids.length; i += 200) {
  const r = await call("POST", "/admin/essentials/recrawl", {
    reason,
    government_ids: ids.slice(i, i + 200),
  });
  for (const [k, v] of Object.entries(r)) total[k] = (total[k] ?? 0) + v;
}
process.stdout.write(`${JSON.stringify(total)}\n`);
