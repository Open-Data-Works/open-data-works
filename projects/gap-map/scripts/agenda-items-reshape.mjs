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
//       [--samples FILE] [--keep-dropped] [--kept-ids FILE] [--gate FILE] [--seed 20261222]
//       [--ids FILE]
//
// Without --apply it is a dry run: meetings and rows that would change, and the sections lost,
// moved and gained per tenant. THE GATE (core/src/reshape-gate.ts): --gate FILE on a dry run of
// every meeting writes every row whose section changes and a seeded sample of each kind (lost,
// moved, gained, dropped, listed), spread over the tenants. Read each sampled row in its stored answer (GET
// /admin/agenda-items/snapshot/:id) and set its verdict to "right" or "wrong". --apply needs that
// file: it posts it to POST /admin/agenda-items/reshape/gate, which refuses it unless each kind is
// right often enough, and names the stored gate on every write; the api writes no meeting whose
// changes are not the gate's, row by row. The script also dry-runs each page first and stops
// there. The file holds section text: keep it out of git. --samples FILE appends
// every sample row the pages return (JSON lines), for hand checks. --keep-dropped is the no-drop
// mode: rows the new parse no longer lists stay live, only the rest is written; --kept-ids FILE
// appends their ids (meeting and item id, no text) as JSON lines for a later judgement. A run stopped by --max-minutes
// prints nextAfterId: pass it back as --after-id to resume. --ids FILE limits a run to the meetings it
// names (one id a line): no other is read or written, and --apply needs the same list as its gate.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import {
  MAX_RESHAPE_PAGE,
  RESHAPE_PLATFORMS,
  isReshapePlatform,
  changesOutsideGate,
  reshapeGateOf,
  reshapeGateProblem,
  reshapeIds,
  MAX_RESHAPE_IDS,
  sectionMovesOf,
} from "../core/dist/index.js";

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
const gateFile = option(args, "gate", undefined);
const seed = Number(option(args, "seed", "20261222"));
if (!Number.isInteger(seed)) {
  process.stderr.write("--seed must be an integer\n");
  process.exit(2);
}
const idsFile = option(args, "ids", undefined);
let meetingIds = null;
// "--ids=FILE" must not pass for a run with no list.
if (idsFile !== undefined || args.some((a) => a.startsWith("--ids"))) {
  let words = [];
  try {
    words = readFileSync(idsFile, "utf8").split(/\s+/).filter(Boolean);
  } catch (err) {
    process.stderr.write(`cannot read --ids ${idsFile}: ${err.message}\n`);
    process.exit(2);
  }
  meetingIds = reshapeIds(words.map((w) => (/^\d+$/.test(w) ? Number(w) : NaN)));
  if (!meetingIds) {
    process.stderr.write(`--ids needs a file of 1 to ${MAX_RESHAPE_IDS} meeting ids, one a line\n`);
    process.exit(2);
  }
}
let gate = null;
if (apply) {
  let problem = "--apply needs --gate FILE: a dry run's sampled section changes, read and judged";
  if (gateFile) {
    try {
      gate = JSON.parse(readFileSync(gateFile, "utf8"));
      problem = reshapeGateProblem(gate, { platform, keepDropped, meetingIds });
    } catch (err) {
      problem = `cannot read ${gateFile}: ${err.message}`;
    }
  }
  if (problem) {
    process.stderr.write(`${problem}; nothing was written\n`);
    process.exit(2);
  }
} else if (gateFile && existsSync(gateFile)) {
  // It may hold verdicts someone read for.
  process.stderr.write(`${gateFile} exists: name a new gate file\n`);
  process.exit(2);
}
const firstAfterId = afterId;
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
await holdRunMarker(args);
const deadline = Date.now() + maxMinutes * 60_000;
// An api that has not been redeployed ignores keep_dropped (and would drop rows on --apply) or
// reports no section changes: probe once with a dry run and stop unless it answers with the fields.
{
  const probe = await call("POST", "/admin/agenda-items/reshape", {
    platform,
    after_id: afterId,
    limit: 1,
    dry_run: true,
    keep_dropped: keepDropped,
    ...(meetingIds ? { meeting_ids: meetingIds } : {}),
  });
  if (![probe.keptIds, probe.sectionChanges].every(Array.isArray)) {
    process.stderr.write(
      "the api does not report kept rows or section changes yet (deploy first); nothing was written\n",
    );
    process.exit(1);
  }
  // One that ignores meeting_ids would go through the whole platform.
  if (meetingIds && probe.limitedTo !== meetingIds.length) {
    process.stderr.write(
      "the api does not limit a reshape to --ids yet (deploy first); nothing was written\n",
    );
    process.exit(1);
  }
}
let gateId;
if (apply) {
  const stored = await call("POST", "/admin/agenda-items/reshape/gate", {
    platform,
    keep_dropped: keepDropped,
    ...(meetingIds ? { meeting_ids: meetingIds } : {}),
    gate,
  });
  gateId = stored.gate_id;
  process.stderr.write(`gate ${gateId}\n`);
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
const changes = [];
let stopped = null;
const reshapePage = (dryRun) =>
  withRetry(`reshape page after ${afterId}`, () =>
    call("POST", "/admin/agenda-items/reshape", {
      platform,
      after_id: afterId,
      limit,
      dry_run: dryRun,
      keep_dropped: keepDropped,
      ...(meetingIds ? { meeting_ids: meetingIds } : {}),
      ...(dryRun ? {} : { gate_id: gateId }),
    }),
  );
for (let page = 0; page < maxPages && afterId !== null; page++) {
  if (Date.now() > deadline) break;
  let out = await reshapePage(true);
  if (meetingIds && out.limitedTo !== meetingIds.length) {
    stopped = "the api stopped limiting the reshape to --ids (another version answered)";
    break;
  }
  if (apply && (out.meetingsChanged > 0 || out.rowsDropped > 0)) {
    const dry = out;
    const unknown = changesOutsideGate(gate, dry.sectionChanges);
    if (unknown.length > 0) {
      stopped = `${unknown.length} rows on this page change in a way the gate's dry run did not list (first: meeting ${unknown[0].meetingId}): dry-run and judge again`;
      break;
    }
    out = await reshapePage(false);
    // A write whose answer was lost is retried and finds nothing left to change: count what the
    // dry run showed, unless the write stopped early (its next page counts the rest).
    if (out.nextAfterId === dry.nextAfterId)
      out = { ...dry, rowsKept: out.rowsKept, keptIds: out.keptIds };
  }
  changes.push(...out.sectionChanges);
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
if (!apply) {
  // A listed meeting that was not read (another platform's, a shared source, a wrong id).
  const unread =
    meetingIds && firstAfterId === 0 && afterId === null ? meetingIds.length - totals.scanned : 0;
  if (unread > 0)
    process.stderr.write(
      `${unread} of the ${meetingIds.length} meetings in ${idsFile} are not ${platform} meetings a reshape reads: correct the list\n`,
    );
  const complete = firstAfterId === 0 && afterId === null && unread === 0;
  const out = reshapeGateOf({ platform, keepDropped, meetingIds, complete, seed, rows: changes });
  for (const x of out.sample)
    process.stderr.write(
      `${x.kind} ${x.n}: ${x.tenant} meeting ${x.meetingId} item ${x.vendorItemId} snapshot ${x.snapshotId}: ${x.before} => ${x.after}\n`,
    );
  if (gateFile) writeFileSync(gateFile, `${JSON.stringify(out, null, 2)}\n`, { flag: "wx" });
  else process.stderr.write("no --gate FILE: --apply will need one from a full dry run\n");
  if (gateFile)
    process.stderr.write(
      `${gateFile}: ${out.sample.length} of ${changes.length} changed rows to judge${complete ? "" : " (NOT a full run: --apply will refuse it; run again from the start with more --max-minutes)"}\n`,
    );
}
process.stdout.write(
  `${JSON.stringify({ apply, platform, keepDropped, limitedTo: meetingIds?.length ?? null, ...totals, sectionsLost: changes.filter((c) => c.kind === "lost").length, sectionsByTenant: sectionMovesOf(changes), gateId, stopped, nextAfterId: afterId }, null, 2)}\n`,
);
if (stopped) process.exitCode = 1;
