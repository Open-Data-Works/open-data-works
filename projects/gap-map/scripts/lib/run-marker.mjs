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
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, hasAdmin } from "./admin.mjs";
import { withRetry, withoutExportWait } from "./retry.mjs";
import { RUN_MARKER_REFRESH_MINUTES } from "../../core/dist/index.js";

const ENV = "GAPMAP_RUN_MARKER";
const CALL_TIMEOUT_MS = 30_000;
const END_SCRIPT = fileURLToPath(new URL("./run-marker-end.mjs", import.meta.url));

/** Scripts started by this one that are still running: they work under its marker. */
const children = new Set();
/** Names a child to the marker, which is not given back while the child runs. Returns the child. */
export function underRunMarker(child) {
  children.add(child);
  child.once("exit", () => children.delete(child));
  return child;
}

/** Takes the marker or exits; it is given back when the script ends. `refreshMs` is for the tests. */
export async function holdRunMarker(
  args,
  {
    refreshMs = Number(process.env.GAPMAP_RUN_MARKER_REFRESH_MS) ||
      RUN_MARKER_REFRESH_MINUTES * 60_000,
  } = {},
) {
  const call = adminClient(args, { timeoutMs: CALL_TIMEOUT_MS });
  const joined = process.env[ENV];
  const runId = joined || randomUUID();
  const body = { runId, script: basename(process.argv[1]) };
  const hold = async () => {
    const answer = await call("POST", "/admin/run-marker", body);
    if (typeof answer.held !== "boolean") throw new Error("the api's answer is no run marker");
    return answer;
  };
  // Given back however the script ends: at its end, by process.exit or by an error nobody caught. An
  // exit waits for nothing asynchronous, hence a process of its own. A killed script gives nothing
  // back, nor does one whose child still works: that child keeps it, and then it frees itself.
  let mine = !joined;
  process.on("exit", () => {
    if (!mine || children.size > 0) return;
    const end = spawnSync(process.execPath, [END_SCRIPT, body.script, ...args], {
      env: { ...process.env, [ENV]: runId },
      timeout: CALL_TIMEOUT_MS,
      encoding: "utf8",
    });
    if (end.status !== 0)
      process.stderr.write(`run marker not ended, it frees itself: ${end.stderr?.trim()}\n`);
  });
  const stop = (what, { holder, expiryMinutes }) => {
    mine = false;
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
  process.env[ENV] = runId;
  setInterval(async () => {
    try {
      const answer = await withoutExportWait(hold);
      if (!answer.held) stop("stopped, this run no longer has the marker", answer);
    } catch (err) {
      process.stderr.write(`run marker not refreshed, going on: ${err.message}\n`);
    }
  }, refreshMs).unref();
}

/** The same for a dry run, which needs no admin key: without one it runs unmarked and says so. */
export async function holdRunMarkerIfKeyed(args) {
  if (hasAdmin(args)) return holdRunMarker(args);
  process.stderr.write("no admin key, so no run marker: start no other run beside this one\n");
}
