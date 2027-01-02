#!/usr/bin/env node
// The daily reload of meeting listings (.claude/skills/civic-essentials/SKILL.md, "Meetings index"):
// so that an upcoming meeting is never older than a week in our data. One command for a scheduled
// session; the last line it prints is the report, and starts with PROBLEM (exit 1) when someone has
// to look.
//
//   ADMIN_SECRET=proxy-injected GAPMAP_API_URL=https://... node projects/gap-map/scripts/meetings-reload.mjs
//       [--platform legistar] [--max-minutes 100] [--count] [--progress-minutes 3]
//       [--sweep-dry-run FILE]
//
// 1. Does not start (exit 3) while another long run has the marker (lib/run-marker.mjs), or when a
//    meetings or agenda load wrote in the last few minutes.
// 2. meetings-load.mjs --due: the sources not read whole for RELOAD_AFTER_DAYS days, the oldest
//    first, from 30 days back to as far ahead as the platform lists, and a year back once in
//    28 days (core meetings-reload.ts). Politely as ever, stopping a platform that refuses
//    us (core platform-refusal.ts), whose sources stay due as they were. Meetings a whole listing no longer has are marked withdrawn; with
//    --sweep-dry-run they are only said and saved: repeat it with the same FILE until nothing is left (the
//    sources in FILE are skipped), then apply FILE (meetings-load.mjs --apply-sweeps).
//
// Resume: run it again, the same day or the next. A source leaves the list once it is read whole.
// --count says what is due by platform and stops: no platform is asked and nothing is written.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker, underRunMarker } from "./lib/run-marker.mjs";
import { serverUseGroup } from "./lib/shared-servers.mjs";
import {
  MEETING_PLATFORMS,
  RELOAD_KILL_MINUTES,
  RELOAD_MAX_MINUTES,
  RELOAD_HOSTS,
  isMeetingPlatform,
  reloadReport,
} from "../core/dist/index.js";

logUncaught();
serverUseGroup();
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const platform = option(args, "platform", undefined);
const maxMinutes = Number(option(args, "max-minutes", String(RELOAD_MAX_MINUTES)));
const fail = (msg, code = 2) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
if (args.includes("--platform") && !isMeetingPlatform(platform ?? ""))
  fail(`--platform must be one of ${MEETING_PLATFORMS.join(", ")}`);
if (!(maxMinutes > 0 && maxMinutes <= RELOAD_MAX_MINUTES))
  fail(`--max-minutes must be above 0 and at most ${RELOAD_MAX_MINUTES}`);
const sweepsFile = option(args, "sweep-dry-run", undefined);
// Without its file the run would mark for real.
if (args.includes("--sweep-dry-run") && (sweepsFile === undefined || sweepsFile.startsWith("--")))
  fail("--sweep-dry-run needs a FILE");

const now = new Date();
const admin = adminClient(args);
const get = (path) => withRetry(`GET ${path}`, () => admin("GET", path));

if (args.includes("--count")) {
  const due = {};
  for (let after = 0; after !== null; ) {
    const page = await get(
      `/admin/meetings/due?after_id=${after}${platform ? `&platform=${platform}` : ""}`,
    );
    for (const s of page.items) {
      const d = (due[s.platform] ??= { sources: 0, full: 0, oldest: null });
      d.sources++;
      if (s.full) d.full++;
      if (s.lastComplete && (d.oldest === null || s.lastComplete < d.oldest))
        d.oldest = s.lastComplete;
    }
    after = page.next_after_id;
  }
  process.stdout.write(`due ${JSON.stringify(due)}\n`);
  process.exit(0);
}

await holdRunMarker(args);
// A run without a marker (an older checkout, or one that just ended) shows by what it wrote.
const { busy, last, minutes } = await get("/admin/meetings/busy");
if (busy)
  fail(
    `not started: another meetings or agenda load wrote at ${last.ranAt}, less than ${minutes} minutes ago`,
    3,
  );

/** Passed on: where the api is and its key, and the options that are the loader's. */
const passed = ["api", "secret-file", "platform", "progress-minutes", "sweep-dry-run"].flatMap(
  (k) => {
    const v = option(args, k, undefined);
    return v === undefined ? [] : [`--${k}`, v];
  },
);
const load = await new Promise((done) => {
  const child = underRunMarker(
    spawn(
      process.execPath,
      [
        join(here, "meetings-load.mjs"),
        ...["--due", "--hosts", String(RELOAD_HOSTS), "--max-minutes", String(maxMinutes)],
        ...passed,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    ),
  );
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    stdout += text;
    process.stdout.write(text);
  });
  const kill = setTimeout(() => child.kill(), RELOAD_KILL_MINUTES * 60_000);
  const end = (code) => {
    clearTimeout(kill);
    done({ stdout, code });
  };
  child.on("error", () => end(null));
  child.on("close", end);
});
const doneLine = load.stdout.split("\n").findLast((l) => l.startsWith("done {"));

const { line, problem } = reloadReport({
  now,
  minutes: (Date.now() - now.getTime()) / 60_000,
  loader: doneLine ? JSON.parse(doneLine.slice("done ".length)) : null,
  loaderExit: load.code,
  late: await get(`/admin/meetings/late${platform ? `?platform=${platform}` : ""}`).catch(
    () => null,
  ),
});
process.stdout.write(`${line}\n`);
if (problem) process.exitCode = 1;
