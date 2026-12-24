// The pace of a run over AgendaCenter sites, and in the listing load over a vendor's city hosts. The
// sites are governments' own, but many share a server: 524 of 2,249 one address, which 12 sites at a
// time asked up to 54 times a minute (2026-12-24).
import { serverPace } from "./server-pace.mjs";

/**
 * One vendor's block with hundreds of the sites, 208.90.188.0 to 208.90.191.255: about 60 requests a
 * minute across it (the chief). `serverOf` names a server by its /24.
 */
const BLOCK_RE = /^208\.90\.(?:18[89]|19[01])$/;
const BLOCK_DELAY_MS = 1000;

/**
 * `turn(host)` waits until the host's server, and its block, may be asked. Sites whose look-up keeps
 * failing share one server's pace (server-pace.mjs): never none.
 */
export function agendaCenterPace({ minDelayMs, share, resolve, now, wait } = {}) {
  const servers = serverPace({ minDelayMs, share, resolve, now, wait });
  const block = serverPace({ minDelayMs: BLOCK_DELAY_MS, resolve: () => ["block"], now, wait });
  return {
    async turn(host) {
      // The server's turn last: its 2 seconds are the firm rule.
      if (BLOCK_RE.test(await servers.serverOf(host))) await block.turn(host);
      await servers.turn(host);
    },
  };
}
