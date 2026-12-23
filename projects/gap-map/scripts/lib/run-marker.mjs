// The run marker for the scripts that ask the meeting platforms or reshape what they gave us
// (core/src/run-marker.ts): one such run at a time. A script takes it before its first request or
// write. When another run has it, the script does not start: exit 3, saying who and since when.
//
// How it fails. At the start, closed: no marker (the api is down, or older than this script), no
// run, for nothing is lost by not starting. Later, open: a refresh that fails is tried again at the
// next one while the run goes on. Only when another run has taken the marker meanwhile (ours had
// no sign of life for RUN_MARKER_EXPIRY_MINUTES) does this one stop, with exit 3, as if killed.
// That harms no load: every post is one api call, whole or not made, and every script here resumes.
//
// A script started by one that has the marker joins it through the environment, and keeps it alive
// if its parent is killed; only the script that took it ends it.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { adminClient, hasAdmin } from "./admin.mjs";
import { withRetry } from "./retry.mjs";
import { RUN_MARKER_REFRESH_MINUTES } from "../../core/dist/index.js";

const ENV = "GAPMAP_RUN_MARKER";
const CALL_TIMEOUT_MS = 30_000;

/**
 * Takes the marker or exits. Returns end(), to await before a process.exit; a script that runs to
 * its end needs no call. `refreshMs` is for the tests.
 */
export async function holdRunMarker(
  args,
  {
    refreshMs = Number(process.env.GAPMAP_RUN_MARKER_REFRESH_MS) ||
      RUN_MARKER_REFRESH_MINUTES * 60_000,
  } = {},
) {
  const call = adminClient(args, { timeoutMs: CALL_TIMEOUT_MS });
  const joined = process.env[ENV];
  const token = joined || randomUUID();
  const body = { token, script: basename(process.argv[1]) };
  const hold = async () => {
    const answer = await call("POST", "/admin/run-marker", body);
    if (typeof answer.held !== "boolean") throw new Error("the api's answer is no run marker");
    return answer;
  };
  const stop = (what, { holder, expiryMinutes }) => {
    process.stderr.write(
      `${what}: ${holder.script} has been running since ${holder.since}, last seen ${holder.lastSeen} ` +
        `(a killed run frees itself ${expiryMinutes} minutes after it was last seen)\n`,
    );
    process.exit(3);
  };
  let first;
  try {
    first = await withRetry("run marker", hold);
  } catch (err) {
    process.stderr.write(
      `not started: no run marker, so another run could be on (${err.message})` +
        `${/→ 404 /.test(err.message) ? "; the api is older than this script: deploy it first" : ""}\n`,
    );
    process.exit(1);
  }
  if (!first.held) stop("not started", first);
  process.env[ENV] = token;
  let over = false;
  const timer = setInterval(async () => {
    try {
      const answer = await hold();
      if (!answer.held && !over) stop("stopped, another run took over", answer);
    } catch (err) {
      process.stderr.write(`run marker not refreshed, going on: ${err.message}\n`);
    }
  }, refreshMs);
  timer.unref();
  const end = async () => {
    if (over) return;
    over = true;
    clearInterval(timer);
    if (joined) return;
    try {
      await withRetry("run marker end", () => call("POST", "/admin/run-marker/end", body), {
        tries: 2,
      });
    } catch (err) {
      process.stderr.write(
        `run marker not ended, it frees itself in ${first.expiryMinutes} minutes: ${err.message}\n`,
      );
    }
  };
  process.once("beforeExit", end);
  return end;
}

/** The same for a dry run, which needs no admin key: without one it runs unmarked and says so. */
export async function holdRunMarkerIfKeyed(args) {
  if (hasAdmin(args)) return holdRunMarker(args);
  process.stderr.write("no admin key, so no run marker: start no other run beside this one\n");
  return async () => {};
}
