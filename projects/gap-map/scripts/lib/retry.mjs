// Calls to the api from the lane-B scripts: a gateway hiccup or a deploy in flight (HTML 502,
// a reset connection, a Worker restart) must not crash a long run and lose the pages it fetched.
// Retries transient failures with a growing, jittered pause (longer when D1 is overloaded); a 4xx (other than 429) is the caller's bug
// and is thrown at once. Every attempt that fails is logged to stderr as ONE line (status and the
// start of the message), and counted in `retryStats` for the scripts' printed totals.

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Settles with `promise`, or rejects after `ms`. The timer is deliberately a normal (ref'd) one: a
 * promise that never settles, with no socket or timer left to keep Node alive, ends the process with
 * exit 13 ("unsettled top-level await") and loses the run's totals; with this timer pending the loop
 * cannot empty, and the wait is abandoned instead (seen once in 17 crawl passes, 2026-10-28).
 */
export function withDeadline(promise, ms, label = "operation") {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** Where a script is, printed with its exit code when it ends abnormally (no more bare "exit 13"). */
export const runState = { stage: "start", detail: "" };

/** Failed api attempts in this run, printed with each script's totals so a wrapper sees them. */
export const retryStats = { failedAttempts: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Whether an error from `adminClient`'s call() is worth another try. */
export function isTransient(err) {
  const m = String(err?.message ?? err);
  const status = /→ (\d{3}) /.exec(m)?.[1];
  if (status) return status === "429" || Number(status) >= 500;
  return true; // network error, or a non-JSON body from a gateway
}

/**
 * Whether the api said D1 is overloaded (a 503 with error_kind db_overloaded, core d1-overload.ts):
 * the database is busy with every writer at once, so this caller should wait longer than for a
 * hiccup.
 */
export function isOverloaded(err) {
  return /\bdb_overloaded\b|D1 DB is overloaded/i.test(String(err?.message ?? err));
}

/** Tries at least this many times when D1 is overloaded (waits about 10, 20, 40, 80, 160 s). */
export const OVERLOADED_TRIES = 6;
/** First wait after an overload: D1 counts its resources over a 10 s window. */
export const OVERLOADED_PAUSE_MS = 10_000;

/**
 * The wait before try `attempt + 1`: growing (×3 for a hiccup, ×2 from 10 s for an overload), and
 * jittered to between half and all of that, so callers that failed together do not retry together.
 */
export function retryPauseMs(attempt, err, pauseMs = 5000, random = Math.random) {
  const full = isOverloaded(err)
    ? Math.max(pauseMs, OVERLOADED_PAUSE_MS) * 2 ** (attempt - 1)
    : pauseMs * 3 ** (attempt - 1);
  return Math.round(full / 2 + (random() * full) / 2);
}

/**
 * Whether D1 is being exported for the daily backup (a 503 with error_kind db_exporting, core
 * d1-overload.ts): it answers nobody for some minutes, and no failure of ours made it so.
 */
export function isExporting(err) {
  return /\bdb_exporting\b|long-running export/i.test(String(err?.message ?? err));
}

/**
 * During an export a call is tried again about this often, for at most EXPORT_MAX_WAIT_MS: twice the
 * 4 minutes it took in 2026-12, and less than the run marker lives without a sign of life (core
 * RUN_MARKER_EXPIRY_MINUTES), so a waiting run keeps its marker.
 */
export const EXPORT_PAUSE_MS = 60_000;
export const EXPORT_MAX_WAIT_MS = 8 * 60_000;

const waiting = new AsyncLocalStorage();

/**
 * For work in the background (a run marker's refresh): `fn` does not wait an export out, because a
 * wait would keep a script that is done from ending. The next refresh makes up for it.
 */
export const withoutExportWait = (fn) => waiting.run(true, fn);

/**
 * Runs `fn`, and again while the database is being exported. adminClient calls it for every request;
 * inside withRetry only withRetry waits, because its deadline is per attempt. `spent` carries the
 * time waited over to the caller's next try.
 */
export async function waitOutExport(
  label,
  fn,
  { random = Math.random, pause = sleep, spent = { ms: 0 } } = {},
) {
  if (waiting.getStore()) return fn();
  for (;;) {
    try {
      return await waiting.run(true, fn);
    } catch (err) {
      if (!isExporting(err) || spent.ms >= EXPORT_MAX_WAIT_MS) throw err;
      const ms = Math.round(EXPORT_PAUSE_MS * (0.5 + random() / 2));
      spent.ms += ms;
      process.stderr.write(
        `${label}: the database is being exported for its backup, waiting ${Math.round(ms / 1000)} s\n`,
      );
      await pause(ms);
    }
  }
}

export async function withRetry(
  label,
  fn,
  {
    tries = 4,
    pauseMs = 5000,
    attemptMs = 150_000,
    random = Math.random,
    // False: an overload is thrown at once, for a caller with its own rule (busyStop).
    retryOverloaded = true,
    pause = sleep,
  } = {},
) {
  const spent = { ms: 0 };
  for (let attempt = 1; ; attempt++) {
    try {
      // An export does not use up the tries.
      const once = () => withDeadline(fn(), attemptMs, label);
      return await waitOutExport(label, once, { random, pause, spent });
    } catch (err) {
      const limit = isOverloaded(err) ? Math.max(tries, OVERLOADED_TRIES) : tries;
      const last =
        attempt >= limit ||
        !isTransient(err) ||
        isExporting(err) || // its wait is used up: another try would start it over
        (!retryOverloaded && isOverloaded(err));
      retryStats.failedAttempts++;
      const reason = `${String(err?.message ?? err)
        .replace(/\s+/g, " ")
        .slice(0, 240)}${err?.cause?.code ? ` (${err.cause.code})` : ""}`;
      process.stderr.write(
        `${label}: attempt ${attempt}/${limit} failed${last ? " (giving up)" : ""}: ${reason}\n`,
      );
      if (last) throw err;
      await pause(retryPauseMs(attempt, err, pauseMs, random));
    }
  }
}

/** D1 said it was overloaded too often in one run: stop, and resume later. */
export class BusyStopError extends Error {}

/** Shortest wait after D1 says it is overloaded, for a run that writes much (busyStop). */
export const BUSY_WAIT_MS = 60_000;
/** The overloaded answer of one run that ends it. */
export const BUSY_STOPS_AT = 3;

/**
 * For a long run that must not add to a busy database (chief, 2026-12-24): calls made through the
 * returned function wait a minute after an overloaded answer and try again; the third such answer
 * of the run, on whatever call, throws BusyStopError. `fn` must be safe to repeat, and must not
 * retry an overload itself (withRetry's retryOverloaded: false).
 */
export function busyStop({ waitMs = BUSY_WAIT_MS, stopsAt = BUSY_STOPS_AT, pause = sleep } = {}) {
  let busy = 0;
  return async (label, fn) => {
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        if (!isOverloaded(err)) throw err;
        busy++;
        if (busy >= stopsAt)
          throw new BusyStopError(`the database was busy ${busy} times in this run`);
        process.stderr.write(
          `${label}: the database is busy (${busy} of ${stopsAt}), waiting ${waitMs / 1000} s\n`,
        );
        await pause(waitMs);
      }
    }
  };
}

/** Last resort for a script: show the stack of anything uncaught (a bare "Node.js v22" hides it). */
export function logUncaught() {
  for (const event of ["unhandledRejection", "uncaughtException"]) {
    process.on(event, (err) => {
      process.stderr.write(`${event}: ${String(err?.stack ?? err)}\n`);
      process.exit(1);
    });
  }
  process.on("exit", (code) => {
    if (code !== 0)
      process.stderr.write(
        `exit ${code} at stage "${runState.stage}"${runState.detail ? ` (${runState.detail})` : ""}, failed api attempts so far: ${retryStats.failedAttempts}\n`,
      );
  });
}

/**
 * Liveness for a watchdog (essentials-wave.mjs): when this script runs as a child with an IPC
 * channel, it sends `{ beat, ...status() }` every `ms` and whenever `notify()` is called. A beat is
 * sent from a timer, so a process whose event loop is blocked (synchronous work no abort or
 * deadline can interrupt) stops beating, and the parent kills it. Without a channel: a no-op.
 */
export function startHeartbeat(status, ms = 10_000) {
  const send = () => {
    if (!process.send || !process.connected) return;
    process.send({ beat: Date.now(), ...status() }, () => {
      // the parent went away: nothing to tell it
    });
  };
  send();
  const timer = setInterval(send, ms);
  timer.unref();
  // Never keep the process alive for the channel alone.
  process.channel?.unref?.();
  return { notify: send, stop: () => clearInterval(timer) };
}
