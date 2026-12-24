#!/usr/bin/env node
// Every day: keep the meetings read from governments' own websites
// current (core/src/meetings-reread.ts). Three steps, each safe to repeat:
//   1. send the pages not read for three weeks back to verification, those of the governments whose
//      latest meeting is oldest first: the cron fetches them, politely;
//   2. read the new copies of the pages sent before: new and changed meetings are stored,
//      the ones still listed move to the new copy;
//   3. check the links of the meetings that are new (meetings-link-sweep.mjs --urls): a meeting
//      shows only once its links answered.
// A missed day does no harm: what is due waits for the next run.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-page-reread.mjs
//       [--dry-run] [--concurrency 40] [--api URL] [--secret-file PATH]
//
// Takes the run marker (exit 3: another run has it; run it again later).
// --dry-run says what is due and writes nothing. No page is fetched here, only the new links.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_PAGE_EXTRACT_BATCH,
  MAX_REQUEUE_LOCATIONS,
  REREAD_REASON,
} from "../core/dist/index.js";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";

logUncaught();
const args = process.argv.slice(2);
const admin = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const call = (method, path, body) =>
  withRetry(`${method} ${path}`, () => admin(method, path, body));
const chunks = (xs, n) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

const dryRun = args.includes("--dry-run");
// For the whole run: two link sweeps at once would each keep their own pace with the same website.
if (!dryRun) await holdRunMarker(args);
const due = await call("GET", "/admin/meetings/reread");
const report = { due: due.due, toSend: due.send.length, toRead: due.read.length };
if (dryRun) {
  process.stdout.write(`dry run ${JSON.stringify(report)}\n`);
} else {
  // Sent first: a run that stops while checking links has still asked for the pages.
  Object.assign(report, { new: 0, empty: 0, links: 0 });
  let sent = 0;
  for (const ids of chunks(due.send, MAX_REQUEUE_LOCATIONS)) {
    const r = await call("POST", "/admin/essentials/requeue", {
      reason: REREAD_REASON,
      location_ids: ids,
    });
    sent += r.requeued;
  }
  const links = new Set();
  for (const ids of chunks(due.read, MAX_PAGE_EXTRACT_BATCH)) {
    const r = await call("POST", "/admin/meetings/extract", {
      location_ids: ids,
      limit: MAX_PAGE_EXTRACT_BATCH,
    });
    report.new += r.inserted;
    report.empty += r.byOutcome.no_meetings + r.byOutcome.no_evidence;
    for (const l of r.locations) for (const u of l.new_links ?? []) links.add(u);
  }
  report.links = links.size;
  let status = 0;
  if (links.size > 0) {
    const dir = mkdtempSync(join(tmpdir(), "meetings-reread-"));
    try {
      writeFileSync(join(dir, "urls.json"), JSON.stringify([...links]));
      const passed = ["api", "secret-file"].flatMap((n) => {
        const v = option(args, n, undefined);
        return v ? [`--${n}`, v] : [];
      });
      const sweep = join(dirname(fileURLToPath(import.meta.url)), "meetings-link-sweep.mjs");
      const concurrency = option(args, "concurrency", "40");
      status =
        spawnSync(
          process.execPath,
          [sweep, "--urls", join(dir, "urls.json"), "--concurrency", concurrency, ...passed],
          { stdio: "inherit" },
        ).status ?? 1;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  process.stdout.write(
    `done ${JSON.stringify({ ...report, sent, linkSweep: status === 0 ? "ok" : `exit ${status}` })}\n`,
  );
  process.exitCode = status;
}
