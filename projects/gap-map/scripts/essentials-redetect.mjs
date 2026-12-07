#!/usr/bin/env node
// For categories whose every proposed page on a government's current website was rejected, re-reads
// the crawl's stored pages (R2; nothing is fetched from the site) and proposes the next-best page
// (POST /admin/essentials/redetect; core/src/essentials-redetect.ts). Proposals are `pending`: the
// next essentials-verify.mjs (or essentials-wave.mjs --round-passes 0) judges them.
//
//   node projects/gap-map/scripts/essentials-redetect.mjs --reason <slug> [--dry-run] [--limit 10]
//        [--max-calls N] [--api URL] [--secret-file PATH]
//
// Paged and resumable: a pair this reason found nothing more for is not read again, so rerunning it
// only picks up categories verify has since rejected. Use a new reason after a detector change.
// --dry-run writes nothing and prints the proposals it would make, one JSON line each.
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { withRetry } from "./lib/retry.mjs";
import "./lib/polite.mjs"; // re-runs this script with the egress proxy flag when one is configured

const args = process.argv.slice(2);
const reason = option(args, "reason", undefined);
if (!reason) {
  process.stderr.write("usage: essentials-redetect.mjs --reason <slug> [--dry-run]\n");
  process.exit(2);
}
const dryRun = args.includes("--dry-run");
const limit = Number(option(args, "limit", "10"));
const maxCalls = Number(option(args, "max-calls", "100000"));
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const total = { checked: 0, proposed: 0, exhausted: 0, no_pages: 0, calls: 0 };
for (let after = ""; total.calls < maxCalls; ) {
  // A dropped connection (ECONNRESET ended the first round-2 run after 816 pairs) is retried: a
  // call is idempotent, since a pair it wrote has a pending location or a flow run and is skipped.
  const r = await withRetry("redetect", () =>
    call("POST", "/admin/essentials/redetect", {
      reason,
      after_id: after,
      limit,
      dry_run: dryRun,
    }),
  );
  total.calls++;
  for (const k of ["checked", "proposed", "exhausted", "no_pages"]) total[k] += r[k];
  for (const p of r.proposals ?? []) process.stdout.write(`${JSON.stringify(p)}\n`);
  if (r.next === null) break;
  after = r.next;
}
process.stdout.write(`${JSON.stringify(total)}\n`);
