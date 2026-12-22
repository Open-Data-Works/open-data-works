#!/usr/bin/env node
// The weekly outside check (.claude/skills/ops-admin/SKILL.md, "Outside Cloudflare"): looks from
// here at the sites Cloudflare's network could not read, for governments without a website only:
// their registered .gov (source cisa_dotgov), and any address that sent the Worker a 520 or 526.
// One command for a scheduled session; the last line it prints is the report, and starts with
// PROBLEM (exit 1) when someone has to look.
//
//   ADMIN_SECRET=proxy-injected GAPMAP_API_URL=https://... node projects/gap-map/scripts/external-weekly.mjs
//       [--limit 200] [--count] [--api URL] [--secret-file PATH]
//
// It runs verify-external.mjs --scope weekly: politely as ever (robots.txt first, no wall worked
// around, certificates checked), judged by the cron's own rules. A run is at most --limit
// candidates (EXTERNAL_WEEKLY_MAX) and EXTERNAL_WEEKLY_KILL_MINUTES.
//
// Resume: run it again. What was tried leaves the list for EXTERNAL_WEEKLY_RETRY_DAYS.
// --count prints how many are due and stops: no site is asked and nothing is written.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import {
  EXTERNAL_WEEKLY_KILL_MINUTES,
  EXTERNAL_WEEKLY_MAX,
  EXTERNAL_WEEKLY_SCOPE,
  externalWeeklyReport,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const fail = (msg, code = 2) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
const known = new Set(["--limit", "--count", "--api", "--secret-file"]);
const unknown = args.find((a) => a.startsWith("--") && !known.has(a));
if (unknown) fail(`unknown option ${unknown}; takes ${[...known].join(", ")}`);
const limit = Number(option(args, "limit", args.includes("--limit") ? "" : EXTERNAL_WEEKLY_MAX));
if (!(Number.isInteger(limit) && limit >= 1 && limit <= EXTERNAL_WEEKLY_MAX))
  fail(`--limit must be a whole number from 1 to ${EXTERNAL_WEEKLY_MAX}`);

const now = new Date();
/** The report is the last line on stdout even when nothing could start. */
const notStarted = (why, code = 1) => {
  const day = now.toISOString().slice(0, 10);
  process.stdout.write(`PROBLEM (${why.replace(/\s+/g, " ")}) Outside check ${day}: not started\n`);
  process.exit(code);
};
const admin = adminClient(args);
let due = 0;
for (let after = 0; after !== null; ) {
  const path = `/admin/websites/external-queue?after=${after}&limit=500&scope=${EXTERNAL_WEEKLY_SCOPE}`;
  const page = await withRetry(`GET ${path}`, () => admin("GET", path)).catch((e) =>
    notStarted(`the api did not list the work: ${String(e?.message ?? e).slice(0, 200)}`),
  );
  // An api from before the scope existed would hand over the whole queue.
  if (page.scope !== EXTERNAL_WEEKLY_SCOPE) notStarted("this api has no weekly scope yet", 3);
  due += page.items.length;
  after = page.next_after;
}
if (args.includes("--count")) {
  process.stdout.write(`due ${due}\n`);
  process.exit(0);
}

const connection = ["api", "secret-file"].flatMap((k) => {
  const v = option(args, k, undefined);
  return v === undefined ? [] : [`--${k}`, v];
});
const r = spawnSync(
  process.execPath,
  [
    join(dirname(fileURLToPath(import.meta.url)), "verify-external.mjs"),
    ...["--scope", EXTERNAL_WEEKLY_SCOPE, "--limit", String(limit), ...connection],
  ],
  {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: EXTERNAL_WEEKLY_KILL_MINUTES * 60_000,
  },
);
process.stdout.write(r.stdout ?? "");
const doneLine = (r.stdout ?? "").split("\n").findLast((l) => l.startsWith("done {"));
const { line, problem } = externalWeeklyReport({
  now,
  minutes: (Date.now() - now.getTime()) / 60_000,
  due,
  limit,
  checker: doneLine ? JSON.parse(doneLine.slice("done ".length)) : null,
  checkerExit: r.status,
});
process.stdout.write(`${line}\n`);
if (problem) process.exitCode = 1;
