// R2 puts that ride out Cloudflare's own transient failures. R2 answers a put now and then with
// "We encountered an internal error. Please try again. (10001)" (seen on
// POST /admin/meetings/responses, 2026-12-09 23:22Z), which reached the caller as an unhandled
// 500. A put of the same bytes to the same key is safe to repeat, so it is tried once more after a
// short wait; a second failure is an R2TransientError, which the api answers with a 503
// (error_kind r2_transient) that the scripts' withRetry tries again later.
//
// Known gap: an R2 error does not prove nothing was written. A retried request may name a new key
// (recordMeetingSnapshot's filename carries the time to the second), so a put that failed to
// answer but did land leaves an object in civic-sources with no source_snapshots row. The database
// stays consistent (nothing is registered before a put answers); such strays are rare and
// harmless, and a sweep for R2 objects without a snapshot would find them.

/** R2's code for an internal error on its side ("Please try again"). */
export const R2_INTERNAL_ERROR_CODE = 10001;
/** Wait before the one retry. */
export const R2_RETRY_WAIT_MS = 500;

/** The put failed twice with R2's internal error: try the whole request again later. */
export class R2TransientError extends Error {
  readonly errorKind = "r2_transient";
  constructor(
    readonly key: string,
    override readonly cause: unknown,
  ) {
    super(`R2 put ${key} failed twice with an internal error (${R2_INTERNAL_ERROR_CODE})`);
    this.name = "R2TransientError";
  }
}

/** Whether an error thrown by an R2 call is R2's internal error (10001). */
export function isR2InternalError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(`(${R2_INTERNAL_ERROR_CODE})`);
}

/**
 * bucket.put, retried once after `waitMs` when R2 answers with its internal error. Any other error
 * is thrown as it is, at once.
 */
export async function putWithRetry(
  bucket: R2Bucket,
  key: string,
  value: ArrayBuffer | ArrayBufferView | string,
  options?: R2PutOptions,
  waitMs: number = R2_RETRY_WAIT_MS,
): Promise<R2Object | null> {
  try {
    return await bucket.put(key, value, options);
  } catch (err) {
    if (!isR2InternalError(err)) throw err;
  }
  await new Promise((r) => setTimeout(r, waitMs));
  try {
    return await bucket.put(key, value, options);
  } catch (err) {
    if (isR2InternalError(err)) throw new R2TransientError(key, err);
    throw err;
  }
}
