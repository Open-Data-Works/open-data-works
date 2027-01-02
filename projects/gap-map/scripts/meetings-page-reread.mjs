#!/usr/bin/env node
// Every day: keep the meetings read from governments' own websites
// current (core/src/meetings-reread.ts). Three steps, each safe to repeat:
//   1. send the pages not read for three weeks back to verification, those of the governments whose
//      latest meeting is oldest first: the cron fetches them, politely;
//   2. read the new copies of the pages sent before: new and changed meetings are stored,
//      the ones still listed move to the new copy;
//   3. check links: a meeting shows only once its links answered. First those of the new meetings,
//      then those of every row that still waits (GET /admin/meetings/unchecked-links), in a new
//      order each day. What one run does not reach is listed again by the next.
// A missed day does no harm: what is due waits for the next run.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-page-reread.mjs
//       [--dry-run] [--link-minutes 45] [--max-minutes 110] [--concurrency 100] [--work DIR]
//       [--api URL] [--secret-file PATH]
//
// Takes the run marker (exit 3: another run has it; run it again later). Exit 5: not started, the
// backup and the nightly export run until 06:45 UTC.
// --dry-run says what is due, and how many links wait, and writes nothing. No page is fetched here,
// only links.
//
// The links are asked in rounds by meetings-link-rounds.mjs, under its rules: few sites at a time that
// were never asked, nothing near the night stop, and when 5 sites refuse in one round nothing more that
// day ("linkCheck" in the last line says so; it is no failure). No round starts after --link-minutes,
// and --max-minutes after its start the run stops asking, wherever it is. In the last line `links` is
// how many wait on sites we may ask, `left` how many of them still do.
//
// DIR (default: meetings-reread-<day> in the temporary folder) keeps the day's answers, requests and
// refusals. A second run that day with the same DIR keeps to the day's stop and asks no link again.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_PAGE_EXTRACT_BATCH,
  MAX_REQUEUE_LOCATIONS,
  REREAD_REASON,
  nothingNew,
  uncheckedOrder,
} from "../core/dist/index.js";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
import { endWithUs, endsWithItsChildren } from "./lib/children.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { withoutRefusing } from "./lib/refusing-sites.mjs";
import { holdRunMarker, underRunMarker } from "./lib/run-marker.mjs";
import { NOT_ASKED } from "./lib/shared-hosts.mjs";

logUncaught();
const args = process.argv.slice(2);
const admin = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const call = (method, path, body) =>
  withRetry(`${method} ${path}`, () => admin(method, path, body));
const chunks = (xs, n) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));

const START = Date.now();
const DAY = new Date(START).toISOString().slice(0, 10);
const STOP_AT = new Date(START + Number(option(args, "max-minutes", "110")) * 60_000);
const work = option(args, "work", join(tmpdir(), `meetings-reread-${DAY}`));
/** As meetings-link-rounds.mjs has it, whose setting for the tests this is too. */
const NIGHT_STOP_UTC = (process.env.GAPMAP_NIGHT_STOP_UTC ?? "3:35").split(":").map(Number);
const isNight = () => {
  const now = new Date();
  const since = now.getUTCHours() * 60 + now.getUTCMinutes() - NIGHT_STOP_UTC[0] * 60;
  return (since - NIGHT_STOP_UTC[1] + 1440) % 1440 < 190; // until 06:45
};

/** Every row that waits for link checks, and the sites a link check has asked before. */
async function waitingRows() {
  const rows = [];
  const asked = new Set();
  let next = { gov: "", id: 0 };
  while (next) {
    const page = await call("GET", `/admin/meetings/unchecked-links?gov=${next.gov}&id=${next.id}`);
    rows.push(...page.rows);
    for (const site of page.asked) asked.add(site);
    next = page.next;
  }
  return { rows, asked };
}

/** The day's answers in DIR: all, those recorded and worth it, and whether some wait to be recorded. */
function answersInWork() {
  const all = new Set();
  const settled = new Set();
  let unrecorded = false;
  for (const name of readdirSync(work)) {
    const [, kind] = /^round-\d+\.json(\.recorded|\.part\.jsonl)?$/.exec(name) ?? [null, null];
    if (kind === null) continue;
    const text = readFileSync(join(work, name), "utf8");
    const answers =
      kind === ".part.jsonl"
        ? text
            .split("\n")
            .slice(0, -1)
            .map((line) => JSON.parse(line))
        : JSON.parse(text);
    if (kind !== ".recorded" && answers.length > 0) unrecorded = true;
    for (const a of answers) {
      all.add(a.url);
      if (kind === ".recorded" && !nothingNew(a.reason)) settled.add(a.url);
    }
  }
  return { all, settled, unrecorded };
}

/** meetings-link-rounds.mjs's exits that are no failure: what they mean. */
const LINK_ENDS = { 0: "ok", 5: "ended for the night", 7: "stopped: 5 sites refused us" };

/** Asks the links in rounds, in this order, and records the answers. Its exit code. */
async function checkLinks(urls, asked) {
  // Today's list, not what an earlier run of the day left of its own.
  rmSync(join(work, "state.json"), { force: true });
  writeFileSync(join(work, "urls.json"), JSON.stringify(urls));
  writeFileSync(join(work, "asked.json"), JSON.stringify([...asked]));
  const passed = ["api", "secret-file"].flatMap((n) => {
    const v = option(args, n, undefined);
    return v ? [`--${n}`, v] : [];
  });
  const rounds = join(dirname(fileURLToPath(import.meta.url)), "meetings-link-rounds.mjs");
  const child = spawn(
    process.execPath,
    [
      ...[rounds, "--work", work, "--urls", join(work, "urls.json")],
      ...["--asked", join(work, "asked.json"), "--stop-at", STOP_AT.toISOString()],
      // Half a usual round: the run has to end in time.
      ...["--max-minutes", option(args, "link-minutes", "45"), "--round", "1000"],
      ...["--concurrency", option(args, "concurrency", "100"), ...passed],
    ],
    { stdio: "inherit" },
  );
  endWithUs(underRunMarker(child));
  return new Promise((done) => child.once("close", (code) => done(code ?? 1)));
}

const dryRun = args.includes("--dry-run");
// For the whole run: two runs at once would ask the same links.
if (!dryRun) {
  if (isNight()) {
    process.stderr.write("not started: the backup and the nightly export run until 06:45 UTC\n");
    process.exit(5);
  }
  endsWithItsChildren();
  await holdRunMarker(args);
}
const due = await call("GET", "/admin/meetings/reread");
const report = { due: due.due, toSend: due.send.length, toRead: due.read.length };
if (dryRun) {
  report.links = new Set((await waitingRows()).rows.flatMap((r) => r.urls)).size;
  process.stdout.write(`dry run ${JSON.stringify(report)}\n`);
} else {
  // Sent first: a run that stops while checking links has still asked for the pages.
  Object.assign(report, { sent: 0, new: 0, empty: 0, newLinks: 0, links: 0, left: 0 });
  for (const ids of chunks(due.send, MAX_REQUEUE_LOCATIONS)) {
    if (isNight()) break;
    const r = await call("POST", "/admin/essentials/requeue", {
      reason: REREAD_REASON,
      location_ids: ids,
    });
    report.sent += r.requeued;
  }
  const found = new Set();
  for (const ids of chunks(due.read, MAX_PAGE_EXTRACT_BATCH)) {
    if (isNight()) break;
    const r = await call("POST", "/admin/meetings/extract", {
      location_ids: ids,
      limit: MAX_PAGE_EXTRACT_BATCH,
    });
    report.new += r.inserted;
    report.empty += r.byOutcome.no_meetings + r.byOutcome.no_evidence;
    for (const l of r.locations) for (const u of l.new_links ?? []) found.add(u);
  }
  const { rows, asked } = await waitingRows();
  // A row needs all its links: none is asked for one with another on a site that refused us, or on a
  // host the sweep never asks.
  const open = await withoutRefusing(
    args,
    rows.filter((r) => !r.urls.some((u) => NOT_ASKED.has(new URL(u).hostname))),
    { id: (r) => r.government_id, urls: (r) => r.urls },
  );
  const waiting = new Set(open.flatMap((r) => r.urls));
  mkdirSync(work, { recursive: true });
  const before = answersInWork();
  const toAsk = [...waiting].filter((u) => !before.all.has(u));
  const urls = uncheckedOrder(
    toAsk.filter((u) => found.has(u)),
    toAsk,
    asked,
    DAY,
  );
  Object.assign(report, { newLinks: found.size, links: waiting.size });
  if (urls.length > 0 || before.unrecorded) {
    const code = await checkLinks(urls, asked);
    report.linkCheck = LINK_ENDS[code] ?? `exit ${code}`;
    process.exitCode = code in LINK_ENDS ? 0 : 1;
  }
  const { settled } = answersInWork();
  report.left = [...waiting].filter((u) => !settled.has(u)).length;
  process.stdout.write(`done ${JSON.stringify(report)}\n`);
}
