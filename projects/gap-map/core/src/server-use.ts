/**
 * Which servers our runs are asking now, so that runs side by side keep one pace together: 2 seconds
 * between requests to a server are promised once, not once per script.
 *
 * Every SERVER_USE_BEAT_SECONDS a script says which servers it asked lately and hears which ones the
 * other runs ask (scripts/lib/shared-servers.mjs). It then waits as many times longer there as there
 * are runs. The cron only reads: a site on a server in use waits for a later tick, unasked.
 *
 * One `flow_runs` row per run (flow SERVER_USE_FLOW), overwritten at each beat. It counts until
 * SERVER_USE_EXPIRY_SECONDS after the last beat, so a killed run frees its servers by itself, and the
 * next new run takes the old row over: there are never more rows than runs that were on together.
 *
 * Best effort: a server is known to the others from the next beat on, and a run that cannot reach
 * the api keeps its own pace.
 * @module
 */
import { serverKey } from "./server-lookup.js";

export const SERVER_USE_FLOW = "server_use";
export const SERVER_USE_BEAT_SECONDS = 60;
export const SERVER_USE_EXPIRY_SECONDS = 180;
export const MAX_SERVERS_IN_USE = 2_000;

export interface ServerUse {
  /** This process's own, random. */
  runId: string;
  /** Processes of one run (a script and those it starts): not strangers to each other. */
  group: string;
  script: string;
  servers: string[];
}

const UUID = /^[0-9a-f-]{36}$/;

/** The request body, or why it is none. */
export function parseServerUse(body: unknown): ServerUse | { error: string } {
  const { runId, group, script, servers } = (body ?? {}) as Record<string, unknown>;
  if (typeof runId !== "string" || !UUID.test(runId)) return { error: "runId must be a UUID" };
  if (typeof group !== "string" || !UUID.test(group)) return { error: "group must be a UUID" };
  if (typeof script !== "string" || !/^[\w.-]{1,60}$/.test(script))
    return { error: "script must be the script's file name" };
  if (
    !Array.isArray(servers) ||
    servers.length > MAX_SERVERS_IN_USE ||
    !servers.every((s): s is string => typeof s === "string" && /^[\w.-]{1,253}$/.test(s))
  )
    return { error: `servers must be at most ${MAX_SERVERS_IN_USE} server names` };
  return { runId, group, script, servers };
}

const cutoff = (now: Date) =>
  new Date(now.getTime() - SERVER_USE_EXPIRY_SECONDS * 1000).toISOString();

/** Servers in use now → by how many runs; the runs of `group` left out. */
export async function serversInUse(
  db: D1Database,
  now: Date,
  group: string | null = null,
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT detail FROM flow_runs
       WHERE flow = '${SERVER_USE_FLOW}' AND subject_id = 'run' AND ran_at > ?1
         AND json_extract(detail, '$.group') IS NOT ?2`,
    )
    .bind(cutoff(now), group)
    .all<{ detail: string }>();
  const groups = new Map<string, Set<string>>();
  for (const { detail } of results) {
    const run = JSON.parse(detail) as { group: string; servers: string[] };
    for (const s of run.servers) groups.set(s, (groups.get(s) ?? new Set()).add(run.group));
  }
  return new Map([...groups].map(([s, runs]) => [s, runs.size]));
}

/** Notes which servers a run asks, and answers which ones other runs ask. */
export async function noteServerUse(
  db: D1Database,
  use: ServerUse,
  now: Date,
): Promise<Map<string, number>> {
  const { runId, group, script, servers } = use;
  const values = [script, JSON.stringify({ runId, group, servers }), now.toISOString()];
  // Its own row, else one whose run is over. D1 runs one statement at a time: two new runs that see
  // the same old row do not both take it, for the first one's date makes it a live row.
  const { meta } = await db
    .prepare(
      `UPDATE flow_runs SET method = ?1, detail = ?2, ran_at = ?3
       WHERE id = (SELECT id FROM flow_runs
                   WHERE flow = '${SERVER_USE_FLOW}' AND subject_id = 'run'
                     AND (json_extract(detail, '$.runId') = ?4 OR ran_at <= ?5)
                   ORDER BY json_extract(detail, '$.runId') = ?4 DESC, id LIMIT 1)`,
    )
    .bind(...values, runId, cutoff(now))
    .run();
  if (!meta.changes)
    await db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES ('${SERVER_USE_FLOW}', 'run', 'running', ?1, ?2, ?3)`,
      )
      .bind(...values)
      .run();
  return serversInUse(db, now, group);
}

/** For the cron, one read a tick: whether another run asks this server. None when it cannot be read. */
export async function busyServers(
  db: D1Database,
  now: Date = new Date(),
): Promise<(server: string) => boolean> {
  const inUse = await serversInUse(db, now).catch(() => new Map<string, number>());
  return (server) => inUse.has(serverKey(server));
}
