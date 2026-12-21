// D1's own back-pressure. When the database is busy (many writers within its 10-second
// accounting window) a query fails with "D1_ERROR: D1 DB is overloaded. Too many resources
// consumed within a 10 second window." Until 2026-12-21 that reached callers as a bare 500. The
// meetings discovery loads hit it in bursts, and the same bursts failed an essentials auto-requeue.
// The api now answers it as a 503 with error_kind db_overloaded and a Retry-After. The scripts'
// withRetry (scripts/lib/retry.mjs) then waits longer, with jitter, so writers back off instead of
// retrying in step. (isD1Overloaded first served the Census BPS loader, error 7429 included.)

/** error_kind of a 503 the api answers when D1 reports it is overloaded. */
export const D1_OVERLOADED_KIND = "db_overloaded";

/** Seconds the api asks a caller to wait after D1 reports it is overloaded (its window is 10 s). */
export const D1_OVERLOADED_RETRY_AFTER_S = 10;

/** D1 is overloaded or rate limiting (error 7429): worth a retry after a pause. */
export function isD1Overloaded(err: unknown): boolean {
  const m = String((err as { message?: unknown })?.message ?? err);
  return /\b7429\b|overloaded|too many requests/i.test(m);
}
