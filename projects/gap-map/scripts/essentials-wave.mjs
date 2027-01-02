#!/usr/bin/env node
// Runs layer 2's crawl → retry-partial → verify cycle, one unit at a time, so a wave needs no
// round trips (.claude/skills/civic-essentials/SKILL.md, "Waves"). A unit is one state
// (`--states OH,PA`) or, without --states, the whole queue most populous first. For each unit:
// in rounds, so locations are verified as they come, not after the whole queue is crawled:
//   1. essentials-crawl.mjs [--state S] --limit 200   up to --round-passes (5) passes
//   2. essentials-verify.mjs [--state S] --limit 200   until it posts nothing
//   and, once the crawl queue is empty, essentials-crawl.mjs --retry-partial (--retry-passes) and a last verify
// Before the first unit, essentials-stale.mjs (once): rows of withdrawn or replaced websites go stale.
// Strictly sequential (crawl and verify never overlap: both at 24 through one proxy made sites
// time out), so per-host spacing, robots.txt, page and time budgets of the two scripts hold as is.
// Resumable: every step reads its work from the queue, so re-running continues where it stopped.
//
//   node projects/gap-map/scripts/essentials-wave.mjs [--states OH,PA,…] [--concurrency 24]
//       [--max-hours 1.8] [--round-passes 5] [--retry-passes 1] [--stop-file essentials-wave.stop] [--log wave.log]
//       [--via wave] [--api URL] [--secret-file PATH] [--dry-run] [--stale-script PATH]
//       [--no-render]   passed to verify: judge budget pages on their HTML, no headless browser
// Stop early: create the stop file (it is checked before every pass). Each pass prints one line
// to stdout and to the log: {"at","unit","step","pass","totals","secs"}; each unit ends with a
// "unit done" line holding the sums. The admin key is read by the child scripts, never here.
//
// Watchdog: each child beats over IPC (lib/retry.mjs startHeartbeat). A pass that stops beating
// for --stall-secs (180) is blocked — synchronous work no timeout inside it can interrupt — and is
// killed. Verify reports which locations are in flight; the pass is run again without them
// (--hold-ids), and one in flight at a second stall is recorded as no_answer (--skip-ids: an
// attempt; MAX_VERIFY_TRIES make a location unreadable) instead of hanging every pass. At most
// MAX_STALL_RERUNS per pass, or nothing new in flight (crawl reports none), and the step ends with
// reason "stalled"; the wave moves on to the next unit. A pass past PASS_TIMEOUT_MS is killed too
// (reason "pass-timeout", also not fatal to the wave).
import { appendFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { option } from "./lib/admin.mjs";
import { serverUseGroup } from "./lib/shared-servers.mjs";

serverUseGroup();
const args = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const crawlScript = option(args, "crawl-script", join(here, "essentials-crawl.mjs"));
const verifyScript = option(args, "verify-script", join(here, "essentials-verify.mjs"));
const staleScript = option(args, "stale-script", join(here, "essentials-stale.mjs"));
const states = (option(args, "states", "") || "").split(",").filter(Boolean);
const concurrency = option(args, "concurrency", "24");
const maxMs = Number(option(args, "max-hours", "1.8")) * 3_600_000;
const retryPasses = Number(option(args, "retry-passes", "1"));
/** Crawl passes (200 sites each) per round before verifying what they proposed. */
const roundPasses = Number(option(args, "round-passes", "5"));
const stopFile = option(args, "stop-file", "essentials-wave.stop");
const logFile = option(args, "log", undefined);
const dryRun = args.includes("--dry-run");
const passthrough = ["via", "api", "secret-file"].flatMap((k) => {
  const v = option(args, k, undefined);
  return v === undefined ? [] : [`--${k}`, v];
});
const MAX_PASSES_PER_STEP = 80; // 200 sites each: a runaway guard, not a limit anyone should meet
const PASS_TIMEOUT_MS = 90 * 60_000;
/** No heartbeat for this long: the child is blocked and is killed. */
const STALL_MS = Number(option(args, "stall-secs", "180")) * 1000;
/** Reruns of one pass after stalls; each must leave out something new, so this is a backstop. */
const MAX_STALL_RERUNS = 10;
const started = Date.now();

function say(obj) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...obj });
  process.stdout.write(`${line}\n`);
  if (logFile) appendFileSync(logFile, `${line}\n`);
}

const timeUp = () => Date.now() - started > maxMs;
const stopped = () => existsSync(stopFile);

/** The last line of a script's stdout that parses as a JSON object (its printed totals). */
function lastTotals(stdout) {
  for (const line of stdout.trim().split("\n").reverse()) {
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      // not the totals line
    }
  }
  return null;
}

/**
 * Runs one pass of a script as a child with an IPC channel. Kills it when it stops beating for
 * STALL_MS (totals `{ error: "stalled" }`, with the location ids it last reported in flight) or
 * runs past PASS_TIMEOUT_MS.
 */
function run(script, extra, conc = concurrency) {
  const cmd = [script, ...extra, "--concurrency", conc, ...passthrough];
  if (dryRun) return Promise.resolve({ totals: {}, secs: 0, cmd: `node ${cmd.join(" ")}` });
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, cmd, { stdio: ["ignore", "pipe", "inherit", "ipc"] });
    let stdout = "";
    let lastBeat = Date.now();
    let inflight = [];
    let killedFor = null;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d; // keep the tail: the totals line is the last one
      if (stdout.length > 16 * 1024 * 1024) stdout = stdout.slice(-1024 * 1024);
    });
    child.on("message", (m) => {
      lastBeat = Date.now();
      if (m && Array.isArray(m.inflight)) inflight = m.inflight;
    });
    const kill = (why) => {
      if (killedFor) return;
      killedFor = why;
      child.kill("SIGKILL");
    };
    const watch = setInterval(
      () => {
        if (Date.now() - lastBeat > STALL_MS) kill("stalled");
        else if (Date.now() - t0 > PASS_TIMEOUT_MS) kill("pass-timeout");
      },
      Math.min(5_000, STALL_MS / 4),
    );
    const done = (code, signal) => {
      clearInterval(watch);
      const totals = killedFor
        ? { error: killedFor, ...(killedFor === "stalled" ? { inflight } : {}) }
        : (lastTotals(stdout) ?? { error: `exit ${code ?? signal}` });
      resolve({ totals, secs: Math.round((Date.now() - t0) / 1000), cmd: `node ${cmd.join(" ")}` });
    };
    child.on("error", (err) => {
      // spawn itself failed: no "close" follows
      clearInterval(watch);
      resolve({ totals: { error: `spawn ${err.code ?? err.message}` }, secs: 0, cmd: "" });
    });
    child.on("close", done);
  });
}

const sum = (acc, t) => {
  for (const [k, v] of Object.entries(t)) if (typeof v === "number") acc[k] = (acc[k] ?? 0) + v;
};

/**
 * Probe: the suspects of a step (in flight at a stall), one at a time (--only-ids, concurrency 1),
 * once the pass that left them out has finished. Alone, a stall names exactly the stuck location:
 * it is recorded no_answer (--skip-ids) and the probe reruns; the others are verified normally.
 */
async function probe(unit, name, script, extra, suspects, total) {
  const skip = new Set();
  for (let rerun = 0; rerun <= suspects.size; rerun++) {
    if (timeUp() || stopped()) return;
    const ids = ["--only-ids", [...suspects].join(",")];
    if (skip.size > 0) ids.push("--skip-ids", [...skip].join(","));
    const { totals, secs } = await run(script, [...extra, ...ids], "1");
    say({ unit, step: `${name}-probe`, totals, secs });
    sum(total, totals);
    if (totals.error !== "stalled") return;
    const stuck = (totals.inflight ?? []).filter((id) => !skip.has(id));
    if (stuck.length === 0) return; // blocked outside a location: nothing to leave out
    for (const id of stuck) skip.add(id);
  }
}

/** One step: repeat a script until it does no work (or the clock, the stop file or an error says stop). */
async function step(unit, name, script, extra, workKey, maxPasses) {
  const total = {};
  let rerun13 = false;
  let stallReruns = 0;
  const hold = new Set(); // this pass: in flight at a stall, left out (suspects)
  for (let pass = 1; pass <= maxPasses; pass++) {
    if (timeUp()) return { total, reason: "max-hours" };
    if (stopped()) return { total, reason: "stop-file" };
    const ids = hold.size > 0 ? ["--hold-ids", [...hold].join(",")] : [];
    const { totals, secs, cmd } = await run(script, [...extra, ...ids]);
    say({ unit, step: name, pass, totals, secs, ...(dryRun ? { cmd } : {}) });
    sum(total, totals);
    if (dryRun) return { total, reason: "dry-run" };
    if (totals.error === "stalled") {
      // Blocked: run the pass again without what was in flight. A pass that stalls with nothing
      // new in flight (crawl reports none) would stall the same way again: end the step.
      const fresh = (totals.inflight ?? []).filter((id) => !hold.has(id));
      if (stallReruns >= MAX_STALL_RERUNS || fresh.length === 0)
        return { total, reason: "stalled" };
      for (const id of fresh) hold.add(id);
      stallReruns++;
      pass--;
      continue;
    }
    // A pass that ran: probe what it left out before going on (the suspects are still pending).
    const held = hold.size > 0;
    if (held) await probe(unit, name, script, extra, new Set(hold), total);
    hold.clear();
    stallReruns = 0;
    // Exit 13 = a promise never settled in the script (the script is hardened against it, and every
    // pass reads its work from the queue): run the same pass once more instead of ending the step.
    if (totals.error === "exit 13" && !rerun13) {
      rerun13 = true;
      pass--;
      continue;
    }
    rerun13 = false;
    if (totals.error) return { total, reason: totals.error };
    if (!(totals[workKey] > 0) && !held) return { total, reason: "done" };
    if (totals.failedBatches) return { total, reason: "failedBatches" };
  }
  return { total, reason: "pass-cap" };
}

// First, set stale the rows of websites lane A withdrew or replaced since the last wave, so the
// queues and the scoreboard this wave works from say what counts. A failed sweep is reported and
// the wave goes on: every reader already joins on the current website.
if (!stopped() && !timeUp()) {
  const { totals, secs, cmd } = await run(staleScript, ["--reason", "wave"]);
  say({ unit: "all", step: "stale", totals, secs, ...(dryRun ? { cmd } : {}) });
}

const units = states.length > 0 ? states : [null];
const MAX_ROUNDS = 200;
for (const state of units) {
  const unit = state ?? "all";
  const flag = state ? ["--state", state] : [];
  const sums = { crawl: {}, retry: {}, verify: {} };
  const reasons = { crawl: "", retry: "skipped", verify: "skipped" };
  // Rounds: a few crawl passes, then verify until nothing is pending, then again. Crawling a whole
  // queue first would leave ~4 locations per site unverified for hours (block 1: 3,200 sites crawled,
  // 482 locations verified) and nothing usable until the end.
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    // --round-passes 0: verify only (drain a backlog before crawling more), a single round.
    const crawl =
      roundPasses > 0
        ? await step(unit, "crawl", crawlScript, [...flag, "--limit", "200"], "crawls", roundPasses)
        : { total: {}, reason: "skipped" };
    sum(sums.crawl, crawl.total);
    reasons.crawl = crawl.reason;
    if (["max-hours", "stop-file"].includes(crawl.reason)) break;
    if (crawl.reason === "done" && retryPasses > 0) {
      const retry = await step(
        unit,
        "retry-partial",
        crawlScript,
        [...flag, "--retry-partial", "--limit", "200"],
        "crawls",
        retryPasses,
      );
      sum(sums.retry, retry.total);
      reasons.retry = retry.reason;
    }
    // Verify whatever is pending (also after a crawl error: pending locations are independent).
    const verify = await step(
      unit,
      "verify",
      verifyScript,
      [...flag, "--limit", "200", ...(args.includes("--no-render") ? ["--no-render"] : [])],
      "checked",
      MAX_PASSES_PER_STEP,
    );
    sum(sums.verify, verify.total);
    reasons.verify = verify.reason;
    if (crawl.reason !== "pass-cap" || reasons.verify !== "done") break; // queue empty, or a stop / an error
  }
  say({ unit, step: "unit done", ...sums, reasons });
  // Stop the whole wave on the clock, the stop file, or an error that will repeat in every unit
  // (a missing key, the api down): better to stop and say so than to burn through every state.
  const why = Object.values(reasons).find(
    (r) => ["max-hours", "stop-file", "failedBatches"].includes(r) || r.startsWith("exit"),
  );
  if (why) {
    say({ unit, step: "stopped", why });
    process.exit(why === "max-hours" || why === "stop-file" ? 0 : 1);
  }
}
say({ step: "all units done" });
