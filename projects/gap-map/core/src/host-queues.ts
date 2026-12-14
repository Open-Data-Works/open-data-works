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
