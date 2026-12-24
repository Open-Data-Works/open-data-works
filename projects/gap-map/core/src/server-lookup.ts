/**
 * Which server a site is on, looked up from the Worker. Hundreds of towns can share one server: a tick
 * that gives each site its own pace can still ask that server many times a second. Scripts look
 * addresses up themselves (scripts/lib/server-pace.mjs); a Worker asks DNS over HTTPS.
 */

/** A host's own ranges, where one company's sites move between them. */
const RANGES: Record<string, string> = {
  "198.185.159": "squarespace",
  "198.49.23": "squarespace",
};

/** Neighbouring addresses (a /24) are one server: a hosting company moves its sites among them. */
export function serverKey(address: string): string {
  const range = /^(?!127\.)(\d+\.\d+\.\d+)\.\d+$/.exec(address)?.[1];
  return range ? (RANGES[range] ?? range) : address;
}

/** Sites whose look-up failed or took too long: one server for all of them, for they may share one. */
export const UNKNOWN_SERVER = "unknown";
/** Most hosts of one look-up. */
export const MAX_SERVER_HOSTS = 100;
/** Look-ups at a time: a Worker has six connections, and the sites need theirs. */
export const LOOKUPS_AT_ONCE = 3;
const KEPT_MS = 60 * 60_000;
const MAX_KEPT = 5_000;

const kept = new Map<string, { server: string; until: number }>();

export interface ServerLookup {
  /** host → its server; UNKNOWN_SERVER where the look-up gave none, the host itself for no such name. */
  servers: Map<string, string>;
  fromCache: number;
  failed: number;
  /** How long each look-up that was sent took. */
  times: number[];
}

interface DnsAnswer {
  Status?: number;
  Answer?: { type?: number; data?: string }[];
}

/**
 * The servers of `hosts`. Never rejects, and answers within about `budgetMs` whatever DNS does: a host
 * not looked up by then is UNKNOWN_SERVER, and is asked for again next time.
 */
export async function serversOf(
  hosts: readonly string[],
  opts: {
    budgetMs: number;
    fetchImpl?: typeof fetch;
    now?: () => number;
    cache?: Map<string, { server: string; until: number }>;
  },
): Promise<ServerLookup> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const cache = opts.cache ?? kept;
  const found: ServerLookup = { servers: new Map(), fromCache: 0, failed: 0, times: [] };
  const ask: string[] = [];
  for (const host of new Set(hosts)) {
    const known = cache.get(host);
    if (known && known.until > now()) {
      found.servers.set(host, known.server);
      found.fromCache++;
    } else ask.push(host);
  }
  const signal = AbortSignal.timeout(opts.budgetMs);
  const one = async (host: string): Promise<string | null> => {
    const started = now();
    try {
      const res = await fetchFn(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
        { headers: { Accept: "application/dns-json" }, signal },
      );
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const { Status, Answer = [] } = await res.json<DnsAnswer>();
      if (Status !== 0 && Status !== 3) return null; // the resolver failed: nothing is known
      const addresses = Answer.flatMap((a) => (a.type === 1 && a.data ? [a.data] : [])).sort();
      return addresses[0] ? serverKey(addresses[0]) : host;
    } catch {
      return null;
    } finally {
      found.times.push(now() - started);
    }
  };
  let i = 0;
  await Promise.all(
    Array.from({ length: LOOKUPS_AT_ONCE }, async () => {
      for (let host = ask[i++]; host !== undefined; host = ask[i++]) {
        const server = signal.aborted ? null : await one(host);
        found.servers.set(host, server ?? UNKNOWN_SERVER);
        if (server === null) {
          found.failed++;
          continue;
        }
        if (cache.size >= MAX_KEPT) cache.clear();
        cache.set(host, { server, until: now() + KEPT_MS });
      }
    }),
  );
  return found;
}

/** Longest one site waits for its look-up; past it the site goes to UNKNOWN_SERVER's turn. */
const ONE_LOOKUP_MS = 3_000;

export interface TickServers {
  serverOf: (host: string) => Promise<string>;
  /** For the tick's log line. */
  stats: { serverLookups: number; serverLookupsFailed: number };
}

/**
 * The look-up of one cron tick, for PoliteOptions.serverOf: each site waits for its own only, so none
 * holds the batch up. Measured from the Worker on 2026-12-24: 524 look-ups, none failed, half within
 * 40 ms, the slowest 2.1 s. Nothing was left in memory a minute later, so each tick asks again.
 */
export function tickServers(fetchImpl?: typeof fetch): TickServers {
  const stats = { serverLookups: 0, serverLookupsFailed: 0 };
  const lookUp = async (host: string): Promise<string> => {
    const got = await serversOf([host], {
      budgetMs: ONE_LOOKUP_MS,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    stats.serverLookups++;
    stats.serverLookupsFailed += got.failed;
    return got.servers.get(host) ?? UNKNOWN_SERVER;
  };
  /** A failed one too: a site keeps its lane for the tick. */
  const known = new Map<string, Promise<string>>();
  return {
    stats,
    serverOf: (host) => {
      let server = known.get(host);
      if (!server) known.set(host, (server = lookUp(host)));
      return server;
    },
  };
}
