#!/usr/bin/env node
// Prints the directory's health from GET /admin/status: coverage toward the Goal 1 milestones,
// the verification queue, the last day's checks by outcome and method, and the sources on file.
//
//   node projects/gap-map/scripts/status.mjs [--json] [--api URL] [--secret-file PATH]
import { adminClient } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const s = await adminClient(args)("GET", "/admin/status");
if (args.includes("--json")) {
  process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
  process.exit(0);
}
const out = [`directory status at ${s.at}`, "", "websites found (active governments):"];
const line = (c, n, pct, popPct) =>
  `  ${c.gov_type.padEnd(10)} ${String(n).padStart(6)} / ${String(c.governments).padEnd(6)}` +
  ` ${String(pct).padStart(5)}% by count  ${String(popPct).padStart(5)}% by population`;
for (const c of s.coverage)
  out.push(
    line(c, c.found, c.pct, c.pop_pct) +
      // Websites no path can load, accepted on research evidence alone (website-verify.ts).
      (c.found_on_evidence ? `   of which ${c.found_on_evidence} on evidence only` : ""),
  );
// The milestones track resolved: a website found, or confirmed by two sources to have none.
// (Fields absent until the api with website absences is deployed.)
if (s.coverage[0]?.resolved !== undefined) {
  out.push("", "resolved (found + confirmed no website) — the milestone measure:");
  for (const c of s.coverage) {
    out.push(
      `${line(c, c.resolved, c.resolved_pct, c.resolved_pop_pct)}` +
        `   no website: ${c.confirmed_none} confirmed, ${c.none_found} one source`,
    );
  }
}
out.push(
  "",
  `queue: ${s.queue.pending} pending, ${s.queue.checking} checking; last check ${s.queue.last_check_at ?? "none in 24h"}`,
  "",
  "checks (status / method):",
);
for (const a of s.activity) {
  out.push(
    `  ${a.window.padEnd(14)} ${a.status.padEnd(13)} ${String(a.method).padEnd(10)} ${a.checks}`,
  );
}
const w = s.withdrawals;
if (w) {
  out.push(
    "",
    `websites withdrawn by a rule today: ${w.today} of at most ${w.cap}` +
      (w.held
        ? `; HELD FOR REVIEW: ${w.held}, most for ${w.held_top_reason} (${w.held_top_count}) - ops query 14-websites-held`
        : "; none held for review"),
  );
}
out.push("", "sources:");
for (const src of s.sources) {
  out.push(
    `  ${src.source.padEnd(12)} ${src.snapshots} snapshot(s), latest ${src.latest_at}, ${src.latest_rows ?? "?"} rows`,
  );
}
process.stdout.write(`${out.join("\n")}\n`);
