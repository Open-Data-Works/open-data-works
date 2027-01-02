#!/usr/bin/env node
// Every day: keep the meetings read from governments' own websites
// current (core/src/meetings-reread.ts). Three steps, each safe to repeat:
//   1. send the pages not read for three weeks back to verification, those of the governments whose
//      latest meeting is oldest first: the cron fetches them, politely;
//   2. read the new copies of the pages sent before: new and changed meetings are stored,
//      the ones still listed move to the new copy;
//   3. check links: a meeting shows only once its links answered. First those of the new meetings,
//      then every link current rows still wait for (GET /admin/meetings/unchecked-links), in a new
//      order each day. What one run does not reach is listed again by the next.
// A missed day does no harm: what is due waits for the next run.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-page-reread.mjs
//       [--dry-run] [--link-minutes 45] [--concurrency 40] [--work DIR] [--api URL] [--secret-file PATH]
//
// Takes the run marker (exit 3: another run has it; run it again later).
// --dry-run says what is due, and how many links wait, and writes nothing. No page is fetched here,
// only links.
//
// The links are asked in rounds by meetings-link-rounds.mjs, under its rules: no round starts after
// --link-minutes (the last one may take 25 more) or near the night stop, few sites at a time that were never
// asked, and when 5 sites refuse in one round nothing more is asked that day. Both are a normal end
// here ("linkCheck" in the last line says which). DIR (default: meetings-reread-<day> in the
// temporary folder) keeps the day's answers, requests and refusals; a second run that day with the
// same DIR keeps to the day's stop.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_PAGE_EXTRACT_BATCH,
  MAX_REQUEUE_LOCATIONS,
  REREAD_REASON,
  uncheckedOrder,
} from "../core/dist/index.js";
import { API_TIMEOUT_MS, adminClient, option } from "./lib/admin.mjs";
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

/** Every link current rows wait for, and the sites a link check has asked before. */
async function waitingLinks() {
  const links = [];
  const asked = new Set();
  let next = { gov: "", id: 0 };
  while (next) {
    const page = await call("GET", `/admin/meetings/unchecked-links?gov=${next.gov}&id=${next.id}`);
    links.push(...page.links);
    for (const site of page.asked) asked.add(site);
    next = page.next;
  }
  return { links, asked: [...asked] };
}

/** meetings-link-rounds.mjs's exits that are no failure: what they mean. */
const LINK_ENDS = { 0: "ok", 5: "not started, it is night", 7: "stopped: 5 sites refused us" };

/** Asks the links in rounds, in this order; how that ended, and how many still wait. */
async function checkLinks(urls, asked) {
  const day = new Date().toISOString().slice(0, 10);
  const work = option(args, "work", join(tmpdir(), `meetings-reread-${day}`));
  const state = join(work, "state.json");
  mkdirSync(work, { recursive: true });
  // Today's list, not what an earlier run of the day left of its own.
  rmSync(state, { force: true });
  writeFileSync(join(work, "urls.json"), JSON.stringify(urls));
  writeFileSync(join(work, "asked.json"), JSON.stringify(asked));
  const passed = ["api", "secret-file"].flatMap((n) => {
    const v = option(args, n, undefined);
    return v ? [`--${n}`, v] : [];
  });
  const rounds = join(dirname(fileURLToPath(import.meta.url)), "meetings-link-rounds.mjs");
  // Not spawnSync: it would stop this script's refreshes of the run marker, and between two rounds
  // no other script makes them.
  const child = underRunMarker(
    spawn(
      process.execPath,
      [
        ...[rounds, "--work", work, "--urls", join(work, "urls.json")],
        ...["--asked", join(work, "asked.json")],
        ...["--max-minutes", option(args, "link-minutes", "45")],
        ...["--concurrency", option(args, "concurrency", "40"), ...passed],
      ],
      { stdio: "inherit" },
    ),
  );
  const code = await new Promise((done) => child.once("close", (c) => done(c ?? 1)));
  const left = existsSync(state)
    ? JSON.parse(readFileSync(state, "utf8")).pending.length
    : urls.length;
  return { linkCheck: LINK_ENDS[code] ?? `exit ${code}`, left, ok: code in LINK_ENDS };
}

const dryRun = args.includes("--dry-run");
// For the whole run: two runs at once would ask the same links.
if (!dryRun) await holdRunMarker(args);
const due = await call("GET", "/admin/meetings/reread");
const report = { due: due.due, toSend: due.send.length, toRead: due.read.length };
if (dryRun) {
  report.links = (await waitingLinks()).links.length;
  process.stdout.write(`dry run ${JSON.stringify(report)}\n`);
} else {
  // Sent first: a run that stops while checking links has still asked for the pages.
  Object.assign(report, { sent: 0, new: 0, empty: 0, newLinks: 0, links: 0, left: 0 });
  for (const ids of chunks(due.send, MAX_REQUEUE_LOCATIONS)) {
    const r = await call("POST", "/admin/essentials/requeue", {
      reason: REREAD_REASON,
      location_ids: ids,
    });
    report.sent += r.requeued;
  }
  const found = new Set();
  for (const ids of chunks(due.read, MAX_PAGE_EXTRACT_BATCH)) {
    const r = await call("POST", "/admin/meetings/extract", {
      location_ids: ids,
      limit: MAX_PAGE_EXTRACT_BATCH,
    });
    report.new += r.inserted;
    report.empty += r.byOutcome.no_meetings + r.byOutcome.no_evidence;
    for (const l of r.locations) for (const u of l.new_links ?? []) found.add(u);
  }
  const waiting = await waitingLinks();
  const open = await withoutRefusing(args, waiting.links, {
    id: (l) => l.government_id,
    urls: (l) => [l.url],
  });
  // Nor a host the sweep never asks: its links would take places in every round.
  const askable = new Set(
    open.map((l) => l.url).filter((u) => !NOT_ASKED.has(new URL(u).hostname)),
  );
  const urls = uncheckedOrder(
    [...found].filter((u) => askable.has(u)),
    askable,
    new Date().toISOString().slice(0, 10),
  );
  report.newLinks = found.size;
  report.links = urls.length;
  let ok = true;
  if (urls.length > 0) {
    const r = await checkLinks(urls, waiting.asked);
    ok = r.ok;
    Object.assign(report, { left: r.left, linkCheck: r.linkCheck });
  }
  process.stdout.write(`done ${JSON.stringify(report)}\n`);
  process.exitCode = ok ? 0 : 1;
}
