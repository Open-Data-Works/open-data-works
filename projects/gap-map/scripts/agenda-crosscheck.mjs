#!/usr/bin/env node
// CivicClerk agenda cross-check (core/src/agenda-crosscheck.ts; civic-essentials skill, "Agenda
// items"): for each CivicClerk meeting with live items and a published agenda, fetch the agenda
// PDF (meetings.agenda_url), take its text out with pdftotext, and post both to the api, which
// stores the PDF raw (R2 + source_snapshots) and records whether the item tree matches it.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-crosscheck.mjs
//       [--limit 5000] [--tenant amarillotx] [--all | --verdict mismatch] [--max-minutes 100]
//       [--ids FILE] [--count]
//
// By default only pending meetings are read (no verdict for the current tree, no failure this
// week); --all re-reads every one. --ids FILE reads only the meetings it lists (ids, one per line),
// in the file's order, and of those only the ones the api lists as due. --count lists how many and stops: nothing is asked or written.
//
// Politely (lib/polite-fetch.mjs): robots.txt before anything else, walls never worked around. All
// tenants are one vendor's machines, so one request at a time over all of them, MIN_DELAY_MS apart.
// The first refusal (isCrosscheckRefusal) ends the run, and so does a database still busy after
// withRetry's waits: that meeting stays pending. It holds the run marker (exit 3 when another
// long run has it) and never works in CROSSCHECK_QUIET_UTC, the hours of the backup and the nightly
// files. The last line is the report; it starts with PROBLEM (exit 1) when someone has to look.
// Resume: run it again. A meeting leaves the list once it has a verdict.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { adminClient, option } from "./lib/admin.mjs";
import { createPoliteFetcher, extensionOf } from "./lib/polite-fetch.mjs";
import { MIN_DELAY_MS, sleep } from "./lib/polite.mjs";
import { isOverloaded, logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import {
  AGENDA_CROSSCHECK_VERDICTS,
  MAX_CROSSCHECK_PAGE,
  MAX_CROSSCHECK_PDF_BYTES,
  crosscheckReport,
  inCrosscheckQuietHours,
  isCrosscheckRefusal,
  parseMeetingIds,
} from "../core/dist/index.js";

const run = promisify(execFile);
/** This many meetings in a row that got no answer or a server error: the vendor is down, stop. */
const DOWN_TO_STOP = 5;
/** A progress line every this many meetings. */
const PROGRESS = 100;

logUncaught();
const args = process.argv.slice(2);
const limit = Number(option(args, "limit", "100000"));
const tenant = option(args, "tenant", undefined);
const maxMinutes = Number(option(args, "max-minutes", "100"));
const all = args.includes("--all");
// --verdict mismatch: re-read only meetings whose latest verdict is that one (after a matcher
// change), whatever their tree; implies --all for them.
const verdict = option(args, "verdict", undefined);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
for (const [name, v] of [
  ["limit", limit],
  ["max-minutes", maxMinutes],
]) {
  if (!Number.isInteger(v) || v < 1) fail(`--${name} must be a positive integer`);
}
if (tenant !== undefined && !/^[a-z0-9-]{1,63}$/i.test(tenant))
  fail("--tenant must be a tenant name");
if (verdict !== undefined && !AGENDA_CROSSCHECK_VERDICTS.includes(verdict))
  fail(`--verdict must be one of ${AGENDA_CROSSCHECK_VERDICTS.join(", ")}`);
const idsFile = option(args, "ids", undefined);
if (args.includes("--ids") && (idsFile === undefined || idsFile.startsWith("--")))
  fail("--ids needs a file");
let ids = null;
if (idsFile !== undefined) {
  try {
    ids = parseMeetingIds(readFileSync(idsFile, "utf8"));
  } catch (err) {
    fail(`--ids ${idsFile}: ${err.message}`);
  }
}
const started = Date.now();
if (inCrosscheckQuietHours(new Date()))
  fail("not started: the backup and the nightly files have the database at this hour");

const admin = adminClient(args);
const api = (method, path, body) => withRetry(`${method} ${path}`, () => admin(method, path, body));

/** The meetings to check: in id order, or with --ids those of the file, in its order. */
async function meetingsToCheck() {
  if (!ids) return listDue(limit);
  const due = new Map((await listDue(Infinity)).map((m) => [m.meetingId, m]));
  const found = ids.filter((id) => due.has(id)).map((id) => due.get(id));
  process.stdout.write(
    `--ids: ${ids.length} listed, ${ids.length - found.length} of them not due\n`,
  );
  return found.slice(0, limit);
}

/** Up to `max` meetings the api lists as due, in id order. */
async function listDue(max) {
  const rows = [];
  let afterId = 0;
  while (afterId !== null && rows.length < max) {
    const q = new URLSearchParams({
      after_id: String(afterId),
      limit: String(Math.min(MAX_CROSSCHECK_PAGE, max - rows.length)),
      pending: all || verdict ? "0" : "1",
    });
    if (tenant) q.set("tenant", tenant);
    if (verdict) q.set("verdict", verdict);
    const page = await api("GET", `/admin/agenda-items/crosscheck?${q.toString()}`);
    rows.push(...page.items);
    afterId = page.next_after_id ?? null;
  }
  return rows;
}

async function pdfText(file) {
  try {
    // -layout keeps each printed line whole ("1.    2025 Audit Communication"); the default
    // reading order splits a numbers column from its titles (Chemung Co, 2026-12-02).
    const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
    });
    return stdout;
  } catch {
    return null;
  }
}

const totals = { meetings: 0, match: 0, mismatch: 0, unreadable: 0, failures: {}, noAnswer: 0 };
const countFailure = (reason) => (totals.failures[reason] = (totals.failures[reason] ?? 0) + 1);

/** Records what one fetch of a meeting's agenda came to. */
async function post(m, entry, dir) {
  totals.meetings++;
  const failure = async (reason) => {
    countFailure(reason);
    await api("POST", "/admin/agenda-items/crosscheck", {
      meeting_id: m.meetingId,
      url: m.agendaUrl,
      failure: reason,
    });
  };
  // No answer at all says nothing about the site: not posted, offered again next run.
  if (entry.outcome === "no_answer") {
    totals.noAnswer++;
    return;
  }
  if (entry.outcome !== "fetched") return failure(entry.outcome);
  // Decided by the bytes: CivicClerk file links have no extension, and a PDF may be served as
  // application/octet-stream.
  if (entry.body.subarray(0, 5).toString("latin1") !== "%PDF-")
    return failure(`not_pdf_${extensionOf(entry.contentType, entry.finalUrl)}`);
  const file = join(dir, "agenda.pdf");
  writeFileSync(file, entry.body);
  const text = await pdfText(file);
  if (text === null) return failure("pdftotext_failed");
  const out = await api("POST", "/admin/agenda-items/crosscheck", {
    meeting_id: m.meetingId,
    url: m.agendaUrl,
    content_type: "application/pdf",
    pdf_base64: entry.body.toString("base64"),
    text,
  });
  totals[out.verdict] = (totals[out.verdict] ?? 0) + 1;
}

const count = args.includes("--count");
// Without it every agenda would be recorded as unreadable, and not tried again for a week.
if (!count)
  await run("pdftotext", ["-v"]).catch((err) => {
    if (err.code === "ENOENT") fail("not started: pdftotext (poppler-utils) is not installed");
  });
if (!count) await holdRunMarker(args);
const meetings = await meetingsToCheck();
process.stdout.write(
  `meetings ${meetings.length}${verdict ? ` (latest ${verdict})` : all ? " (all)" : " (pending)"}\n`,
);
if (count) process.exit(0);

const { politeFetch } = createPoliteFetcher({ maxBytes: MAX_CROSSCHECK_PDF_BYTES });
const dir = mkdtempSync(join(tmpdir(), "agenda-crosscheck-"));
let stopped = null;
let down = 0;
let last = 0;
for (const m of meetings) {
  if (inCrosscheckQuietHours(new Date())) stopped = "quiet_hours";
  else if (Date.now() - started > maxMinutes * 60_000) stopped = "max_minutes";
  if (stopped) break;
  await sleep(Math.max(0, last + MIN_DELAY_MS - Date.now()));
  const entry = await politeFetch(m.agendaUrl);
  last = Date.now();
  try {
    await post(m, entry, dir);
  } catch (err) {
    process.stderr.write(`meeting ${m.meetingId}: ${err.message}\n`);
    // Every writer shares the database: going on would keep it busy and lose each meeting we fetch.
    if (isOverloaded(err)) stopped = "db_busy";
    else countFailure("script_error");
  }
  if (isCrosscheckRefusal(entry.outcome)) {
    stopped = `refused:${entry.outcome}`;
    process.stderr.write(`refused at meeting ${m.meetingId}, ${entry.finalUrl ?? m.agendaUrl}\n`);
    break;
  }
  if (stopped) break;
  down = /^(no_answer|robots_unreachable|http_5\d\d)$/.test(entry.outcome) ? down + 1 : 0;
  if (down >= DOWN_TO_STOP) {
    stopped = "vendor_down";
    break;
  }
  if (totals.meetings % PROGRESS === 0)
    process.stdout.write(`progress ${JSON.stringify(totals)}\n`);
}
rmSync(dir, { recursive: true, force: true });
const { line, problem } = crosscheckReport({
  now: new Date(started),
  minutes: (Date.now() - started) / 60_000,
  due: meetings.length,
  totals,
  stopped,
});
process.stdout.write(`${line}\n`);
if (problem) process.exitCode = 1;
