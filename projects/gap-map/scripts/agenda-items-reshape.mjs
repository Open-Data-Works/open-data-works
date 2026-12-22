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
//
// Without --apply it is a dry run: meetings and rows that would change, and the sections lost,
// moved and gained per tenant. THE GATE (core/src/reshape-gate.ts): --gate FILE on a dry run of
// every meeting writes a seeded sample of the rows that lose their section. Read each against its
// stored answer (GET /admin/agenda-items/snapshot/:id) and set its verdict to "right" or "wrong".
// --apply needs that file and refuses unless enough losses are right; it dry-runs each page
// first and stops before writing one with a loss the gate's dry run did not list, or with more
// sections changed in a tenant than it counted. The file holds
// section text: keep it out of git. --samples FILE appends
// every sample row the pages return (JSON lines), for hand checks. --keep-dropped is the no-drop
// mode: rows the new parse no longer lists stay live, only the rest is written; --kept-ids FILE
// appends their ids (meeting and item id, no text) as JSON lines for a later judgement. A run stopped by --max-minutes
// prints nextAfterId: pass it back as --after-id to resume.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import {
  MAX_RESHAPE_PAGE,
  RESHAPE_PLATFORMS,
  isReshapePlatform,
  lossesOutsideGate,
  mergeSectionMoves,
  movesBeyondGate,
  reshapeGateOf,
  reshapeGateProblem,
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
let gate = null;
if (apply) {
  let problem = "--apply needs --gate FILE: a dry run's sample of lost sections, read and judged";
  if (gateFile) {
    try {
      gate = JSON.parse(readFileSync(gateFile, "utf8"));
      problem = reshapeGateProblem(gate, { platform, keepDropped });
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
const deadline = Date.now() + maxMinutes * 60_000;
// An api that has not been redeployed ignores keep_dropped (and would drop rows on --apply) or
// reports no lost sections: probe once with a dry run and stop unless it answers with the fields.
{
  const probe = await call("POST", "/admin/agenda-items/reshape", {
    platform,
    after_id: afterId,
    limit: 1,
    dry_run: true,
    keep_dropped: keepDropped,
  });
  if (![probe.keptIds, probe.lostSections, probe.sectionMoves].every(Array.isArray)) {
    process.stderr.write(
      "the api does not report kept rows or lost sections yet (deploy first); nothing was written\n",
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
let moves = [];
const lost = [];
let stopped = null;
const reshapePage = (dryRun) =>
  withRetry(`reshape page after ${afterId}`, () =>
    call("POST", "/admin/agenda-items/reshape", {
      platform,
      after_id: afterId,
      limit,
      dry_run: dryRun,
      keep_dropped: keepDropped,
    }),
  );
for (let page = 0; page < maxPages && afterId !== null; page++) {
  if (Date.now() > deadline) break;
  let out = await reshapePage(true);
  if (apply && (out.meetingsChanged > 0 || out.rowsDropped > 0)) {
    const dry = out;
    const unknown = lossesOutsideGate(gate, dry.lostSections);
    const beyond = movesBeyondGate(gate, mergeSectionMoves([moves, dry.sectionMoves]));
    if (unknown.length > 0) {
      stopped = `${unknown.length} rows on this page lose a section the gate's dry run did not list: dry-run and judge again`;
      break;
    }
    if (beyond.length > 0) {
      stopped = `more sections change than the gate's dry run counted in ${beyond.join(", ")}: dry-run and judge again`;
      break;
    }
    out = await reshapePage(false);
    // A write whose answer was lost is retried and finds nothing left to change: count what the
    // dry run showed, unless the write stopped early (its next page counts the rest).
    if (out.nextAfterId === dry.nextAfterId)
      out = { ...dry, rowsKept: out.rowsKept, keptIds: out.keptIds };
  }
  moves = mergeSectionMoves([moves, out.sectionMoves]);
  lost.push(...out.lostSections);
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
  const complete = firstAfterId === 0 && afterId === null;
  const out = reshapeGateOf({ platform, keepDropped, complete, seed, moves, lost });
  for (const x of out.sample)
    process.stderr.write(
      `lost ${x.n}: ${x.tenant} meeting ${x.meetingId} item ${x.vendorItemId} snapshot ${x.snapshotId}: ${x.before}\n`,
    );
  if (gateFile) writeFileSync(gateFile, `${JSON.stringify(out, null, 2)}\n`, { flag: "wx" });
  else process.stderr.write("no --gate FILE: --apply will need one from a full dry run\n");
  if (gateFile)
    process.stderr.write(
      `${gateFile}: ${out.sample.length} of ${lost.length} lost sections to judge${complete ? "" : " (NOT a full run: --apply will refuse it; run again from the start with more --max-minutes)"}\n`,
    );
}
process.stdout.write(
  `${JSON.stringify({ apply, platform, keepDropped, ...totals, sectionsLost: lost.length, sectionsByTenant: moves, stopped, nextAfterId: afterId }, null, 2)}\n`,
);
if (stopped) process.exitCode = 1;
