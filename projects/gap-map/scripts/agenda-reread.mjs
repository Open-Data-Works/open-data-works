#!/usr/bin/env node
// The daily re-read of agenda items (.claude/skills/civic-essentials/SKILL.md, "Agenda items"):
// meetings held 14 to 42 days ago that have not been read since their minutes were due. One command
// for a scheduled session; the last line it prints is the report, and starts with PROBLEM (exit 1)
// when someone has to look.
//
//   ADMIN_SECRET=proxy-injected GAPMAP_API_URL=https://... node projects/gap-map/scripts/agenda-reread.mjs
//       [--platform legistar] [--max-minutes 100] [--count] [--progress-minutes 3]
//
// 1. Does not start (exit 3) while another long run has the marker (lib/run-marker.mjs: loads,
//    roll-call passes, reshapes, their dry runs), or when one wrote in the last few minutes.
// 2. agenda-items-load.mjs --pending --backoff on the window (core rereadWindow), politely as ever,
//    the oldest meetings first, with a line on how far it is every few minutes,
//    stopping a platform that refuses us (core platform-refusal.ts). AgendaCenter is not read.
// 3. agenda-items-load.mjs --catch-up, for at most CATCH_UP_MAX_MINUTES of what is left of the time:
//    eScribe and CivicClerk meetings older than the window that no run has asked about, as a
//    newly listed government brings. Not of a platform that refused us in step 2, nor when that broke.
// 4. agenda-name-screen.mjs --apply, whatever the load did: a new title is hidden until it is
//    screened, and the nightly export refuses to publish while one waits.
//
// Resume: run it again, the same day or the next. A meeting leaves the list once it is read.
// --count lists what is due by platform and stops: no platform is asked and nothing is written.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker, underRunMarker } from "./lib/run-marker.mjs";
import { serverUseGroup } from "./lib/shared-servers.mjs";
import {
  CATCH_UP_MAX_MINUTES,
  CATCH_UP_PLATFORMS,
  MAX_AGENDA_MEETINGS_PAGE,
  REREAD_ID_SPAN,
  REREAD_KILL_MINUTES,
  REREAD_MAX_MINUTES,
  REREAD_SCREEN_MINUTES,
  isAgendaItemPlatform,
  rereadReport,
  rereadWindow,
} from "../core/dist/index.js";

logUncaught();
serverUseGroup();
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const platform = option(args, "platform", undefined);
const maxMinutes = Number(option(args, "max-minutes", String(REREAD_MAX_MINUTES)));
const progressMinutes = option(args, "progress-minutes", undefined);
const fail = (msg, code = 2) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
if (platform !== undefined && (!isAgendaItemPlatform(platform) || platform === "agendacenter"))
  fail("--platform must be legistar, civicclerk or escribe");
if (!(maxMinutes > 0 && maxMinutes <= REREAD_MAX_MINUTES))
  fail(`--max-minutes must be above 0 and at most ${REREAD_MAX_MINUTES}`);

const now = new Date();
const { since, until } = rereadWindow(now);
const admin = adminClient(args);
const get = (path) => withRetry(`GET ${path}`, () => admin("GET", path));

if (args.includes("--count")) {
  const due = {};
  for (let after = 0; after !== null; ) {
    const page = await get(
      `/admin/agenda-items/meetings?since=${since}&until=${until}&pending=1&backoff=1` +
        `&span=${REREAD_ID_SPAN}&limit=${MAX_AGENDA_MEETINGS_PAGE}&after_id=${after}` +
        (platform ? `&platform=${platform}` : ""),
    );
    for (const m of page.items)
      if (m.platform !== "agendacenter") due[m.platform] = (due[m.platform] ?? 0) + 1;
    after = page.next_after_id;
  }
  process.stdout.write(`due ${since} .. ${until} ${JSON.stringify(due)}\n`);
  process.exit(0);
}

await holdRunMarker(args);
// A run without a marker (an older checkout, or one that just ended) shows by what it wrote.
const { busy, last, minutes } = await get("/admin/agenda-items/busy");
if (busy)
  fail(
    `not started: another agenda or meetings load, roll-call pass or reshape wrote at ${last.ranAt}, less than ${minutes} minutes ago`,
    3,
  );

/** Passed on to both scripts: where the api is and its key. */
const connection = ["api", "secret-file"].flatMap((k) => {
  const v = option(args, k, undefined);
  return v === undefined ? [] : [`--${k}`, v];
});
/** Runs a script: its stdout, shown as it is printed, and its exit code (null when killed). */
function run(script, scriptArgs, timeoutMinutes) {
  return new Promise((done) => {
    const child = underRunMarker(
      spawn(process.execPath, [join(here, script), ...scriptArgs, ...connection], {
        stdio: ["ignore", "pipe", "inherit"],
      }),
    );
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => {
      stdout += text;
      process.stdout.write(text);
    });
    const kill = setTimeout(() => child.kill(), timeoutMinutes * 60_000);
    child.on("error", () => {
      clearTimeout(kill);
      done({ stdout, code: null });
    });
    child.on("close", (code) => {
      clearTimeout(kill);
      done({ stdout, code });
    });
  });
}
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const load = await run(
  "agenda-items-load.mjs",
  [
    ...["--pending", "--backoff", "--since", since, "--until", until],
    ...["--span", String(REREAD_ID_SPAN), "--hosts", "3", "--max-votes", "60"],
    "--oldest-first",
    ...(progressMinutes === undefined ? [] : ["--progress-minutes", progressMinutes]),
    ...["--max-minutes", String(maxMinutes)],
    ...(platform ? ["--platform", platform] : []),
  ],
  REREAD_KILL_MINUTES,
);
const totalsOf = ({ stdout }) => {
  const line = stdout.split("\n").findLast((l) => l.startsWith("done {"));
  return line ? parse(line.slice("done ".length)) : null;
};
// The older meetings: one time limit for all their platforms, inside this run's own.
const catchUpEnd = Math.min(
  Date.now() + CATCH_UP_MAX_MINUTES * 60_000,
  now.getTime() + maxMinutes * 60_000,
);
const loaded = totalsOf(load);
const catchUp = {};
// One platform's refusal is not the other's; the load exits 1 for any (Legistar's, 2026-12-24).
for (const p of loaded === null ? [] : CATCH_UP_PLATFORMS) {
  if (loaded.refusedBy.includes(p)) continue;
  const left = (catchUpEnd - Date.now()) / 60_000;
  if (left <= 0 || (platform !== undefined && platform !== p)) continue;
  const older = await run(
    "agenda-items-load.mjs",
    [
      ...["--catch-up", "--platform", p, "--hosts", "3", "--max-minutes", String(left)],
      ...(progressMinutes === undefined ? [] : ["--progress-minutes", progressMinutes]),
    ],
    left + REREAD_KILL_MINUTES - REREAD_MAX_MINUTES,
  );
  catchUp[p] = totalsOf(older);
  // A busy database, or a run that broke, ends it for both.
  if (catchUp[p] === null || catchUp[p].databaseBusy) break;
}
const screened = await run("agenda-name-screen.mjs", ["--apply"], REREAD_SCREEN_MINUTES);
const s = parse(screened.stdout);

const { line, problem } = rereadReport({
  now,
  minutes: (Date.now() - now.getTime()) / 60_000,
  loader: loaded,
  loaderExit: load.code,
  catchUp,
  screen: s ? { screened: s.screened, pending: s.status.pending } : null,
});
process.stdout.write(`${line}\n`);
if (problem) process.exitCode = 1;
