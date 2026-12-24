// One pace per server for all our runs together (core/src/server-use.ts): once a minute a run says
// which servers it asks and hears which ones other runs ask. serverPace then waits longer there.
//
// How it fails: open, to the run's own pace. Without an admin key, or while the api does not answer,
// nobody else is known of; what was last heard counts until it would have expired.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { adminClient, hasAdmin } from "./admin.mjs";
import {
  SERVER_USE_BEAT_SECONDS,
  SERVER_USE_EXPIRY_SECONDS,
  isServerName,
} from "../../core/dist/index.js";

/**
 * The run's group, passed on to the scripts it starts. A script that only starts others calls it too:
 * else each of them would take the one before it, still listed for minutes, for a stranger.
 */
export const serverUseGroup = () => (process.env.GAPMAP_SERVER_USE_GROUP ??= randomUUID());

const CALL_TIMEOUT_MS = 10_000;
/** A server asked within this counts as in use. */
const RECENT_MS = 2 * SERVER_USE_BEAT_SECONDS * 1000;

/**
 * For serverPace's `share`: `use(server)` notes a request, `others(server)` says how many other runs
 * ask it. Resolves after the first exchange, or its failure. `beatMs` is for the tests.
 */
export async function shareServers(
  args,
  { beatMs = Number(process.env.GAPMAP_SERVER_USE_BEAT_MS) || SERVER_USE_BEAT_SECONDS * 1000 } = {},
) {
  if (!hasAdmin(args)) return null;
  const group = serverUseGroup();
  const runId = randomUUID();
  const script = basename(process.argv[1]);
  const call = adminClient(args, { timeoutMs: CALL_TIMEOUT_MS, waitExport: false });
  const lastUse = new Map();
  let heard = { others: {}, until: 0 };
  let failing = false;
  const beat = async () => {
    const now = Date.now();
    for (const [server, at] of lastUse) if (at < now - RECENT_MS) lastUse.delete(server);
    try {
      const servers = [...lastUse.keys()];
      const { others } = await call("POST", "/admin/server-use", { runId, group, script, servers });
      heard = { others, until: now + SERVER_USE_EXPIRY_SECONDS * 1000 };
      failing = false;
    } catch (err) {
      if (!failing) process.stderr.write(`shared pace: not known who else runs (${err.message})\n`);
      failing = true;
    }
  };
  await beat();
  setInterval(beat, beatMs).unref();
  return {
    // One bad name would make the api refuse the whole list.
    use: (server) => void (isServerName(server) && lastUse.set(server, Date.now())),
    others: (server) => (Date.now() < heard.until ? (heard.others?.[server] ?? 0) : 0),
  };
}
