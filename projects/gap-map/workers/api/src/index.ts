import { Hono } from "hono";
import { cors } from "hono/cors";
import { prettyJSON } from "hono/pretty-json";
import { createLogger } from "@open-data-works/logger";
import {
  R2TransientError,
  D1_EXPORTING_KIND,
  D1_EXPORTING_RETRY_AFTER_S,
  D1_OVERLOADED_KIND,
  D1_OVERLOADED_RETRY_AFTER_S,
  isD1Exporting,
  isD1Overloaded,
  cleanupSiteEvents,
  processNextExport,
  purgeExports,
  runDailyReport,
  supersedeStaleEssentials,
  verifyEssentialsBatch,
  autoRequeueBatchSize,
  autoRequeueEssentials,
  isWebsiteMovesTick,
  runWebsiteMoves,
  websiteMovesLimit,
  isAutoRequeueTick,
  cronTurns,
  ensureTakedownMark,
  refreshCoverage,
  tickServers,
  verifyWebsiteCandidates,
  type Mailer,
} from "@gap-map/core";
import { nightlyResult, runNightlyStep } from "@gap-map/core/nightly-job";
import { storedFileStates } from "./bundled-files.js";
import adminRoute from "./routes/admin.js";
import eventsRoute from "./routes/events.js";
import exploreRoute from "./routes/explore.js";
import keyHashRoute from "./routes/key-hash.js";
import publicRoute from "./routes/public.js";
import reportsRoute from "./routes/reports.js";
import trustRoute from "./routes/trust.js";

const log = createLogger({ service: "gap-map-api" });

export interface Env {
  GAPMAP_DB: D1Database;
  /** Raw source files (R2 civic-sources). */
  SOURCES: R2Bucket;
  /** Emailed Explore exports (R2 civic-exports, wrangler.toml [[r2_buckets]]); requests/ holds the files. */
  EXPORTS?: R2Bucket;
  /**
   * Cloudflare Email Service send_email binding, restricted to the sender below. Optional: while it
   * is unset the Explore form says emailed exports are unavailable (nothing is stored or sent).
   */
  EMAIL?: Mailer;
  /** Sender of the export link (an address on the sending domain). */
  EXPORT_FROM?: string;
  /** Public origin of the site, for the download link. */
  PUBLIC_BASE_URL?: string;
  /** Workers AI (wrangler.toml [ai]): POST /admin/whisper-test and POST /admin/ai-read/*. */
  AI?: Ai;
  /** SHA-256 hashes of the accepted /admin/* keys, comma-separated (wrangler.toml [vars]). */
  ADMIN_KEY_SHA256?: string;
  /** Candidates the cron verifies per tick (wrangler.toml [vars]); "0" pauses the job. */
  WEBSITE_VERIFY_BATCH?: string;
  /**
   * Layer 2 locations the cron verifies per odd-minute tick (wrangler.toml [vars]); unset or "0"
   * pauses the job. One location per host per tick.
   */
  ESSENTIALS_VERIFY_BATCH?: string;
  /** The nightly public files (core/src/nightly-job.ts): "0" pauses the cron's nightly job. */
  NIGHTLY_EXPORT?: string;
  /** Locations per tick the cron sends back from the pre-guard cohorts; unset or 0 is off. */
  ESSENTIALS_AUTO_REQUEUE?: string;
  /** Governments per hourly run that follows moved websites (website-moves.ts); 0 or unset: off. */
  WEBSITE_MOVES?: string;
  /**
   * Trust pages (routes/trust.ts): "public" opens /status and /receipts/* to everyone. Unset (the
   * default) or any other value keeps them behind the admin key, so merging publishes nothing.
   */
  TRUST_PAGES?: string;
  /** Rate Limiting bindings for the public routes (wrangler.toml [[ratelimits]]); optional so tests and a first deploy work without them. */
  SEARCH_LIMITER?: RateLimit;
  PROFILE_LIMITER?: RateLimit;
  EXPORT_LIMITER?: RateLimit;
  COVERAGE_LIMITER?: RateLimit;
  /** Rate limit for POST /v1/events (the site's analytics beacon). */
  EVENTS_LIMITER?: RateLimit;
  /**
   * Restricted send_email binding for the daily analytics report (wrangler.toml [[send_email]]).
   * CI wires its destination from a secret and removes the binding when there is none; unset, the
   * report is recorded as `not_configured` in flow_runs and nothing is sent.
   */
  REPORT_EMAIL?: SendEmail;
  /** The report's destination, filled by CI together with the binding's (never in git). */
  REPORT_TO?: string;
  /** The report's sender: an address on the zone that has Email Routing (wrangler.toml [vars]). */
  REPORT_FROM?: string;
  EXPLORE_LIMITER?: RateLimit;
  EXPLORE_REQUEST_LIMITER?: RateLimit;
  /** Rate limit for POST /v1/reports (the site's Report sheet). */
  REPORTS_LIMITER?: RateLimit;
}

export const app = new Hono<{ Bindings: Env }>();

app.use("*", cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"] }));
app.use("*", prettyJSON());

app.get("/", (c) => c.json({ name: "gap-map API", status: "rebuilding (Goal 1 reset)" }));

// Deep health check — touches every binding so failures surface here.
app.get("/health", async (c) => {
  const checks: Record<string, { ok: boolean; detail?: string }> = {};
  try {
    await c.env.GAPMAP_DB.prepare("SELECT 1").run();
    checks["d1"] = { ok: true };
  } catch (err) {
    checks["d1"] = { ok: false, detail: String(err) };
  }
  const allOk = Object.values(checks).every((ch) => ch.ok);
  return c.json(
    {
      status: allOk ? "ok" : "degraded",
      checks,
      // Does not turn the check red: a new pin always deploys before its file is stored.
      stored_files: await storedFileStates(c.env),
      ts: new Date().toISOString(),
    },
    allOk ? 200 : 503,
  );
});

app.route("/v1/key-hash", keyHashRoute);
app.route("/v1/events", eventsRoute);
app.route("/v1/explore", exploreRoute);
app.route("/v1/reports", reportsRoute);
app.route("/v1", publicRoute);
app.route("/admin", adminRoute);
app.route("/", trustRoute);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  // R2's internal error twice in a row (core putWithRetry): nothing was stored, so the caller
  // tries the same request again later (the scripts' withRetry retries a 503).
  if (err instanceof R2TransientError) {
    log.warn("r2 put failed twice", {
      error: err,
      error_kind: err.errorKind,
      path: c.req.path,
      method: c.req.method,
    });
    c.header("Retry-After", "30");
    return c.json(
      { error: "storage is briefly unavailable; try again", error_kind: err.errorKind },
      503,
    );
  }
  // D1's own back-pressure (core d1-overload.ts): nothing failed for good, the caller waits and
  // tries again (the scripts' withRetry backs off longer, with jitter, on db_overloaded).
  if (isD1Overloaded(err)) {
    log.warn("d1 overloaded", {
      error: err,
      error_kind: D1_OVERLOADED_KIND,
      path: c.req.path,
      method: c.req.method,
    });
    c.header("Retry-After", String(D1_OVERLOADED_RETRY_AFTER_S));
    return c.json(
      { error: "the database is busy; try again shortly", error_kind: D1_OVERLOADED_KIND },
      503,
    );
  }
  // The daily backup: over in a few minutes, and nothing the caller sent was used.
  if (isD1Exporting(err)) {
    log.warn("d1 is being exported", {
      error: err,
      error_kind: D1_EXPORTING_KIND,
      path: c.req.path,
      method: c.req.method,
    });
    c.header("Retry-After", String(D1_EXPORTING_RETRY_AFTER_S));
    return c.json(
      {
        error: "The directory is making its daily backup. Try again in a few minutes.",
        error_kind: D1_EXPORTING_KIND,
      },
      503,
    );
  }
  log.error("unhandled error", { error: err, path: c.req.path, method: c.req.method });
  return c.json({ error: "Internal server error" }, 500);
});

/** Website candidates per cron tick when WEBSITE_VERIFY_BATCH is unset. */
export const DEFAULT_VERIFY_BATCH = 40;

/** Layer 2 locations per cron tick when ESSENTIALS_VERIFY_BATCH is unset: none (paused). */
export const DEFAULT_ESSENTIALS_VERIFY_BATCH = 0;
/** Most locations one tick may verify: each costs about 5 subrequests and 10 D1 queries. */
export const MAX_ESSENTIALS_VERIFY_BATCH = 40;

export function essentialsVerifyBatchSize(env: Pick<Env, "ESSENTIALS_VERIFY_BATCH">): number {
  const n = Number.parseInt(env.ESSENTIALS_VERIFY_BATCH ?? "", 10);
  return Number.isInteger(n) && n >= 0
    ? Math.min(n, MAX_ESSENTIALS_VERIFY_BATCH)
    : DEFAULT_ESSENTIALS_VERIFY_BATCH;
}

/**
 * Odd minutes belong to layer 2's verification (the even ones, with the website re-checks at :00,
 * :10, …, to lane A's): the two jobs never share one invocation's query and subrequest budget.
 */
export function isEssentialsVerifyTick(scheduledTime: number): boolean {
  return new Date(scheduledTime).getUTCMinutes() % 2 === 1;
}

/** Every Nth minute the cron also tops up an empty queue with verdicts due a re-check. */
export const RECHECK_EVERY_MINUTES = 10;

export function verifyBatchSize(env: Pick<Env, "WEBSITE_VERIFY_BATCH">): number {
  const n = Number.parseInt(env.WEBSITE_VERIFY_BATCH ?? "", 10);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_VERIFY_BATCH;
}

/**
 * Once a day (UTC) the cron also runs layer 2's stale sweep (supersedeStaleEssentials): rows of
 * websites lane A withdrew or replaced that day go `stale`, and websites it put back are
 * re-derived. SQL only, no fetches, so lane A's fetch budget is untouched; lane B's own table is
 * the only one written. Away from the 04:00 D1 backup.
 */
export const STALE_SWEEP_UTC = { hour: 5, minute: 17 } as const;
/**
 * Governments per sweep page and pages per daily run. A page costs up to ~4 D1 queries per
 * government (update + log, re-derive + log), so 4 × 50 stays under the 1,000 queries one Worker
 * invocation may make; that minute's verify tick is skipped for the same reason. Anything left
 * waits for the next day (or essentials-stale.mjs / the next wave).
 */
export const STALE_SWEEP_PAGE = 50;
export const STALE_SWEEP_MAX_PAGES = 4;

export function isStaleSweepTick(scheduledTime: number): boolean {
  const t = new Date(scheduledTime);
  return t.getUTCHours() === STALE_SWEEP_UTC.hour && t.getUTCMinutes() === STALE_SWEEP_UTC.minute;
}

async function staleSweep(db: D1Database): Promise<void> {
  const total = { stale_governments: 0, stale_cells: 0, stale_found: 0, restored_governments: 0 };
  let more = true;
  for (let page = 0; more && page < STALE_SWEEP_MAX_PAGES; page++) {
    const r = await supersedeStaleEssentials(db, { reason: "daily-cron", limit: STALE_SWEEP_PAGE });
    total.stale_governments += r.stale_governments;
    total.stale_cells += r.stale_cells;
    total.stale_found += r.stale_found;
    total.restored_governments += r.restored_governments;
    more = r.more;
  }
  log.info("essentials stale sweep (cron)", { ...total, more, count: total.stale_cells });
}

/**
 * The nightly public data files (core/src/nightly-job.ts) start at 04:45 UTC, after the 04:00 backup
 * window and away from the 05:17 sweep and the 06:07 clean-up. A run then advances one bounded step
 * per minute until it publishes; a step that works keeps that minute's budget (like the sweep),
 * and a minute with no run, or one step already running, costs one R2 read.
 */
export const NIGHTLY_EXPORT_START_UTC = { hour: 4, minute: 45 } as const;

export function isNightlyStartTick(scheduledTime: number): boolean {
  const t = new Date(scheduledTime);
  return (
    t.getUTCHours() === NIGHTLY_EXPORT_START_UTC.hour &&
    t.getUTCMinutes() === NIGHTLY_EXPORT_START_UTC.minute
  );
}

/**
 * The 04:45 tick, and every minute after it for two hours: the run starts on the first of them
 * that has not yet checked today (core: `daily`), so a missed tick or a failed start is retried.
 */
export const NIGHTLY_START_WINDOW_MINUTES = 120;
export function isNightlyStartWindow(scheduledTime: number): boolean {
  const t = new Date(scheduledTime);
  const since =
    (t.getUTCHours() - NIGHTLY_EXPORT_START_UTC.hour) * 60 +
    t.getUTCMinutes() -
    NIGHTLY_EXPORT_START_UTC.minute;
  return since >= 0 && since < NIGHTLY_START_WINDOW_MINUTES;
}

/** Returns true when it used the minute (the other jobs are skipped), false to carry on. */
async function nightlyTick(controller: ScheduledController, env: Env): Promise<boolean> {
  if (!env.EXPORTS || env.NIGHTLY_EXPORT === "0") return false;
  try {
    const out = await runNightlyStep(
      { db: env.GAPMAP_DB, bucket: env.EXPORTS, now: () => new Date(controller.scheduledTime) },
      {
        start: isNightlyStartWindow(controller.scheduledTime),
        daily: true,
      },
    );
    if (out.status === "idle" || out.status === "busy") return false;
    if (out.status === "refused") {
      log.error("nightly export refused", { error_kind: "nightly_refused", reason: out.reason });
    } else if (out.status === "abandoned") {
      log.error("nightly export run abandoned", { error_kind: "nightly_abandoned", ...out });
    } else {
      if (out.status === "published" && out.failed)
        log.error("nightly export: packs left at their last build", {
          error_kind: "nightly_pack_failed",
          failed: out.failed,
        });
      log.info("nightly export", { ...out, count: 1 });
    }
    return true;
  } catch (err) {
    // A failed step leaves the run's state for the next minute; it must not also starve the other
    // jobs for as long as the failure lasts.
    log.error("nightly export step failed", { error: err, error_kind: "nightly_export" });
    return false;
  }
}

/**
 * Site analytics (core/src/site-events.ts), both SQL/e-mail only, each on its own minute so the
 * verify tick's budget is untouched elsewhere: the 90-day roll-up at 06:07 UTC (away from the 04:00
 * backup and the 05:17 sweep) and the daily report from 13:00 UTC, retried each minute until 13:09
 * if sending fails (a settled day is not repeated, see runDailyReport).
 */
export const ANALYTICS_CLEANUP_UTC = { hour: 6, minute: 7 } as const;
export const ANALYTICS_REPORT_UTC = { hour: 13, firstMinute: 0, lastMinute: 9 } as const;

export function isAnalyticsCleanupTick(scheduledTime: number): boolean {
  const t = new Date(scheduledTime);
  return (
    t.getUTCHours() === ANALYTICS_CLEANUP_UTC.hour &&
    t.getUTCMinutes() === ANALYTICS_CLEANUP_UTC.minute
  );
}

export function isAnalyticsReportTick(scheduledTime: number): boolean {
  const t = new Date(scheduledTime);
  return (
    t.getUTCHours() === ANALYTICS_REPORT_UTC.hour &&
    t.getUTCMinutes() >= ANALYTICS_REPORT_UTC.firstMinute &&
    t.getUTCMinutes() <= ANALYTICS_REPORT_UTC.lastMinute
  );
}

/** The report's sender, or null when no destination is wired (REPORT_EMAIL and REPORT_TO). */
export function reportSender(
  env: Pick<Env, "REPORT_EMAIL" | "REPORT_TO" | "REPORT_FROM">,
): ((subject: string, text: string) => Promise<void>) | null {
  const { REPORT_EMAIL: mail, REPORT_TO: to } = env;
  if (!mail || !to || to.includes("PLACEHOLDER")) return null;
  const from = env.REPORT_FROM ?? "reports@opendataworks.org";
  return async (subject, text) => {
    await mail.send({ from: { name: "Open Data Works", email: from }, to, subject, text });
  };
}

/** Returns true when it used the minute (the verify tick is skipped), false to carry on. */
async function analyticsTick(controller: ScheduledController, env: Env): Promise<boolean> {
  if (isAnalyticsCleanupTick(controller.scheduledTime)) {
    try {
      const r = await cleanupSiteEvents(env.GAPMAP_DB, new Date(controller.scheduledTime));
      log.info("site events cleanup (cron)", { ...r, count: r.deleted });
    } catch (err) {
      log.error("site events cleanup failed", { error: err, error_kind: "events_cleanup" });
    }
    return true;
  }
  if (isAnalyticsReportTick(controller.scheduledTime)) {
    try {
      const hidden = Object.entries(await storedFileStates(env))
        .filter(([, state]) => state !== "ok")
        .map(([name, state]) => `${name}: ${state}`);
      const nightly =
        env.EXPORTS && env.NIGHTLY_EXPORT !== "0"
          ? await nightlyResult(env.EXPORTS, new Date(controller.scheduledTime)).catch((err) => ({
              status: "NOT KNOWN",
              note: String(err).slice(0, 200),
              problem: true,
            }))
          : null;
      const r = await runDailyReport(
        env.GAPMAP_DB,
        reportSender(env),
        new Date(controller.scheduledTime),
        hidden,
        nightly,
      );
      if (nightly?.problem)
        log.error("the nightly public files need a look", {
          ...nightly,
          error_kind: "nightly_result",
        });
      if (r.status === "already_done") return false; // settled earlier today: verify as usual
      if (hidden.length)
        log.error("a stored file needs a look", {
          files: hidden.join(", "),
          error_kind: "stored_file",
        });
      for (const t of r.takedowns ?? [])
        log.error("a name removed on request needs a look", { ...t, error_kind: "takedown_check" });
      if (r.status === "failed") {
        log.error("analytics report failed", {
          error: r.error,
          error_kind: "analytics_report",
          day: r.day,
        });
      } else {
        log.info("analytics report", { status: r.status, day: r.day, count: r.events ?? 0 });
        if (r.status === "not_configured") {
          log.warn("analytics report has no destination wired", {
            error_kind: "analytics_report_not_configured",
            day: r.day,
          });
        }
      }
    } catch (err) {
      log.error("analytics report errored", { error: err, error_kind: "analytics_report" });
    }
    return true;
  }
  return false;
}

/** Default sender and site origin for emailed exports (overridable by EXPORT_FROM / PUBLIC_BASE_URL). */
export const DEFAULT_EXPORT_FROM = "Open Data Works <exports@mail.opendataworks.org>";
export const DEFAULT_PUBLIC_BASE_URL = "https://opendataworks.org";
/** Expired export files and rows past retention are purged at this minute of each hour. */
export const EXPORT_PURGE_MINUTE = 31;

/**
 * Explore exports: one request per tick (build, send, clear the email), and hourly housekeeping.
 * Skipped entirely, with no query, while the bucket or the send_email binding is missing.
 */
async function exploreExports(env: Env, minute: number): Promise<void> {
  if (!env.EXPORTS || !env.EMAIL) return;
  try {
    const out = await processNextExport({
      db: env.GAPMAP_DB,
      bucket: env.EXPORTS,
      mailer: env.EMAIL,
      baseUrl: env.PUBLIC_BASE_URL ?? DEFAULT_PUBLIC_BASE_URL,
      from: env.EXPORT_FROM ?? DEFAULT_EXPORT_FROM,
    });
    if (out.processed && out.error_kind) {
      // A mail error can quote the recipient, so log its name and a redacted message, never the error.
      const e = out.error;
      log.error("export request failed", {
        error_name: e instanceof Error ? e.name : typeof e,
        error_message: redactEmails(e instanceof Error ? e.message : String(e)),
        error_kind: out.error_kind,
        status: out.status,
      });
    } else if (out.processed) {
      log.info("export request sent", { count: 1 });
    }
  } catch (err) {
    log.error("export step failed", { error: err, error_kind: "explore_exports" });
  }
  // Housekeeping is its own step: a failed send must not skip the hourly purge.
  if (minute !== EXPORT_PURGE_MINUTE) return;
  try {
    const purged = await purgeExports(env.GAPMAP_DB, env.EXPORTS);
    if (purged.files > 0 || purged.rows > 0) {
      log.info("export purge", { ...purged, count: purged.files + purged.rows });
    }
  } catch (err) {
    log.error("export purge failed", { error: err, error_kind: "explore_purge" });
  }
}

/** Replace anything address-shaped in a message before it is logged. */
export function redactEmails(text: string): string {
  return text.replace(/[^\s@<>"',;]+@[^\s@<>"',;]+/g, "[email]").slice(0, 300);
}

/** The day's coverage counts (core/src/stored-coverage.ts). True when it used the minute. */
async function coverageTick(controller: ScheduledController, env: Env): Promise<boolean> {
  if (!env.EXPORTS) return false;
  try {
    const now = new Date(controller.scheduledTime);
    if (!(await refreshCoverage(env.GAPMAP_DB, env.EXPORTS, now))) return false;
    log.info("coverage counted", { count: 1 });
    return true;
  } catch (err) {
    log.error("coverage count failed", { error: err, error_kind: "coverage_count" });
    return false; // as nightlyTick: a lasting failure must not starve the other jobs
  }
}

/** Hourly: the site shows no kept page without the time of the latest takedown. */
async function takedownMarkTick(controller: ScheduledController, env: Env): Promise<void> {
  const now = new Date(controller.scheduledTime);
  if (!env.EXPORTS || now.getUTCMinutes() !== 13) return;
  try {
    await ensureTakedownMark(env.EXPORTS, now);
  } catch (err) {
    log.error("takedown time not stored", { error: err, error_kind: "takedown_mark" });
  }
}

/** Cron: drain the website-candidate backlog one bounded batch per tick. */
export async function scheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  ctx.waitUntil(takedownMarkTick(controller, env));
  if (isStaleSweepTick(controller.scheduledTime)) {
    const sweep = staleSweep(env.GAPMAP_DB).catch((err: unknown) => {
      log.error("essentials stale sweep failed", { error: err, error_kind: "essentials_stale" });
    });
    ctx.waitUntil(sweep);
    await sweep;
    return; // this minute's query budget is the sweep's; verification resumes next tick
  }
  if (await analyticsTick(controller, env)) return;
  if (await coverageTick(controller, env)) return;
  if (await nightlyTick(controller, env)) return;
  const requeueLimit = autoRequeueBatchSize(env);
  if (requeueLimit > 0 && isAutoRequeueTick(controller.scheduledTime)) {
    const refill = autoRequeueEssentials(env.GAPMAP_DB, { limit: requeueLimit })
      .then((r) => {
        if (r.enough) return false;
        log.info("essentials auto-requeue tick", { ...r, count: r.requeued });
        return true;
      })
      .catch((err: unknown) => {
        log.error("essentials auto-requeue failed", {
          error: err,
          error_kind: "essentials_auto_requeue",
        });
        return true;
      });
    ctx.waitUntil(refill);
    // Only a tick that did work keeps this minute's query budget; a count alone costs one query.
    if (await refill) return;
  }
  const minute = new Date(controller.scheduledTime).getUTCMinutes();
  await exploreExports(env, minute);
  const movesLimit = websiteMovesLimit(env);
  if (movesLimit > 0 && isWebsiteMovesTick(controller.scheduledTime)) {
    const { serverOf, stats } = tickServers();
    const { busyServer, runsOn, finish } = await cronTurns(env.GAPMAP_DB);
    const job = runWebsiteMoves(env.GAPMAP_DB, env.SOURCES, {
      limit: movesLimit,
      verify: { serverOf, busyServer, runsOn },
    })
      .then((r) => {
        const { rechecked, postponed, skipped } = r.forwarded;
        const did =
          rechecked + postponed + skipped + r.moves.followed + r.moves.skipped + r.sourcesMoved;
        if (did > 0) log.info("website moves tick", { ...r, count: did });
        return rechecked + postponed > 0;
      })
      .catch((err: unknown) => {
        log.error("website moves tick failed", { error: err, error_kind: "website_moves" });
        return true;
      })
      .finally(() => finish(stats));
    ctx.waitUntil(job);
    if (await job) return; // this minute's requests were the re-checks'
  }
  const essentialsLimit = essentialsVerifyBatchSize(env);
  if (essentialsLimit > 0 && isEssentialsVerifyTick(controller.scheduledTime)) {
    const { serverOf, stats } = tickServers();
    const { busyServer, runsOn, finish } = await cronTurns(env.GAPMAP_DB);
    const job = verifyEssentialsBatch(env.GAPMAP_DB, env.SOURCES, {
      limit: essentialsLimit,
      serverOf,
      busyServer,
      runsOn,
    })
      .then((summary) => {
        if (summary.outage) {
          log.warn("essentials verify tick: outage, nothing reported", {
            ...summary,
            error_kind: "essentials_verify_outage",
          });
        } else if (summary.queued > 0) {
          log.info("essentials verify tick", { ...summary, ...stats, count: summary.checked });
        }
        return summary.queued;
      })
      .catch((err: unknown) => {
        log.error("essentials verify tick failed", { error: err, error_kind: "essentials_verify" });
        return 0;
      })
      .finally(() => finish(stats));
    ctx.waitUntil(job);
    // An empty queue costs the website job nothing: it runs in the same minute.
    if ((await job) > 0) return;
  }
  const limit = verifyBatchSize(env);
  if (limit === 0) return;
  const recheckStale = minute % RECHECK_EVERY_MINUTES === 0;
  const { serverOf, stats } = tickServers();
  const { busyServer, runsOn, finish } = await cronTurns(env.GAPMAP_DB);
  // Between re-checks the queue is read the cheap way (QUICK_PENDING_SQL).
  const run = verifyWebsiteCandidates(env.GAPMAP_DB, env.SOURCES, {
    limit,
    recheckStale,
    quickClaim: !recheckStale,
    serverOf,
    busyServer,
    runsOn,
  })
    .then((summary) => {
      if (
        summary.checked > 0 ||
        summary.reclaimed > 0 ||
        summary.blockedByRobots > 0 ||
        summary.outOfTime > 0
      ) {
        log.info("website verify tick", { ...summary, ...stats, count: summary.checked });
      }
      if (summary.held > 0) {
        log.warn("website withdrawals held for review: the day's cap is spent", {
          count: summary.held,
          error_kind: "withdrawal_cap",
        });
      }
    })
    .catch((err: unknown) => {
      log.error("website verify tick failed", { error: err, error_kind: "website_verify" });
    })
    .finally(() => finish(stats));
  ctx.waitUntil(run);
  await run;
}

export { SiteRefusals } from "./site-refusals.js";
export default { fetch: app.fetch, scheduled } satisfies ExportedHandler<Env>;
