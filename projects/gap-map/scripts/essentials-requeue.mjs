#!/usr/bin/env node
// Re-judges or overrules essentials locations after a rule change or an audit
// (POST /admin/essentials/requeue | /reject), logged in flow_runs. Never edit verdicts with SQL.
//
//   node projects/gap-map/scripts/essentials-requeue.mjs IDS_FILE --reason <slug>
//       [--reject] [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/essentials-requeue.mjs --rejudge-walled --reason <slug> [--dry-run]
//       (one-time: confirm locations stuck unreadable behind a vendor wall, see checkPage; no fetch)
//   node projects/gap-map/scripts/essentials-requeue.mjs --list-held [--out held.json]
//       (read-only: locations the wrong-government guard held, GET /admin/essentials/held)
//   node projects/gap-map/scripts/essentials-requeue.mjs --list-owner-portals [--ids-out ids.txt]
//       (read-only: links on a town's page that are its county's own portal; then --reject the ids)
//   node projects/gap-map/scripts/essentials-requeue.mjs IDS_FILE --reason <slug> --release
//       (a person read each held page and found it the government's own: confirm it)
//
// Default: each location goes back to `pending` so the next essentials-verify.mjs re-judges it
// (flow `essentials_requeue`). With --reject an audit found it wrong: it becomes `rejected` and
// stops counting (flow `essentials_reject`). With --release a location the wrong-government guard
// held (unreadable, other_government) is confirmed and never held again (flow `essentials_review`);
// reject the held pages that really are another government's with --reject. IDS_FILE holds location ids separated by commas,
// spaces or newlines; at most 200 per call (the script batches). With --dry-run nothing is sent: it
// names the ids and what it would do.
import { readFileSync, writeFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";
import "./lib/polite.mjs"; // re-runs this script with the egress proxy flag when one is configured

const args = process.argv.slice(2);
if (args.includes("--list-held")) {
  // Read-only: every held location, all pages.
  const call = adminClient(args);
  const items = [];
  for (let after = 0; ; ) {
    const r = await call("GET", `/admin/essentials/held?after_id=${after}&limit=200`);
    items.push(...r.items);
    if (r.next === null) break;
    after = r.next;
  }
  const out = option(args, "out", undefined);
  if (out) writeFileSync(out, JSON.stringify(items, null, 1));
  else for (const i of items) process.stdout.write(`${JSON.stringify(i)}\n`);
  process.stderr.write(`${items.length} held\n`);
  process.exit(0);
}
if (args.includes("--list-owner-portals")) {
  const call = adminClient(args);
  const found = [];
  for (let after = ""; after !== null; ) {
    const r = await call("GET", `/admin/essentials/owner-portals?after=${after}`);
    found.push(...r.locations);
    after = r.next;
  }
  const idsOut = option(args, "ids-out", undefined);
  if (idsOut) writeFileSync(idsOut, found.map((l) => `${l.id}\n`).join(""));
  for (const l of found) process.stdout.write(`${JSON.stringify(l)}\n`);
  process.stderr.write(`${found.length} found\n`);
  process.exit(0);
}
const rejudgeWalled = args.includes("--rejudge-walled");
const file = rejudgeWalled ? "-" : args[0];
const reason = option(args, "reason", undefined);
const reject = args.includes("--reject");
const release = args.includes("--release");
if (rejudgeWalled && reason) {
  // Confirm locations stuck unreadable behind a vendor's wall by our stored page that links to them
  // (no fetch). --dry-run only counts.
  const call = adminClient(args);
  const total = { confirmed: 0, skipped: 0 };
  for (let after = 0; ; ) {
    const r = await call("POST", "/admin/essentials/rejudge-walled", {
      reason,
      after_id: after,
      dry_run: args.includes("--dry-run"),
    });
    total.confirmed += r.confirmed;
    total.skipped += r.skipped;
    if (r.next === null) break;
    after = r.next;
  }
  process.stdout.write(`${JSON.stringify(total)}\n`);
  process.exit(0);
}
if (!file || !reason || (reject && release)) {
  process.stderr.write(
    "usage: essentials-requeue.mjs IDS_FILE --reason <slug> [--reject | --release] [--dry-run]\n",
  );
  process.exit(2);
}
const ids = readFileSync(file, "utf8")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map(Number);
const bad = ids.filter((id) => !Number.isSafeInteger(id) || id <= 0);
if (ids.length === 0 || bad.length > 0) {
  process.stderr.write(`${file} must hold location ids only, at least one; nothing was sent\n`);
  process.exit(2);
}
if (args.includes("--dry-run")) {
  const does = reject ? "reject" : release ? "release" : "requeue";
  process.stdout.write(`dry run, nothing sent: would ${does} ${ids.length}: ${ids.join(" ")}\n`);
  process.exit(0);
}
const call = adminClient(args);
const total = {};
for (let i = 0; i < ids.length; i += 200) {
  const route = reject ? "reject" : release ? "release" : "requeue";
  const r = await call("POST", `/admin/essentials/${route}`, {
    reason,
    location_ids: ids.slice(i, i + 200),
  });
  for (const [k, v] of Object.entries(r)) total[k] = (total[k] ?? 0) + v;
}
process.stdout.write(`${JSON.stringify(total)}\n`);
