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

/** Sites of one server that refuse us before it is asked no more in the run. */
export const SERVER_REFUSALS = 2;

/**
 * `serverOf(host)`: the server a site is on, by the lowest of its addresses, for their order
 * changes; the host itself when it has none we can find. `turn(host, delayMs)` waits until both may
 * be asked. The turn is claimed before the wait, so two callers never ask together.
 * `refused(host)` notes a refusal; `stopped(host)` says whether its server had SERVER_REFUSALS of
 * them. `refusals` ({server: [sites]}) carries those over to the run's next process.
 */
export function serverPace({
  minDelayMs,
  refusals = {},
  resolve = (h) => dns.resolve4(h),
  now = Date.now,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
  const servers = new Map();
  const next = new Map();
  const serverOf = (host) => {
    if (!servers.has(host))
      servers.set(
        host,
        Promise.resolve()
          .then(() => resolve(host))
          .then(
            (addresses) => (addresses.length ? serverKey([...addresses].sort()[0]) : host),
            () => host,
          ),
      );
    return servers.get(host);
  };
  const turn = async (host, delayMs = minDelayMs) => {
    const server = `server ${await serverOf(host)}`;
    const at = Math.max(now(), next.get(host) ?? 0, next.get(server) ?? 0);
    next.set(host, at + Math.max(delayMs, minDelayMs));
    next.set(server, at + minDelayMs);
    if (at > now()) await wait(at - now());
  };
  const refused = async (host) => {
    const server = await serverOf(host);
    refusals[server] = [...new Set([...(refusals[server] ?? []), host.replace(/^www\./, "")])];
  };
  const stopped = async (host) => (refusals[await serverOf(host)] ?? []).length >= SERVER_REFUSALS;
  return { serverOf, turn, refused, stopped, refusals };
}
