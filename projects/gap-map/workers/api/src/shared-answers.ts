import type { Context } from "hono";

/** How long an answer is reused: here, and at the edge by the site worker (s-maxage). */
export const SHARED_ANSWER_MS = 5 * 60 * 1000;
export const SHARED_ANSWER_CACHE_CONTROL = `public, max-age=60, s-maxage=${SHARED_ANSWER_MS / 1000}`;
/** Answers kept per isolate; past it the oldest go. */
export const SHARED_ANSWERS_MAX = 500;
/**
 * A read running longer than this is given up on, and one of those waiting starts another. Longer
 * than two D1 statements at their 30 s limit (a search can be two), so a slow database is never
 * asked twice for the same answer.
 */
export const SHARED_WAIT_MS = 65_000;

/** Every SharedAnswers made, so tests can start clean. */
const all = new Set<SharedAnswers<unknown>>();
export function resetSharedAnswers(): void {
  for (const s of all) s.clear();
}

/**
 * One isolate's answers by key: identical requests at the same moment share one read, and a finished
 * read is reused for SHARED_ANSWER_MS. A failed read is shared by those waiting for it (no second
 * wave on a busy database) and never kept.
 *
 * The first request keeps its read alive with waitUntil if its client hangs up. Should it never
 * settle all the same, one of the others starts a new read after SHARED_WAIT_MS.
 */
export class SharedAnswers<T> {
  private readonly kept = new Map<string, { at: number; value: T }>();
  private readonly running = new Map<string, { at: number; read: Promise<T> }>();

  constructor() {
    all.add(this);
  }

  clear(): void {
    this.kept.clear();
    this.running.clear();
  }

  async get(c: Context, key: string, load: () => Promise<T>): Promise<T> {
    for (;;) {
      const now = Date.now();
      const known = this.kept.get(key);
      if (known && now - known.at < SHARED_ANSWER_MS) return known.value;
      const other = this.running.get(key);
      if (!other || now - other.at >= SHARED_WAIT_MS) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), other.at + SHARED_WAIT_MS - now);
      });
      try {
        const done = await Promise.race([other.read.then((value) => ({ value })), late]);
        if (done) return done.value;
        // Look again: the first to give up has started a new read, which the rest then share.
      } finally {
        clearTimeout(timer);
      }
    }
    return this.start(c, key, load);
  }

  private start(c: Context, key: string, load: () => Promise<T>): Promise<T> {
    const entry = { at: Date.now(), read: load() };
    this.running.set(key, entry);
    const settled = entry.read
      .then(
        (value) => {
          this.kept.delete(key); // re-inserted last: the map's order is the age
          this.kept.set(key, { at: Date.now(), value });
          for (const oldest of this.kept.keys()) {
            if (this.kept.size <= SHARED_ANSWERS_MAX) break;
            this.kept.delete(oldest);
          }
        },
        () => undefined, // the callers get the error from `read`
      )
      .then(() => {
        if (this.running.get(key) === entry) this.running.delete(key);
      });
    try {
      c.executionCtx.waitUntil(settled);
    } catch {
      // No execution context (tests).
    }
    return entry.read;
  }
}
