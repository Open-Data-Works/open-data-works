// Calls to the api from the lane-B scripts: a gateway hiccup or a deploy in flight (HTML 502,
// a reset connection, a Worker restart) must not crash a long run and lose the pages it fetched.
// Retries transient failures with a growing pause; a 4xx (other than 429) is the caller's bug
// and is thrown at once. Every attempt that fails is logged to stderr as ONE line (status and the
// start of the message), and counted in `retryStats` for the scripts' printed totals.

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

export async function withRetry(
  label,
  fn,
  { tries = 4, pauseMs = 5000, attemptMs = 150_000 } = {},
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withDeadline(fn(), attemptMs, label);
    } catch (err) {
      const last = attempt >= tries || !isTransient(err);
      retryStats.failedAttempts++;
      const reason = `${String(err?.message ?? err)
        .replace(/\s+/g, " ")
        .slice(0, 240)}${err?.cause?.code ? ` (${err.cause.code})` : ""}`;
      process.stderr.write(
        `${label}: attempt ${attempt}/${tries} failed${last ? " (giving up)" : ""}: ${reason}\n`,
      );
      if (last) throw err;
      await sleep(pauseMs * 3 ** (attempt - 1));
    }
  }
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
