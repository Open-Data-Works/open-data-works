import type { MiddlewareHandler } from "hono";
import { createLogger } from "@open-data-works/logger";
import type { Env } from "../index.js";

const log = createLogger({ service: "gap-map-api" });

/** The Rate Limiting bindings declared in wrangler.toml; a missing one falls back to the isolate limiter. */
export type LimiterBinding =
  | "SEARCH_LIMITER"
  | "PROFILE_LIMITER"
  | "AGENDA_LIMITER"
  | "EXPORT_LIMITER"
  | "COVERAGE_LIMITER"
  | "EVENTS_LIMITER"
  | "EXPLORE_LIMITER"
  | "EXPLORE_REQUEST_LIMITER"
  | "REPORTS_LIMITER";

/**
 * Rate limit for the public read routes. With the Cloudflare Rate Limiting binding for the route
 * (wrangler.toml [[ratelimits]]; counts per Cloudflare location, approximate) the binding decides.
 * Without one, or if the binding throws, a fixed window kept in the isolate's memory does: a cap,
 * not a guarantee, since every isolate counts on its own. The routes' own work is also bounded
 * (search returns ≤ 20 rows, an export is one government).
 */
export const PUBLIC_WINDOW_MS = 60_000;
/** Distinct clients tracked at once; past it the oldest windows are dropped. */
export const PUBLIC_MAX_TRACKED = 5_000;

interface Window {
  start: number;
  count: number;
}
const windows = new Map<string, Window>();

export function resetPublicLimits(): void {
  windows.clear();
}

export function publicLimit(
  bucket: string,
  perMinute: number,
  binding?: LimiterBinding,
  now: () => number = Date.now,
): MiddlewareHandler<{ Bindings: Env }> {
  return async (c, next) => {
    const ip = c.req.header("cf-connecting-ip") ?? "unknown";
    const limiter = binding ? c.env[binding] : undefined;
    if (limiter) {
      try {
        const { success } = await limiter.limit({ key: ip });
        if (!success) {
          c.header("Retry-After", "30");
          return c.json({ error: "Too many requests. Try again shortly." }, 429);
        }
        await next();
        return;
      } catch (err) {
        log.warn("rate limit binding failed; using the isolate limiter", {
          error: err,
          error_kind: "rate_limit_binding",
          count: 1,
        });
      }
    }
    const key = `${bucket}:${ip}`;
    const t = now();
    let w = windows.get(key);
    if (!w || t - w.start >= PUBLIC_WINDOW_MS) {
      if (windows.size >= PUBLIC_MAX_TRACKED) {
        for (const [k, v] of windows) {
          if (t - v.start >= PUBLIC_WINDOW_MS || windows.size >= PUBLIC_MAX_TRACKED)
            windows.delete(k);
          if (windows.size < PUBLIC_MAX_TRACKED * 0.9) break;
        }
      }
      w = { start: t, count: 0 };
      windows.set(key, w);
    }
    w.count++;
    if (w.count > perMinute) {
      const retry = Math.max(1, Math.ceil((w.start + PUBLIC_WINDOW_MS - t) / 1000));
      c.header("Retry-After", String(retry));
      return c.json({ error: "Too many requests. Try again shortly." }, 429);
    }
    await next();
  };
}
