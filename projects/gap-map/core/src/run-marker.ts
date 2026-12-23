/**
 * The run marker: one long run at a time among the scripts that ask the meeting platforms or
 * rewrite what they gave us (each takes it through scripts/lib/run-marker.mjs).
 * Each paces its own requests and its own writes, so two side by side ask one host twice as fast
 * as we promise and load D1 twice. What a run writes does not show it: a lookup, a dry run or a
 * slow listing writes nothing for minutes.
 *
 * One `flow_runs` row per run (flow RUN_MARKER_FLOW): `method` the script, `detail` its token and
 * start, `ran_at` the last sign of life. A row is added only when the newest one is over, and only
 * the newest one is refreshed or ended, so the newest row alone says whether a run is on: every
 * statement here reads that one row (idx_flow_runs_subject). Taking it is a single INSERT, which
 * D1 runs one at a time, so of two starts at the same moment one wins.
 *
 * A child script sends its parent's token, so both hold the one marker, and a child that outlives
 * its parent keeps it.
 * @module
 */

export const RUN_MARKER_FLOW = "run_marker";
const SUBJECT = "platforms";
/** Every value `flow_runs.status` takes for this flow. */
export const RUN_MARKER_STATUSES = ["running", "ended"] as const;
const [RUNNING, ENDED] = RUN_MARKER_STATUSES;
export const RUN_MARKER_REFRESH_MINUTES = 2;
/**
 * A run with no sign of life for this long is taken for dead. Four refreshes in a row can fail (a
 * deploy, D1 overloaded for some minutes) without losing it, and a killed run frees the platforms
 * well before the next scheduled one.
 */
export const RUN_MARKER_EXPIRY_MINUTES = 10;

export interface RunMarkerInput {
  /** The run's own, random; a child sends its parent's. */
  token: string;
  script: string;
}
export interface RunMarkerHolder {
  script: string;
  since: string;
  lastSeen: string;
}
export interface RunMarkerAnswer {
  held: boolean;
  /** Who has it: this run when `held`. */
  holder: RunMarkerHolder;
  expiryMinutes: number;
}

/** The request body, or why it is none. */
export function parseRunMarker(body: unknown): RunMarkerInput | { error: string } {
  const { token, script } = (body ?? {}) as Record<string, unknown>;
  if (typeof token !== "string" || !/^[0-9a-f-]{36}$/.test(token))
    return { error: "token must be a UUID" };
  if (typeof script !== "string" || !/^[\w.-]{1,60}$/.test(script))
    return { error: "script must be the script's file name" };
  return { token, script };
}

const NEWEST = `(SELECT id FROM flow_runs WHERE flow = '${RUN_MARKER_FLOW}' AND subject_id = '${SUBJECT}'
   ORDER BY id DESC LIMIT 1)`;

/**
 * Takes the marker, or refreshes it when this token has it already: safe to repeat. Not held means
 * another run is on.
 */
export async function holdRunMarker(
  db: D1Database,
  input: RunMarkerInput,
  now: Date,
): Promise<RunMarkerAnswer> {
  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - RUN_MARKER_EXPIRY_MINUTES * 60_000).toISOString();
  // Past its expiry too: while its row is the newest, nobody took the marker since.
  const kept = await db
    .prepare(
      `UPDATE flow_runs SET ran_at = ?1
       WHERE id = ${NEWEST} AND status = '${RUNNING}' AND json_extract(detail, '$.token') = ?2
       RETURNING id`,
    )
    .bind(at, input.token)
    .first<{ id: number }>();
  const taken =
    kept ??
    (await db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         SELECT '${RUN_MARKER_FLOW}', '${SUBJECT}', '${RUNNING}', ?1, ?2, ?3
         WHERE NOT EXISTS (SELECT 1 FROM flow_runs
                           WHERE id = ${NEWEST} AND status = '${RUNNING}' AND ran_at > ?4)
         RETURNING id`,
      )
      .bind(input.script, JSON.stringify({ token: input.token, startedAt: at }), at, cutoff)
      .first<{ id: number }>());
  const row = await db
    .prepare(
      `SELECT method, ran_at, json_extract(detail, '$.startedAt') AS since
       FROM flow_runs WHERE id = ${NEWEST}`,
    )
    .first<{ method: string; ran_at: string; since: string }>();
  return {
    held: taken !== null,
    holder: { script: row!.method, since: row!.since, lastSeen: row!.ran_at },
    expiryMinutes: RUN_MARKER_EXPIRY_MINUTES,
  };
}

/** Ends the run this token holds. False when it holds none: there is nothing to end. */
export async function endRunMarker(db: D1Database, token: string, now: Date): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE flow_runs SET status = '${ENDED}', ran_at = ?1
       WHERE id = ${NEWEST} AND status = '${RUNNING}' AND json_extract(detail, '$.token') = ?2
       RETURNING id`,
    )
    .bind(now.toISOString(), token)
    .first<{ id: number }>();
  return row !== null;
}
