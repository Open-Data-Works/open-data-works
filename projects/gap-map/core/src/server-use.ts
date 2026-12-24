/**
 * Which servers our runs are asking now, so that runs side by side keep one pace together: 2 seconds
 * between requests to a server are promised once, not once per script.
 *
 * Every SERVER_USE_BEAT_SECONDS a script says which servers it asked lately and hears which ones the
 * other runs ask (scripts/lib/shared-servers.mjs). It then waits as many times longer there as there
 * are runs. For the cron a site on a server in use waits for a later tick, unasked; after
 * WAIT_HOURS the cron asks for its turn (cronTurns).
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

/** A broken link can have a "host" that is no name at all (`"https`): it is nobody's server. */
export const isServerName = (s: unknown): s is string =>
  typeof s === "string" && /^[\w.-]{1,253}$/.test(s);

const UUID = /^[0-9a-f-]{36}$/;

/** The request body, or why it is none. */
export function parseServerUse(body: unknown): ServerUse | { error: string } {
  const { runId, group, script, servers } = (body ?? {}) as Record<string, unknown>;
  if (typeof runId !== "string" || !UUID.test(runId)) return { error: "runId must be a UUID" };
  if (typeof group !== "string" || !UUID.test(group)) return { error: "group must be a UUID" };
  if (typeof script !== "string" || !/^[\w.-]{1,60}$/.test(script))
    return { error: "script must be the script's file name" };
  if (!Array.isArray(servers) || servers.length > MAX_SERVERS_IN_USE)
    return { error: `servers must be a list of at most ${MAX_SERVERS_IN_USE}` };
  if (!servers.every(isServerName)) return { error: "servers must be server names" };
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
       WHERE flow = '${SERVER_USE_FLOW}' AND subject_id IN ('run', 'cron') AND ran_at > ?1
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

/** Sites on a server that stays in use this long get their turn beside the runs that ask it. */
export const WAIT_HOURS = 24;
/** From the cron's word that it wants a server until every run has heard it (a beat, and some). */
const HEARD_MS = 2 * SERVER_USE_BEAT_SECONDS * 1000;
/** How long the cron then has the server too. Pages still left wait for the next turn. */
const TURN_MS = 60 * 60_000;

/** `since`: when a site there first had to wait. `wanted`: when the cron said it wants the server. */
interface Wait {
  since: string;
  wanted?: string;
}
/** The cron's one row, overwritten; `servers` are the ones it wants, as in a run's row. */
interface CronDetail {
  group: "cron";
  servers: string[];
  waiting: Record<string, Wait>;
  /** Look-ups since midnight UTC. */
  day: string;
  lookups: number;
  failed: number;
}
interface CronRow {
  id: number;
  ran_at: string;
  detail: CronDetail;
}

async function cronRow(db: D1Database): Promise<CronRow | null> {
  const row = await db
    .prepare(
      `SELECT id, ran_at, detail FROM flow_runs
       WHERE flow = '${SERVER_USE_FLOW}' AND subject_id = 'cron' ORDER BY id DESC LIMIT 1`,
    )
    .first<{ id: number; ran_at: string; detail: string }>();
  return row ? { ...row, detail: JSON.parse(row.detail) as CronDetail } : null;
}

export interface CronTurns {
  /** Whether another run asks this server and it is not the cron's turn yet: noted as waiting. */
  busyServer: (server: string) => boolean;
  /** How many other runs ask it: the cron waits as many times longer there. */
  runsOn: (server: string) => number;
  /** Writes the tick's row. Best effort, like all of this: it never rejects. */
  finish: (stats: { serverLookups: number; serverLookupsFailed: number }) => Promise<void>;
}

/** The cron's side, for one tick: two small reads now, one row written by `finish`. */
export async function cronTurns(db: D1Database, now: Date = new Date()): Promise<CronTurns> {
  const at = now.getTime();
  const [inUse, row] = await Promise.all([serversInUse(db, now, "cron"), cronRow(db)]).catch(
    () => [new Map<string, number>(), null] as const,
  );
  const before = row?.detail.waiting ?? {};
  // While its row had expired the runs did not know: it has to say so again.
  const known = row !== null && row.ran_at > cutoff(now);
  const isTurn = ({ wanted }: Wait) => {
    const age = known && wanted ? at - Date.parse(wanted) : -1;
    return age >= HEARD_MS && age < HEARD_MS + TURN_MS;
  };
  const waited = new Set<string>();
  return {
    busyServer: (server) => {
      const key = serverKey(server);
      if (!inUse.has(key)) return false;
      const wait = before[key];
      if (wait && isTurn(wait)) return false;
      waited.add(key);
      return true;
    },
    runsOn: (server) => inUse.get(serverKey(server)) ?? 0,
    finish: async ({ serverLookups, serverLookupsFailed }) => {
      // A server no longer in use is open to its sites again: nothing waits there.
      const waiting: Record<string, Wait> = {};
      for (const key of new Set([...Object.keys(before), ...waited])) {
        if (!inUse.has(key)) continue;
        let { since, wanted }: Wait = before[key] ?? { since: now.toISOString() };
        if (wanted && at - Date.parse(wanted) >= HEARD_MS + TURN_MS) {
          since = now.toISOString(); // it had its turn
          wanted = undefined;
        } else if (!known) wanted = undefined;
        if (!wanted && at - Date.parse(since) >= WAIT_HOURS * 3_600_000) wanted = now.toISOString();
        waiting[key] = wanted ? { since, wanted } : { since };
      }
      if (serverLookups === 0 && Object.keys(waiting).length === 0) return;
      const day = now.toISOString().slice(0, 10);
      const today = row?.detail.day === day ? row.detail : { lookups: 0, failed: 0 };
      const detail: CronDetail = {
        group: "cron",
        servers: Object.keys(waiting).filter((key) => waiting[key]!.wanted),
        waiting,
        day,
        lookups: today.lookups + serverLookups,
        failed: today.failed + serverLookupsFailed,
      };
      const values = [JSON.stringify(detail), now.toISOString()];
      await (
        row
          ? db
              .prepare(`UPDATE flow_runs SET detail = ?1, ran_at = ?2 WHERE id = ?3`)
              .bind(...values, row.id)
          : db
              .prepare(
                `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
                 VALUES ('${SERVER_USE_FLOW}', 'cron', 'running', 'cron', ?1, ?2)`,
              )
              .bind(...values)
      )
        .run()
        .catch(() => undefined);
    },
  };
}

export interface ServerUseStatus {
  runs: { script: string; lastSeen: string; servers: number }[];
  /** Null until the cron's first tick with a look-up. */
  cron: {
    lastSeen: string;
    /** Look-ups of that UTC day, and those without an answer. */
    day: string;
    lookups: number;
    failed: number;
    /** Servers whose sites wait because another run asks them, the longest first. */
    waiting: ({ server: string } & Wait)[];
  } | null;
}

/** Who asks how many servers now, and what the cron waits for. */
export async function serverUseStatus(db: D1Database, now: Date): Promise<ServerUseStatus> {
  const { results: runs } = await db
    .prepare(
      `SELECT method AS script, ran_at AS lastSeen, json_array_length(detail, '$.servers') AS servers
       FROM flow_runs WHERE flow = '${SERVER_USE_FLOW}' AND subject_id = 'run' AND ran_at > ?1`,
    )
    .bind(cutoff(now))
    .all<ServerUseStatus["runs"][number]>();
  const row = await cronRow(db);
  if (!row) return { runs, cron: null };
  const { day, lookups, failed, waiting } = row.detail;
  return {
    runs,
    cron: {
      lastSeen: row.ran_at,
      day,
      lookups,
      failed,
      waiting: Object.entries(waiting)
        .map(([server, wait]) => ({ server, ...wait }))
        .sort((a, b) => a.since.localeCompare(b.since)),
    },
  };
}

/** For one batch started by hand, one read: whether another run asks this server. None when it cannot be read. */
export async function busyServers(
  db: D1Database,
  now: Date = new Date(),
): Promise<(server: string) => boolean> {
  const inUse = await serversInUse(db, now).catch(() => new Map<string, number>());
  return (server) => inUse.has(serverKey(server));
}
