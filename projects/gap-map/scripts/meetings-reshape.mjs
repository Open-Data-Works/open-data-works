#!/usr/bin/env node
// Re-shape meetings' body and title from their stored listing answers after a parser fix
// (tasks/odw-vendor-fixes-from-audit; civic-essentials skill, "Meetings index"). Pages through
// POST /admin/meetings/reshape, which re-parses the stored answer each meeting row was written
// from (meetings.snapshot_id) with today's parser: no request to the platform, same snapshot. Only
// body and title are written; a row a load changed meanwhile is left alone.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-reshape.mjs
//       --platform civicclerk|escribe|legistar|agendacenter [--apply] [--after-id 0]
//       [--limit 200] [--max-pages N] [--max-minutes 110] [--samples FILE]
//
// Without --apply it is a dry run: meetings that would change, and sample rows. --samples FILE
// appends every sample row the pages return (JSON lines), for hand checks. A run stopped by
// --max-minutes or --max-pages prints nextAfterId: pass it back as --after-id to resume.
import { appendFileSync } from "node:fs";
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import {
  MAX_MEETING_RESHAPE_PAGE,
  MEETING_PLATFORMS,
  isMeetingPlatform,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const platform = option(args, "platform", undefined);
let afterId = Number(option(args, "after-id", "0"));
const limit = Number(option(args, "limit", String(MAX_MEETING_RESHAPE_PAGE)));
const maxPages = Number(option(args, "max-pages", "1000000"));
const maxMinutes = Number(option(args, "max-minutes", "110"));
const samplesFile = option(args, "samples", undefined);
if (!isMeetingPlatform(platform)) {
  process.stderr.write(`--platform must be one of ${MEETING_PLATFORMS.join(", ")}\n`);
  process.exit(2);
}
if (![afterId, limit, maxPages, maxMinutes].every((n) => Number.isInteger(n) && n >= 0)) {
  process.stderr.write("--after-id, --limit, --max-pages and --max-minutes must be integers ≥ 0\n");
  process.exit(2);
}
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const deadline = Date.now() + maxMinutes * 60_000;

const totals = {
  pages: 0,
  scanned: 0,
  unreadable: 0,
  changed: 0,
  bodyChanged: 0,
  titleChanged: 0,
  written: 0,
};
for (let page = 0; page < maxPages && afterId !== null; page++) {
  if (Date.now() > deadline) break;
  const out = await withRetry(`reshape page after ${afterId}`, () =>
    call("POST", "/admin/meetings/reshape", {
      platform,
      after_id: afterId,
      limit,
      dry_run: !apply,
    }),
  );
  totals.pages++;
  for (const k of Object.keys(totals)) if (k !== "pages") totals[k] += out[k];
  if (samplesFile) {
    for (const s of out.samples) appendFileSync(samplesFile, `${JSON.stringify(s)}\n`);
  }
  if (page % 10 === 0) {
    process.stderr.write(`page ${page + 1} after_id ${afterId}: ${JSON.stringify(totals)}\n`);
  }
  afterId = out.nextAfterId;
}
process.stdout.write(
  `${JSON.stringify({ apply, platform, ...totals, nextAfterId: afterId }, null, 2)}\n`,
);
