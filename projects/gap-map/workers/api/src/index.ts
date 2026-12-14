import { Hono } from "hono";
import { cors } from "hono/cors";
import { prettyJSON } from "hono/pretty-json";
import { createLogger } from "@open-data-works/logger";
import { R2TransientError, supersedeStaleEssentials, verifyWebsiteCandidates } from "@gap-map/core";
import adminRoute from "./routes/admin.js";
import keyHashRoute from "./routes/key-hash.js";
import publicRoute from "./routes/public.js";
import trustRoute from "./routes/trust.js";

const log = createLogger({ service: "gap-map-api" });

export interface Env {
  GAPMAP_DB: D1Database;
  /** Raw source files (R2 civic-sources). */
  SOURCES: R2Bucket;
  /** Workers AI (wrangler.toml [ai]): POST /admin/whisper-test and POST /admin/ai-read/*. */
  AI?: Ai;
  /** SHA-256 hashes of the accepted /admin/* keys, comma-separated (wrangler.toml [vars]). */
  ADMIN_KEY_SHA256?: string;
  /** Candidates the cron verifies per tick (wrangler.toml [vars]); "0" pauses the job. */
  WEBSITE_VERIFY_BATCH?: string;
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
    { status: allOk ? "ok" : "degraded", checks, ts: new Date().toISOString() },
    allOk ? 200 : 503,
  );
});

app.route("/v1/key-hash", keyHashRoute);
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
  log.error("unhandled error", { error: err, path: c.req.path, method: c.req.method });
  return c.json({ error: "Internal server error" }, 500);
});

/** Website candidates per cron tick when WEBSITE_VERIFY_BATCH is unset. */
export const DEFAULT_VERIFY_BATCH = 40;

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

/** Cron: drain the website-candidate backlog one bounded batch per tick. */
export async function scheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  if (isStaleSweepTick(controller.scheduledTime)) {
    const sweep = staleSweep(env.GAPMAP_DB).catch((err: unknown) => {
      log.error("essentials stale sweep failed", { error: err, error_kind: "essentials_stale" });
    });
    ctx.waitUntil(sweep);
    await sweep;
    return; // this minute's query budget is the sweep's; verification resumes next tick
  }
  const limit = verifyBatchSize(env);
  if (limit === 0) return;
  const minute = new Date(controller.scheduledTime).getUTCMinutes();
  const recheckStale = minute % RECHECK_EVERY_MINUTES === 0;
  const run = verifyWebsiteCandidates(env.GAPMAP_DB, env.SOURCES, { limit, recheckStale })
    .then((summary) => {
      if (summary.checked > 0 || summary.reclaimed > 0) {
        log.info("website verify tick", { ...summary, count: summary.checked });
      }
    })
    .catch((err: unknown) => {
      log.error("website verify tick failed", { error: err, error_kind: "website_verify" });
    });
  ctx.waitUntil(run);
  await run;
}

export default { fetch: app.fetch, scheduled } satisfies ExportedHandler<Env>;
