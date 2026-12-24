// The pace of a run over AgendaCenter sites, and in the listing load over a vendor's city hosts. The
// sites are governments' own, but many share a server: 524 of 2,249 one address, which 12 sites at a
// time asked up to 54 times a minute (2026-12-24).
import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import { serverPace } from "./server-pace.mjs";

/** One vendor's block with hundreds of the sites: about 60 requests a minute across it (the chief). */
const BLOCK_RE = /^208\.90\.(?:18[89]|19[01])\./;
const BLOCK_DELAY_MS = 1000;
/** Tries per name: our resolver refuses some look-ups when it is busy. */
const TRIES = 4;

/**
 * `turn(host)` waits until the host's server, and its block, may be asked. Sites whose address cannot
 * be found share one server's pace: never none.
 */
export function agendaCenterPace({
  minDelayMs,
  resolve = (host) => dns.resolve4(host),
  now = Date.now,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
  const addressesOf = async (host) => {
    if (isIP(host)) return [host];
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      try {
        const addresses = await resolve(host);
        if (addresses.length > 0) return addresses;
      } catch (err) {
        // No such name: another try changes nothing. Else the next try, or the shared lane.
        if (err.code === "ENOTFOUND") break;
      }
      if (attempt < TRIES) await wait(attempt * 500);
    }
    return ["address not found"];
  };
  const servers = serverPace({ minDelayMs, resolve: addressesOf, now, wait });
  const block = serverPace({ minDelayMs: BLOCK_DELAY_MS, resolve: () => ["block"], now, wait });
  return {
    async turn(host) {
      // The server's turn last: its 2 seconds are the firm rule.
      if (BLOCK_RE.test(await servers.serverOf(host))) await block.turn(host);
      await servers.turn(host);
    },
  };
}
