#!/usr/bin/env node
// Records an audit verdict (POST /admin/websites/reject): the candidates are not their
// governments' websites — a person or a stronger model read the page and found a contact card,
// another government's page (the township's for a village, a same-named place in another
// county), a county homepage or a catch-all shell. Each goes to `rejected` with the reason
// `audit:<slug>`, the website it gave is withdrawn, and every step is logged in flow_runs
// (status `audit_rejected`). No later check overturns it, and a new candidate on the same site
// is rejected with it. Other candidates of the government are untouched, except that a withdrawn
// website goes to the best remaining accepted candidate (status `promoted`). To re-run accepted
// candidates under new rules instead, use requeue.mjs.
//
// The website a government shows is the candidate's final URL, not its `url`: a vendor origin
// (*.civicplus.com, *.wpenginepowered.com) shown as the website is usually the real domain's
// candidate. Read each candidate's own url first (ops 09-unit); rejecting the real domain's
// candidate condemns that site for the government (ops-admin skill, 2026-11-30).
//
// --host-only: the audit condemns only each candidate's exact host, www. and the bare host apart
// (reason `audit_scope:host`). For a www. host that serves another site than the bare one
// (Shortsville NY, 2026-12-05: www. a bakery, the bare host the village). Without it the audit
// condemns every spelling of the site, as a hijacked domain serves the same page at all of them.
//
//   node projects/gap-map/scripts/reject.mjs IDS_FILE --reason <slug> [--host-only] [--api URL] [--secret-file PATH]
//
// IDS_FILE holds candidate ids separated by commas, spaces or newlines.
import { readFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const file = args[0];
const reason = option(args, "reason", undefined);
const hostOnly = args.includes("--host-only");
if (!file || !reason) {
  process.stderr.write("usage: reject.mjs IDS_FILE --reason <slug>\n");
  process.exit(2);
}
const ids = readFileSync(file, "utf8")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map(Number);
const call = adminClient(args);
const total = {
  rejected: 0,
  websitesWithdrawn: 0,
  websitesPromoted: 0,
  alternatesRechecked: 0,
  skipped: [],
};
for (let i = 0; i < ids.length; i += 200) {
  const s = await call("POST", "/admin/websites/reject", {
    candidate_ids: ids.slice(i, i + 200),
    reason,
    ...(hostOnly ? { scope: "host" } : {}),
  });
  total.rejected += s.rejected;
  total.websitesWithdrawn += s.websitesWithdrawn;
  total.websitesPromoted += s.websitesPromoted ?? 0;
  total.alternatesRechecked += s.alternatesRechecked ?? 0;
  total.skipped.push(...s.skipped);
}
process.stdout.write(`${JSON.stringify(total)}\n`);
