// Node's built-in fetch ignores HTTP(S)_PROXY. In a cloud container every outbound connection
// must go through the egress proxy, and without it fetch gets the proxy's own HTTP 503
// ("upstream connect error ... connection timeout") for any site: verify-external logged those as
// no_answer and the directory loaders failed (2026-10-15). NODE_USE_ENV_PROXY=1 (Node 22.21+)
// makes fetch honor the proxy variables, but it must be set when the process starts, so a script
// that finds a proxy configured without it runs itself again with it set (once: the child has the
// flag). lib/admin.mjs and lib/polite.mjs import this module first; ES modules run once, so a
// script importing both still relaunches once.
//
// The parent only relays: the top-level await below holds every module that imports this one
// (directly or through admin.mjs / polite.mjs), so the script body never runs in the parent. Only
// importers are held: a sibling module imported after admin.mjs still runs its top-level code in
// the parent, so lib modules keep no side effects at top level. The parent forwards
// SIGINT/SIGTERM/SIGHUP to the child and ends the way the child ended (its exit code, or the same
// signal). Under spawnSync the parent could not do that: a signal sent to it killed it and left
// the child running (2026-12-02).
//
// One stop can reach the child twice: a terminal Ctrl-C signals the whole process group and the
// parent relays it too, and `pkill -f <script>` or a tree kill hits both processes. A script that
// treats a second signal as "exit now" registers through onStopSignal below, which counts a repeat
// within STOP_REPEAT_MS as the same stop. If the parent dies without relaying (SIGKILL), the child
// sends itself one SIGTERM, unless it is already stopping, so it never outlives the parent.
import { spawn } from "node:child_process";
import { constants } from "node:os";

const PROXY = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY;
const PARENT_ENV = "GAPMAP_RELAUNCH_PARENT";
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"];
/** How often a relaunched child checks that its parent is still there. */
const PARENT_POLL_MS = 500;
/** A stop signal this soon after the previous one is the same stop, delivered twice. */
export const STOP_REPEAT_MS = 1_000;
const STOP_SIGNALS = ["SIGINT", "SIGTERM"];
let stops = 0;

/**
 * Tells the parent watch that the script is already stopping on its own (a time limit, an error
 * streak), so a parent that dies meanwhile does not interrupt that stop with a SIGTERM.
 */
export function markStopping() {
  stops = Math.max(stops, 1);
}

/**
 * Calls `handler(signal, n)` on SIGINT/SIGTERM, n = 1 for the first stop and 2+ for later ones. A
 * signal within STOP_REPEAT_MS of the last one is dropped (the relay's duplicate, above), so a
 * script can treat n > 1 as "exit now" without a single Ctrl-C or pkill triggering it.
 */
export function onStopSignal(handler) {
  let last = -Infinity;
  for (const signal of STOP_SIGNALS) {
    process.on(signal, () => {
      const now = Date.now();
      if (now - last < STOP_REPEAT_MS) return;
      last = now;
      handler(signal, ++stops);
    });
  }
}

if (PROXY && !process.env.NODE_USE_ENV_PROXY) {
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
    stdio: "inherit",
    env: { ...process.env, NODE_USE_ENV_PROXY: "1", [PARENT_ENV]: String(process.pid) },
  });
  const relay = (signal) => {
    try {
      child.kill(signal);
    } catch {
      // already gone: its exit event ends the parent
    }
  };
  for (const signal of FORWARDED) process.on(signal, relay);
  await new Promise(() => {
    child.on("error", (err) => {
      process.stderr.write(`relaunch failed: ${String(err?.stack ?? err)}\n`);
      process.exit(1);
    });
    child.on("exit", (code, signal) => {
      if (signal) {
        // End the same way, so a caller sees "killed by SIGTERM", not an exit code.
        for (const s of FORWARDED) process.removeListener(s, relay);
        process.kill(process.pid, signal);
        // A signal whose default action does not end the process: exit 128 + n, as a shell would.
        setTimeout(() => process.exit(128 + (constants.signals[signal] ?? 0)), 1000);
        return;
      }
      process.exit(code ?? 1);
    });
  });
} else if (process.env[PARENT_ENV]) {
  const parent = Number(process.env[PARENT_ENV]);
  delete process.env[PARENT_ENV]; // a script that spawns node itself must not pass it on
  const watch = setInterval(() => {
    if (process.ppid === parent) return;
    clearInterval(watch);
    // Already stopping (a relayed signal, or markStopping): let that stop finish.
    if (stops === 0) process.kill(process.pid, "SIGTERM");
  }, PARENT_POLL_MS).unref();
}
