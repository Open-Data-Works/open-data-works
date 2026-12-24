// The pace of a run that asks many small sites at once. Hundreds of towns can sit on one server: 2
// seconds between requests to each site is then many requests a second for that server. On
// 2026-12-23 a link sweep asked 118 towns' sites at one address side by side, up to 129 answers a
// minute, until it answered with bot checks; 42 more were on Squarespace. So a request waits for its
// site's turn and for its server's.
import { promises as dns } from "node:dns";

/** A host's own ranges, where one company's sites move between them. */
const RANGES = { "198.185.159": "squarespace", "198.49.23": "squarespace" };

/** Neighbouring addresses (a /24) are one server: a hosting company moves its sites among them. */
export function serverKey(address) {
  const range = /^(?!127\.)(\d+\.\d+\.\d+)\.\d+$/.exec(address)?.[1];
  return range ? (RANGES[range] ?? range) : address;
}

/**
 * By the system's own lookup: `dns.resolve4` got REFUSED from the name server for most of a few
 * hundred names at once (2026-12-24), and each of those sites then seemed to have its own server.
 */
const addressesOf = async (host) =>
  (await dns.lookup(host, { all: true, family: 4 })).map((a) => a.address);
/** With 5, 10, 15 and 20 s between them: after a burst the name server refuses for about 20 s. */
const LOOKUP_TRIES = 5;
/** Sites whose lookup keeps failing wait for one another: they may well share a server. */
const UNKNOWN_SERVER = "unknown";

/** Sites of one server that refuse us before it is asked no more in the run. */
export const SERVER_REFUSALS = 2;

/**
 * `serverOf(host)`: the server a site is on, by the lowest of its addresses, for their order
 * changes; the host itself when there is no such name. `turn(host, delayMs)` waits until both may
 * be asked. The turn is claimed before the wait, so two callers never ask together.
 * `refused(host)` notes a refusal; `stopped(host)` says whether its server had SERVER_REFUSALS of
 * them. `refusals` ({server: [sites]}) carries those over to the run's next process. `share`: the other
 * runs (shared-servers.mjs); a server they ask too waits as many times longer.
 */
export function serverPace({
  minDelayMs,
  share = null,
  refusals = {},
  resolve = addressesOf,
  now = Date.now,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
  const servers = new Map();
  const next = new Map();
  const find = async (host) => {
    for (let tries = 1; ; tries++) {
      try {
        const addresses = await resolve(host);
        return addresses.length ? serverKey([...addresses].sort()[0]) : host;
      } catch (err) {
        if (err.code === "ENOTFOUND") return host; // no such site: nothing will be asked
        if (tries === LOOKUP_TRIES) return UNKNOWN_SERVER;
        await wait(tries * 5_000);
      }
    }
  };
  const serverOf = (host) => {
    if (!servers.has(host)) servers.set(host, find(host));
    return servers.get(host);
  };
  const turn = async (host, delayMs = minDelayMs) => {
    const key = await serverOf(host);
    const server = `server ${key}`;
    share?.use(key);
    const at = Math.max(now(), next.get(host) ?? 0, next.get(server) ?? 0);
    next.set(host, at + Math.max(delayMs, minDelayMs));
    next.set(server, at + minDelayMs * (1 + (share?.others(key) ?? 0)));
    if (at > now()) await wait(at - now());
  };
  const refused = async (host) => {
    const server = await serverOf(host);
    refusals[server] = [...new Set([...(refusals[server] ?? []), host.replace(/^www\./, "")])];
  };
  const stopped = async (host) => (refusals[await serverOf(host)] ?? []).length >= SERVER_REFUSALS;
  return { serverOf, turn, refused, stopped, refusals };
}

/**
 * Hands out `items` in order, one of a server's at a time: a second one would only wait, and use up
 * its own time limit. `next()` gives {item, host, done}, or null at the end; call `done()` after
 * reading it. `hostOf(item)` is null when the item has no address.
 */
export async function serverQueue(items, hostOf, pace) {
  const waiting = items.map((item) => ({ item, host: hostOf(item) }));
  // Ten names are looked up at a time: the name server refuses a burst.
  for (let i = 0; i < waiting.length; i += 10)
    await Promise.all(
      waiting.slice(i, i + 10).map(async (w) => {
        w.server = w.host === null ? w : await pace.serverOf(w.host);
      }),
    );
  const busy = new Set();
  let freed = [];
  const next = async () => {
    while (waiting.length > 0) {
      const i = waiting.findIndex((w) => !busy.has(w.server));
      if (i >= 0) {
        const [{ item, host, server }] = waiting.splice(i, 1);
        busy.add(server);
        const done = () => {
          busy.delete(server);
          freed.forEach((wake) => wake());
          freed = [];
        };
        return { item, host, done };
      }
      await new Promise((wake) => freed.push(wake));
    }
    return null;
  };
  return { next };
}
