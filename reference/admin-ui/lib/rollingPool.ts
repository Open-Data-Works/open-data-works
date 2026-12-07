/**
 * Generic bounded-concurrency worker pool that never blocks on a batch
 * boundary. The bug this replaces: fetch a page of N candidates from the
 * server, run a concurrent pool over just that page, `Promise.all` the whole
 * page before fetching the next one. A handful of slow/stalled items near the
 * end of a page drags concurrency down to whatever's left, idling the rest of
 * the pool, until the entire page drains — even though fresh work is one
 * cheap fetch away. Here, `fetchNextBatch` only refills a shared queue; each
 * worker pulls its next item the moment it finishes, independent of every
 * other worker or page boundary. Reusable across scanAll/rescanSelected today
 * and any future bulk flow (e.g. meetings_extraction).
 * @module
 */

export interface RollingPoolOptions<T> {
  concurrency: number;
  /**
   * Returns the next page of work. Return `null`/`undefined` when there is
   * truly nothing left — that's the ONLY signal that stops the pool. Return
   * `[]` for "nothing NEW right now, keep going" (see note below); returning
   * `null` here instead would end the run early.
   */
  fetchNextBatch: () => Promise<T[] | null | undefined>;
  onItem: (item: T) => Promise<void>;
  isCancelled?: () => boolean;
  /**
   * Called after each item completes, with the running count of items done so
   * far. No `total` param — the pool has no idea how many items exist ahead
   * of time (`fetchNextBatch` may keep returning more), so callers that know
   * a total (e.g. `selected.length`, or `stats.scannable_remaining`) track and
   * display it themselves alongside this count.
   */
  onProgress?: (done: number) => void;
}

/** Backoff between empty-but-not-exhausted refetches, so a caller whose
 * source query re-includes still-in-flight items (see rollingPool callers —
 * they dedupe by id) doesn't hammer the API in a tight loop. */
const RETRY_BACKOFF_MS = 250;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runRollingPool<T>(opts: RollingPoolOptions<T>): Promise<void> {
  const concurrency = Math.max(1, Math.floor(opts.concurrency));
  const queue: T[] = [];
  let exhausted = false;
  let fetching: Promise<void> | null = null;
  let done = 0;

  // Only one fetch in flight at a time — concurrent workers hitting empty
  // queue simultaneously share the same in-flight promise instead of each
  // requesting their own page.
  const ensureBuffer = (): Promise<void> => {
    if (fetching) return fetching;
    if (exhausted || queue.length > 0) return Promise.resolve();
    fetching = opts
      .fetchNextBatch()
      .then((batch) => {
        if (batch == null) {
          exhausted = true;
        } else if (batch.length > 0) {
          queue.push(...batch);
        }
        // batch === [] falls through: not exhausted, nothing added — the
        // worker loop backs off and retries.
      })
      .finally(() => {
        fetching = null;
      });
    return fetching;
  };

  const worker = async () => {
    for (;;) {
      if (opts.isCancelled?.()) return;
      if (queue.length === 0 && !exhausted) {
        await ensureBuffer();
        if (queue.length === 0 && !exhausted) await sleep(RETRY_BACKOFF_MS);
      }
      if (queue.length === 0) {
        if (exhausted) return;
        continue; // just backed off; re-check
      }
      const item = queue.shift();
      if (item === undefined) continue;
      // Prefetch the next page before the buffer runs dry, so a worker
      // finishing an item never has to wait on a fetch that could have
      // already been in flight.
      if (queue.length < concurrency && !exhausted) void ensureBuffer();
      await opts.onItem(item);
      done++;
      opts.onProgress?.(done);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}
