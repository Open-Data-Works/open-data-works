#!/usr/bin/env node
// Re-shape agenda items from their stored answers after a parser fix
// (tasks/odw-agenda-legistar-sections, tasks/odw-vendor-fixes-from-audit; civic-essentials skill,
// "Agenda items"). Pages through POST /admin/agenda-items/reshape, which re-parses each meeting's
// latest stored items answer from R2 with today's parser: no request to the platform, same
// snapshot. --platform legistar (the default) or civicclerk. Only meetings whose answer is
// final (read 14+ days after the meeting) are re-shaped; later ones are left to the loader's
// --pending re-read. Legistar roll calls are not touched (CivicClerk votes come in the same answer);
// rows the answer no longer lists are marked superseded, never deleted.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-reshape.mjs
//       [--apply] [--platform legistar|civicclerk] [--after-id 0] [--limit 25] [--max-pages N] [--max-minutes 110]
//       [--samples FILE] [--keep-dropped] [--kept-ids FILE]
//
// Without --apply it is a dry run: meetings and rows that would change. --samples FILE appends
// every sample row the pages return (JSON lines), for hand checks. --keep-dropped is the no-drop
// mode: rows the new parse no longer lists stay live, only the rest is written; --kept-ids FILE
// appends their ids (meeting and item id, no text) as JSON lines for a later judgement. A run stopped by --max-minutes
// prints nextAfterId: pass it back as --after-id to resume.
import { appendFileSync } from "node:fs";
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { MAX_RESHAPE_PAGE, isReshapePlatform, RESHAPE_PLATFORMS } from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const platform = option(args, "platform", "legistar");
if (!isReshapePlatform(platform)) {
  process.stderr.write(`--platform must be one of ${RESHAPE_PLATFORMS.join(", ")}\n`);
  process.exit(2);
}
let afterId = Number(option(args, "after-id", "0"));
const limit = Number(option(args, "limit", String(MAX_RESHAPE_PAGE)));
const maxPages = Number(option(args, "max-pages", "1000000"));
const maxMinutes = Number(option(args, "max-minutes", "110"));
const samplesFile = option(args, "samples", undefined);
const keepDropped = args.includes("--keep-dropped");
const keptIdsFile = option(args, "kept-ids", undefined);
if (![afterId, limit, maxPages, maxMinutes].every((n) => Number.isInteger(n) && n >= 0)) {
  process.stderr.write("--after-id, --limit, --max-pages and --max-minutes must be integers ≥ 0\n");
  process.exit(2);
}
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const deadline = Date.now() + maxMinutes * 60_000;
// An api that has not been redeployed ignores keep_dropped and would drop rows on --apply: probe
// once with a dry run and stop unless it answers with the no-drop fields.
if (keepDropped) {
  const probe = await call("POST", "/admin/agenda-items/reshape", {
    platform,
    after_id: afterId,
    limit: 1,
    dry_run: true,
    keep_dropped: true,
  });
  if (!Array.isArray(probe.keptIds) || typeof probe.rowsKept !== "number") {
    process.stderr.write(
      "the api does not know keep_dropped yet (deploy first); nothing was written\n",
    );
    process.exit(1);
  }
}

const totals = {
  pages: 0,
  scanned: 0,
  notFinal: 0,
  unreadable: 0,
  meetingsChanged: 0,
  rowsChanged: 0,
  rowsDropped: 0,
  rowsKept: 0,
  rowsListed: 0,
};
for (let page = 0; page < maxPages && afterId !== null; page++) {
  if (Date.now() > deadline) break;
  const out = await withRetry(`reshape page after ${afterId}`, () =>
    call("POST", "/admin/agenda-items/reshape", {
      platform,
      after_id: afterId,
      limit,
      dry_run: !apply,
      keep_dropped: keepDropped,
    }),
  );
  totals.pages++;
  for (const k of Object.keys(totals)) if (k !== "pages") totals[k] += out[k];
  if (samplesFile) {
    for (const s of out.samples) appendFileSync(samplesFile, `${JSON.stringify(s)}\n`);
  }
  if (keptIdsFile) {
    for (const k of out.keptIds) appendFileSync(keptIdsFile, `${JSON.stringify(k)}\n`);
  }
  if (page % 10 === 0) {
    process.stderr.write(`page ${page + 1} after_id ${afterId}: ${JSON.stringify(totals)}\n`);
  }
  afterId = out.nextAfterId;
}
process.stdout.write(
  `${JSON.stringify({ apply, platform, keepDropped, ...totals, nextAfterId: afterId }, null, 2)}\n`,
);
