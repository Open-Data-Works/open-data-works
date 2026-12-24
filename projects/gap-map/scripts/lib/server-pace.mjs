// The pace of a run that asks many small sites at once. Hundreds of towns can sit on one server: 2
// seconds between requests to each site is then many requests a second for that server. On
// 2026-12-23 a link sweep asked 118 towns' sites at one address side by side, up to 129 answers a
// minute, until it answered with bot checks; 42 more were on Squarespace. So a request waits for its
// site's turn and for its server's.
import { promises as dns } from "node:dns";

/**
 * `serverOf(host)`: the address a site is served from, the lowest of several, for their order
 * changes; the host itself when it has none we can find. `turn(host, delayMs)` waits until both may
 * be asked. The turn is claimed before the wait, so two callers never ask together.
 */
export function serverPace({
  minDelayMs,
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
            (addresses) => [...addresses].sort()[0] ?? host,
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
  return { serverOf, turn };
}
