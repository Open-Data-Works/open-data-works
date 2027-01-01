#!/usr/bin/env node
// Re-shape agenda items from their stored answers after a parser fix
// (tasks/odw-agenda-legistar-sections, tasks/odw-vendor-fixes-from-audit; civic-essentials skill,
// "Agenda items"). Pages through POST /admin/agenda-items/reshape, which re-parses each meeting's
// latest stored items answer from R2 with today's parser: no request to the platform, same
// snapshot. --platform legistar (the default), civicclerk or escribe. Only meetings whose answer is
// final (read 14+ days after the meeting) are re-shaped; later ones are left to the loader's
// --pending re-read. Legistar roll calls are not touched (CivicClerk votes come in the same answer);
// rows the answer no longer lists are marked superseded, never deleted.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-reshape.mjs
//       [--apply] [--platform legistar|civicclerk|escribe] [--after-id 0] [--limit 25] [--max-pages N] [--max-minutes 110]
//       [--samples FILE] [--keep-dropped] [--kept-ids FILE] [--gate FILE] [--seed 20261222]
//       [--ids FILE] [--resume PARTIAL_GATE] [--pause-ms 2000]
//
// Easy on the database (chief, 2026-12-24): --apply waits --pause-ms after every page that wrote. When D1
// says it is busy, either run waits a minute and tries again, and stops at the third time (exit 1).
// Safe to stop anywhere: pass the last printed after_id or nextAfterId back as --after-id (--apply; from
// 0 is safe too), or the unfinished gate file, saved every 10 pages, as --resume with a new --gate name
// (dry run). A CivicClerk meeting whose items keep their
// numbers, titles and headings keeps its cross-check verdict, under the date of the original check
// (core/src/agenda-verdict-carry.ts); `verdicts` counts them and the meetings to check again.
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
import { BUSY_WAIT_MS, busyStop, BusyStopError, logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import {
  MAX_RESHAPE_PAGE,
  RESHAPE_PLATFORMS,
  isReshapePlatform,
  changesOutsideGate,
  dropReasonsOf,
  VERDICT_FATES,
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
const pauseMs = Number(option(args, "pause-ms", "2000"));
if (![afterId, limit, maxPages, maxMinutes, pauseMs].every((n) => Number.isInteger(n) && n >= 0)) {
  process.stderr.write(
    "--after-id, --limit, --max-pages, --max-minutes and --pause-ms must be integers ≥ 0\n",
  );
  process.exit(2);
}
const gateFile = option(args, "gate", undefined);
let seed = Number(option(args, "seed", "20261222"));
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
// An unfinished dry run's gate file: its rows are kept, and this run reads on from where it stopped.
const resumeFile = option(args, "resume", undefined);
let partial = null;
if (resumeFile !== undefined || args.includes("--resume")) {
  let problem = null;
  try {
    partial = JSON.parse(readFileSync(resumeFile, "utf8"));
    if (apply || afterId !== 0) problem = "is for a dry run, without --after-id";
    else if (partial.complete !== false || !Number.isInteger(partial.nextAfterId))
      problem = "needs the gate file of a dry run that stopped early";
    else if (partial.firstAfterId !== 0)
      problem = "was not started from the first meeting: its gate can never be whole";
    else if (
      partial.platform !== platform ||
      partial.keepDropped !== keepDropped ||
      JSON.stringify(partial.meetingIds) !== JSON.stringify(meetingIds)
    )
      problem = "was made with another --platform, --keep-dropped or --ids";
  } catch (err) {
    problem = `cannot be read: ${err.message}`;
  }
  if (problem) {
    process.stderr.write(`--resume ${resumeFile ?? ""} ${problem}\n`);
    process.exit(2);
  }
  afterId = partial.nextAfterId;
  seed = partial.seed;
}
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
await holdRunMarker(args);
const deadline = Date.now() + maxMinutes * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The tests cannot wait a minute.
const busy = busyStop({ waitMs: Number(process.env.RESHAPE_TEST_BUSY_WAIT_MS ?? BUSY_WAIT_MS) });
/** A call that is safe to repeat; a busy database is waited for, and throws BusyStopError at last. */
const ask = (label, path, body) =>
  busy(label, () => withRetry(label, () => call("POST", path, body), { retryOverloaded: false }));
/** The same before the first page, where a busy database just ends the run. */
const askFirst = async (label, path, body) => {
  try {
    return await ask(label, path, body);
  } catch (err) {
    if (!(err instanceof BusyStopError)) throw err;
    process.stderr.write(`${err.message}: nothing was written; run it again later\n`);
    process.exit(1);
  }
};
// An api that has not been redeployed ignores keep_dropped (and would drop rows on --apply) or
// reports no section changes: probe once with a dry run and stop unless it answers with the fields.
{
  const probe = await askFirst("reshape probe", "/admin/agenda-items/reshape", {
    platform,
    after_id: afterId,
    limit: 1,
    dry_run: true,
    keep_dropped: keepDropped,
    ...(meetingIds ? { meeting_ids: meetingIds } : {}),
  });
  if (
    ![probe.keptIds, probe.sectionChanges].every(Array.isArray) ||
    // One that does not know them would leave every changed meeting without its verdict.
    typeof probe.verdicts?.carried !== "number"
  ) {
    process.stderr.write(
      "the api does not report kept rows, section changes or verdicts yet (deploy first); nothing was written\n",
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
  const stored = await askFirst("reshape gate", "/admin/agenda-items/reshape/gate", {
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
  ...partial?.totals,
};
const verdicts = {
  ...Object.fromEntries(VERDICT_FATES.map((f) => [f, 0])),
  ...partial?.verdicts,
};
const changes = partial ? [...partial.rows] : [];
let stopped = null;
const reshapePage = (dryRun) =>
  ask(`reshape page after ${afterId}`, "/admin/agenda-items/reshape", {
    platform,
    after_id: afterId,
    limit,
    dry_run: dryRun,
    keep_dropped: keepDropped,
    ...(meetingIds ? { meeting_ids: meetingIds } : {}),
    ...(dryRun ? {} : { gate_id: gateId }),
  });
/** The page, or null when the run must stop because the database is busy. */
const pageOrStop = async (dryRun) => {
  try {
    return await reshapePage(dryRun);
  } catch (err) {
    if (!(err instanceof BusyStopError)) throw err;
    stopped = `${err.message}: resume later${apply ? ` with --after-id ${afterId}` : gateFile ? ` with --resume ${gateFile}` : ""}`;
    return null;
  }
};
/** The dry run's gate so far; one that is not whole keeps what --resume needs. */
const gateSoFar = (complete) => ({
  ...reshapeGateOf({ platform, keepDropped, meetingIds, complete, seed, rows: changes }),
  ...(complete ? {} : { firstAfterId, nextAfterId: afterId, totals, verdicts }),
});
const saveGate = (g) => writeFileSync(gateFile, `${JSON.stringify(g, null, 2)}\n`);
for (let page = 0; page < maxPages && afterId !== null; page++) {
  if (Date.now() > deadline) break;
  let out = await pageOrStop(true);
  if (!out) break;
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
    out = await pageOrStop(false);
    if (!out) break;
    // A write whose answer was lost is retried and finds nothing left to change: count what the
    // dry run showed, unless the write stopped early (its next page counts the rest).
    if (out.nextAfterId === dry.nextAfterId)
      out = {
        ...dry,
        rowsKept: out.rowsKept,
        keptIds: out.keptIds,
        // What became of the verdicts, not what the dry run expected. A repeated write no longer
        // sees the meetings its first try wrote: those were carried before they were written.
        verdicts: out.meetingsChanged === dry.meetingsChanged ? out.verdicts : dry.verdicts,
      };
    if (out.nextAfterId !== null) await sleep(pauseMs);
  }
  changes.push(...out.sectionChanges);
  totals.pages++;
  for (const k of Object.keys(totals)) if (k !== "pages") totals[k] += out[k];
  for (const f of VERDICT_FATES) verdicts[f] += out.verdicts[f];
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
  // A run that is killed leaves this to --resume.
  if (!apply && gateFile && page % 10 === 0) saveGate(gateSoFar(false));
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
  const out = gateSoFar(complete);
  for (const x of out.sample)
    process.stderr.write(
      `${x.kind} ${x.n}: ${x.tenant} meeting ${x.meetingId} item ${x.vendorItemId} snapshot ${x.snapshotId}: ${x.before} => ${x.after}${x.reason ? ` (${x.reason}: ${x.title})` : ""}\n`,
    );
  if (gateFile) saveGate(out);
  else process.stderr.write("no --gate FILE: --apply will need one from a full dry run\n");
  if (gateFile)
    process.stderr.write(
      `${gateFile}: ${out.sample.length} of ${changes.length} changed rows to judge${complete ? "" : " (NOT a full run: --apply will refuse it; finish it with --resume and a new --gate name)"}\n`,
    );
}
process.stdout.write(
  `${JSON.stringify({ apply, platform, keepDropped, limitedTo: meetingIds?.length ?? null, ...totals, verdicts, droppedByReason: dropReasonsOf(changes), sectionsLost: changes.filter((c) => c.kind === "lost").length, sectionsByTenant: sectionMovesOf(changes), gateId, stopped, nextAfterId: afterId }, null, 2)}\n`,
);
if (stopped) process.exitCode = 1;
