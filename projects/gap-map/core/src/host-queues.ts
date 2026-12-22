// Several hosts at once, one request at a time per host: the scripts that read many sites
// (scripts/meetings-load.mjs --hosts) group their work by host and run up to N hosts side by
// side. Each host's items run in order, one after another, so a host never sees two requests
// from us at once and its robots.txt Crawl-delay (kept per host by the caller's fetcher) holds.

/**
 * Items grouped by host, hosts in first-seen order, each host's items in their order. An item
 * whose host is null (an unparseable URL) gets a queue of its own: it is never run beside, or
 * delayed behind, another host's work.
 */
export function hostQueues<T>(
  items: readonly T[],
  hostOf: (item: T) => string | null,
): Map<string, T[]> {
  const queues = new Map<string, T[]>();
  let unknown = 0;
  for (const item of items) {
    const host = hostOf(item) ?? `\u0000unknown-${unknown++}`;
    const q = queues.get(host);
    if (q) q.push(item);
    else queues.set(host, [item]);
  }
  return queues;
}

/**
 * Runs `fn` over every queue's items: at most `slots` queues at once, longest queue first (so one
 * long queue does not start last and run alone at the end), each queue's items one at a time in
 * order. An item that throws is passed to `onError` (default: rethrown at the end, after
 * every other item ran) and its queue goes on with the next item.
 */
export async function runHostQueues<T>(
  queues: ReadonlyMap<string, readonly T[]>,
  slots: number,
  fn: (item: T) => Promise<void>,
  onError?: (item: T, err: unknown) => void,
): Promise<void> {
  if (!Number.isInteger(slots) || slots < 1) {
    throw new Error(`slots must be a positive integer, got ${slots}`);
  }
  // Stable sort: queues of equal length keep their first-seen order.
  const pending = [...queues.values()].sort((a, b) => b.length - a.length);
  const errors: unknown[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < pending.length) {
      const queue = pending[next++]!;
      for (const item of queue) {
        try {
          await fn(item);
        } catch (err) {
          if (onError) onError(item, err);
          else errors.push(err);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(slots, pending.length) }, worker));
  if (errors.length > 0) throw errors[0];
}

export interface OldestFirst<T> {
  /** An item's date, as text that sorts (YYYY-MM-DD). */
  dateOf: (item: T) => string;
  /**
   * A host that keeps a slot for as long as it has items, when there is more than one slot: a
   * whole platform on one host (Legistar), read one request at a time, would otherwise wait idle
   * behind older items elsewhere and never catch up.
   */
  always?: string;
  /**
   * Awaited when a slot moves on to another host, with the host it leaves: keeps a slot that
   * changes host as slow as one that stays (platforms with a host per client).
   */
  pause: (host: string) => Promise<void>;
}

/**
 * Runs `fn` over every queue's items, the oldest waiting item first whatever its host, so a run
 * stopped by time leaves the newest. At most `slots` hosts at once and one item at a time per host,
 * as runHostQueues; a slot stays on its host while the next item there is as old as any waiting.
 * `fn` handles its own errors: one that throws ends the run.
 */
export async function runOldestFirst<T>(
  queues: ReadonlyMap<string, readonly T[]>,
  slots: number,
  fn: (item: T) => Promise<void>,
  { dateOf, always, pause }: OldestFirst<T>,
): Promise<void> {
  if (!Number.isInteger(slots) || slots < 1) {
    throw new Error(`slots must be a positive integer, got ${slots}`);
  }
  const waiting = new Map<string, T[]>();
  for (const [host, items] of queues) {
    // Newest first, so the oldest is popped off the end; equal dates keep their order.
    if (items.length > 0)
      waiting.set(
        host,
        [...items].reverse().sort((a, b) => dateOf(b).localeCompare(dateOf(a))),
      );
  }
  /** The host, of those no slot is on, whose next item is oldest. */
  const oldest = (): string | null => {
    let best: string | null = null;
    for (const [host, items] of waiting)
      if (best === null || dateOf(items.at(-1)!) < dateOf(waiting.get(best)!.at(-1)!)) best = host;
    return best;
  };
  const width = Math.min(slots, waiting.size);
  const worker = async (): Promise<void> => {
    for (;;) {
      const host = always !== undefined && width > 1 && waiting.has(always) ? always : oldest();
      if (host === null) return;
      const items = waiting.get(host)!;
      // Taken: no other slot sees it until it is put back.
      waiting.delete(host);
      while (items.length > 0) {
        await fn(items.pop()!);
        const next = oldest();
        const stays =
          items.length > 0 &&
          ((host === always && width > 1) ||
            next === null ||
            dateOf(items.at(-1)!) <= dateOf(waiting.get(next)!.at(-1)!));
        if (!stays) break;
      }
      if (items.length > 0 || waiting.size > 0) await pause(host);
      if (items.length > 0) waiting.set(host, items);
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
}
