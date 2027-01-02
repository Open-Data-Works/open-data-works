#!/usr/bin/env node
// The first check of many links (a new batch of meeting pages): rounds of meetings-link-sweep.mjs.
// Each round fetches without the run marker (--dry-run --out) and takes it only to record the
// answers, so other runs wait minutes, not hours. The daily rechecks are meetings-link-recheck.mjs.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/meetings-link-rounds.mjs
//       --urls FILE --work DIR [--leave-out FILE] [--stop-at ISO] [--beside-agenda-load]
//       [--asked FILE] [--round 2000] [--per-site 60] [--new-sites 25] [--concurrency 100]
//       [--max-minutes 80] [--fetch-only | --record-only]
//
// --urls    a JSON array of links, the most wanted first. Read once, into DIR/state.json; the same
//           command resumes from there, and a round fetched but not recorded is recorded first.
// --leave-out  a JSON array of hosts another run is asking now: their links stay for later.
// --asked   a JSON array of the sites a link check asked before. All others are new to us: --new-sites
//           of them a round, one link each, until they have answered. Read once, as --urls is.
// --beside-agenda-load  while agenda-items-load.mjs holds the marker, record without it (the
//           civic-essentials skill, "Link checks beside a long run"); any other run is waited for.
//
// --fetch-only  while another run has the marker for hours: rounds go on and their answers stay in DIR.
// --record-only  asks no site: records what DIR holds, under the marker, and ends (exit 3 when another
//           run has it). It may run beside a --fetch-only run of the same DIR.
//
// DIR/requests-<day>.jsonl has every request to another server: host, time and status. Each answer is on
// disk as it comes: a run stopped inside a round has its answers kept, and recorded, by the next.
//
// Writes nothing from NIGHT_STOP_UTC to 06:45 UTC, the backup and the nightly export: a run stops
// there whatever --stop-at says, and none starts. The database overloaded: a pause of 5 minutes, and the third time
// the run ends. Run it only when the last nightly export has published.
//
// A server that refuses us by a second of its sites is asked no more that day (UTC); its links stay
// pending for a run on another. A site that refuses us is left alone by the sweep and written down
// for every reader (lib/refusing-sites.mjs). When REFUSALS_STOP sites refuse in one round, the run ends
// and none starts again that day (exit 7): someone reads DIR/refusals.jsonl first. Exit 0: nothing left to ask, or out of time (the last
// line says how many links are left); 1: a round failed; 2: usage; 4: the database was busy three times;
// 5: not started, it is night.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { nextLinkRound, nothingNew, siteHostOf } from "../core/dist/index.js";
import { adminClient, option } from "./lib/admin.mjs";
import { endWithUs, endsWithItsChildren } from "./lib/children.mjs";
import { BUSY_STOPS_AT, isOverloaded, isTransient, logUncaught, withRetry } from "./lib/retry.mjs";
import { holdRunMarker } from "./lib/run-marker.mjs";
import { serverUseGroup } from "./lib/shared-servers.mjs";

logUncaught();
serverUseGroup();
/** Hour and minute, UTC. The three GAPMAP_ settings below are for the tests. */
const NIGHT_STOP_UTC = (process.env.GAPMAP_NIGHT_STOP_UTC ?? "3:35").split(":").map(Number);
/** From then to 06:45: the backup and the nightly files (core CROSSCHECK_QUIET_UTC). */
const NIGHT_MS = 190 * 60_000;
const BATCH = 50;
const SLOW_MS = 5_000;
const BUSY_PAUSE_MS = Number(process.env.GAPMAP_BUSY_PAUSE_MS) || 5 * 60_000;
const MARKER_WAIT_MS = Number(process.env.GAPMAP_MARKER_WAIT_MS) || 30_000;
const EXIT = { held: 3, busy: 4, late: 5, slow: 6, refused: 7 };
/** Sites that refuse us in one round before the run ends (chief, 2026-12-24). */
const REFUSALS_STOP = 5;
/** A round is not started with less time than this left: its hosts' deadline, then the posting. */
const HOST_DEADLINE_S = 1500;
const ROUND_MS = HOST_DEADLINE_S * 1000 + 10 * 60_000;

const args = process.argv.slice(2);
const work = option(args, "work", undefined);
const urlsFile = option(args, "urls", undefined);
const postFile = option(args, "post-round", undefined); // this script's own child, below
const number = (name, fallback) => {
  const n = Number(option(args, name, String(fallback)));
  if (Number.isInteger(n) && n > 0) return n;
  process.stderr.write(`--${name} must be a whole number above 0\n`);
  process.exit(2);
};
// About ten minutes at the sweep's 200 requests a minute and 10 s between two to one site.
const roundSize = number("round", 2_000);
const perSite = number("per-site", 60);
const newSites = number("new-sites", 25);
const concurrency = number("concurrency", 100);
const maxMinutes = number("max-minutes", 80);
const stopAt = option(args, "stop-at", undefined);
const fetchOnly = args.includes("--fetch-only");
const recordOnly = args.includes("--record-only");
if (fetchOnly && recordOnly) {
  process.stderr.write("give --fetch-only or --record-only, not both\n");
  process.exit(2);
}
if (!work || (!postFile && !urlsFile) || (stopAt && Number.isNaN(Date.parse(stopAt)))) {
  process.stderr.write("give --urls FILE and --work DIR; --stop-at is an ISO time\n");
  process.exit(2);
}
const night = new Date();
night.setUTCHours(...NIGHT_STOP_UTC, 0, 0);
if (night.getTime() <= Date.now()) night.setUTCDate(night.getUTCDate() + 1);
if (night.getTime() - Date.now() > 24 * 3_600_000 - NIGHT_MS) {
  process.stderr.write("not started: the backup and the nightly export run until 06:45 UTC\n");
  process.exit(EXIT.late);
}
const STOP = Math.min(night.getTime(), stopAt ? Date.parse(stopAt) : Infinity);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const read = (file, fallback) =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
/** Whole or not at all: a run killed while it writes leaves the old file. */
const write = (file, value) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value));
  renameSync(`${file}.tmp`, file);
};
const busyFile = join(work, "busy.json");

// ── The child: records one round's answers, and ends ────────────────────────────────────────
if (postFile) {
  const unmarked = args.includes("--unmarked");
  if (!unmarked) await holdRunMarker(args); // exit 3 names the run that has it
  const call = adminClient(args, { timeoutMs: 30_000 });
  const answers = read(postFile, []).filter((a) => !nothingNew(a.reason));
  const sentFile = `${postFile}.sent`;
  let sent = read(sentFile, 0);
  while (sent < answers.length) {
    if (Date.now() > STOP - 45_000) process.exit(EXIT.late);
    const t0 = Date.now();
    try {
      const checks = answers.slice(sent, sent + BATCH);
      const post = () => call("POST", "/admin/meetings/link-checks", { checks });
      // A gateway's hiccup is tried again; beside another run nothing is.
      const tries = unmarked ? 1 : 4;
      await withRetry("POST /admin/meetings/link-checks", post, { tries, retryOverloaded: false });
    } catch (err) {
      if (!isOverloaded(err)) {
        if (unmarked && isTransient(err)) process.exit(EXIT.slow);
        throw err;
      }
      const busy = read(busyFile, 0) + 1;
      write(busyFile, busy);
      process.stderr.write(`the database is busy (${busy} of ${BUSY_STOPS_AT})\n`);
      if (busy >= BUSY_STOPS_AT) process.exit(EXIT.busy);
      if (unmarked) process.exit(EXIT.slow);
      await sleep(Math.min(BUSY_PAUSE_MS, Math.max(0, STOP - Date.now())));
      continue;
    }
    sent += BATCH;
    write(sentFile, sent);
    if (unmarked) {
      if (Date.now() - t0 > SLOW_MS) process.exit(EXIT.slow);
      await sleep(300);
    }
  }
  process.stdout.write(`recorded ${answers.length}\n`);
  process.exit(0);
}

// ── The run: rounds until nothing is left or the time is up ─────────────────────────────────
adminClient(args); // a missing key ends the run here, not after the first round
// Started by a run that has the marker: keep it between two records too, also if that run is killed.
if (process.env.GAPMAP_RUN_MARKER) await holdRunMarker(args);
mkdirSync(work, { recursive: true });
write(busyFile, 0);
const HERE = dirname(fileURLToPath(import.meta.url));
const passed = ["api", "secret-file"].flatMap((n) => {
  const v = option(args, n, undefined);
  return v ? [`--${n}`, v] : [];
});
const log = (text) => process.stdout.write(`${new Date().toISOString()} ${text}\n`);
endsWithItsChildren();
/** A script of ours, stopped when the time is up. Resolves to its exit code and what it said. */
const run = (script, childArgs) =>
  new Promise((done) => {
    const child = spawn(process.execPath, [join(HERE, script), ...childArgs, ...passed], {
      stdio: ["ignore", "inherit", "pipe"],
    });
    endWithUs(child);
    let said = "";
    child.stderr.on("data", (d) => {
      said += d.toString();
      process.stderr.write(d);
    });
    const timer = setTimeout(() => child.kill(), Math.max(0, STOP - Date.now()));
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, said });
    });
  });

let beside = args.includes("--beside-agenda-load");
const stateFile = join(work, "state.json");
if (!existsSync(stateFile))
  write(stateFile, {
    pending: JSON.parse(readFileSync(urlsFile, "utf8")),
    asked: read(option(args, "asked", ""), []).map(siteHostOf),
  });
const leaveOutFile = option(args, "leave-out", undefined);
const leaveOut = new Set(
  leaveOutFile ? JSON.parse(readFileSync(leaveOutFile, "utf8")).map(siteHostOf) : [],
);

/** Records every round fetched and not yet recorded; false when the run has to end. */
async function record() {
  if (fetchOnly) return true;
  const rounds = readdirSync(work).filter((f) => /^round-\d+\.json$/.test(f));
  for (const name of rounds.sort()) {
    const file = join(work, name);
    const post = (...more) =>
      run("meetings-link-rounds.mjs", [
        ...["--post-round", file, "--work", work, "--stop-at", new Date(STOP).toISOString()],
        ...more,
      ]);
    for (;;) {
      if (Date.now() > STOP - 60_000) return false;
      let { code, said } = await post();
      if (code === EXIT.held && beside && /: agenda-items-load\.mjs has been running/.test(said)) {
        ({ code } = await post("--unmarked"));
        if (code === EXIT.slow) {
          log("slow beside the agenda load: waiting for the run marker from now on");
          beside = false;
          code = EXIT.held;
        }
      }
      if (code === 0) break;
      if (code === EXIT.held && recordOnly) {
        process.exitCode = EXIT.held;
        return false;
      }
      if (code === EXIT.held) {
        await sleep(MARKER_WAIT_MS);
        continue;
      }
      if (code === EXIT.busy) process.exitCode = EXIT.busy;
      else if (code !== EXIT.late && Date.now() < STOP) process.exitCode = 1;
      return false;
    }
    renameSync(file, `${file}.recorded`);
  }
  return true;
}

/** The answers of a round that was stopped: they become a round, and only its other links are asked again. */
function keepStoppedRounds() {
  for (const name of readdirSync(work).filter((f) => /^round-\d+\.json\.part\.jsonl$/.test(f))) {
    const file = join(work, name.replace(/\.part\.jsonl$/, ""));
    const answers = readFileSync(join(work, name), "utf8")
      .split("\n")
      .slice(0, -1) // what follows the last line break is empty, or a line cut short
      .map((line) => JSON.parse(line));
    if (answers.length > 0) {
      const state = read(stateFile);
      const have = new Set(answers.map((a) => a.url));
      const sites = answers.filter((a) => a.reason !== "no_answer").map((a) => siteHostOf(a.url));
      // The round first: stopped between the two, its links are asked again, and nothing is lost.
      write(file, answers);
      write(stateFile, {
        pending: state.pending.filter((u) => !have.has(u)),
        asked: [...new Set([...(state.asked ?? []), ...sites])],
      });
      log(`kept ${answers.length} answers of a round that was stopped`);
    }
    for (const left of [".part.jsonl", ".part"]) rmSync(`${file}${left}`, { force: true });
  }
}

const t0 = Date.now();
if (!recordOnly) keepStoppedRounds(); // --record-only may run beside the run whose round this is
let going = (await record()) && !recordOnly;
while (going) {
  const state = read(stateFile);
  if (Date.now() > STOP - ROUND_MS || Date.now() - t0 > maxMinutes * 60_000) break;
  const serversFile = join(work, `servers-${new Date(t0).toISOString().slice(0, 10)}.json`);
  const today = read(serversFile, { links: [] });
  if (today.stopped) {
    log(`stopped: ${REFUSALS_STOP} sites refused us in one round today; read refusals.jsonl`);
    process.exitCode = EXIT.refused;
    break;
  }
  const later = new Set(today.links);
  const asked = new Set(state.asked ?? []);
  const { take, rest } = nextLinkRound(
    state.pending.filter((u) => !later.has(u)),
    { size: roundSize, perSite, newSites, asked, leaveOut },
  );
  if (take.length === 0) break;
  log(`round of ${take.length} links; ${rest.length} wait`);
  const takeFile = join(work, "take.json");
  const file = join(work, `round-${Date.now()}.json`);
  write(takeFile, take);
  const { code } = await run("meetings-link-sweep.mjs", [
    ...["--urls", takeFile, "--dry-run", "--out", `${file}.part`],
    ...[
      "--unreached",
      `${file}.unreached`,
      "--servers",
      serversFile,
      "--refusals",
      join(work, "refusals.jsonl"),
      "--requests",
      join(work, `requests-${new Date().toISOString().slice(0, 10)}.jsonl`),
      "--concurrency",
      String(concurrency),
      "--host-deadline",
      String(HOST_DEADLINE_S),
      "--refusals-stop",
      String(REFUSALS_STOP),
    ],
  ]);
  if (!existsSync(`${file}.part`)) {
    if (Date.now() < STOP) process.exitCode = code || 1;
    break;
  }
  if (code !== 0) process.exitCode = 1; // a refusal not written down: the sweep said which
  // A link that got no turn waits for another round; one whose site refused us does not.
  const answers = read(`${file}.part`);
  const none = answers.length === 0;
  // A site that gave no answer at all is still new to us.
  for (const a of answers) if (a.reason !== "no_answer") asked.add(siteHostOf(a.url));
  // Nor does one whose server refused us: it stays pending, for another day.
  const stopped = read(serversFile).links;
  write(stateFile, {
    pending: [...rest, ...read(`${file}.unreached`), ...stopped],
    asked: [...asked],
  });
  renameSync(`${file}.part`, file);
  going = (await record()) && !(none && read(`${file}.unreached`).length > 0);
}
log(
  `done; ${read(stateFile).pending.length} links left${fetchOnly ? "; the answers wait in DIR for --record-only" : ""}`,
);
