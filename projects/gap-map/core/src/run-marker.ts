/**
 * The run marker: one long run at a time among the scripts that ask the meeting platforms or
 * rewrite what they gave us (each takes it through scripts/lib/run-marker.mjs).
 * Each paces its own requests and its own writes, so two side by side ask one host twice as fast
 * as we promise and load D1 twice. What a run writes does not show it: a lookup, a dry run or a
 * slow listing writes nothing for minutes.
 *
 * One `flow_runs` row per run (flow RUN_MARKER_FLOW): `method` the script, `detail` its id and
 * start, `ran_at` the last sign of life. A row is added only when the newest one is over, and only
 * the newest one is refreshed or ended, so the newest row alone says whether a run is on: every
 * statement here reads that one row (idx_flow_runs_subject). Taking it is a single INSERT, which
 * D1 runs one at a time, so of two starts at the same moment one wins.
 *
 * The fact finder has a marker of its own (subject `facts`): it asks no platform, so it neither waits
 * for a load nor blocks one, but two of it at once would load D1 twice as much as it promises.
 *
 * A child script that takes it sends its parent's id, so both hold the one marker, and such a
 * child keeps it alive when its parent is killed.
 * @module
 */

export const RUN_MARKER_FLOW = "run_marker";
/** What a marker guards; each has one run at a time. */
export const RUN_MARKER_SUBJECTS = ["platforms", "facts"] as const;
export type RunMarkerSubject = (typeof RUN_MARKER_SUBJECTS)[number];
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
  runId: string;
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
  const { runId, script } = (body ?? {}) as Record<string, unknown>;
  if (typeof runId !== "string" || !/^[0-9a-f-]{36}$/.test(runId))
    return { error: "runId must be a UUID" };
  if (typeof script !== "string" || !/^[\w.-]{1,60}$/.test(script))
    return { error: "script must be the script's file name" };
  return { runId, script };
}

const newest = (
  subject: RunMarkerSubject,
) => `(SELECT id FROM flow_runs WHERE flow = '${RUN_MARKER_FLOW}' AND subject_id = '${subject}'
   ORDER BY id DESC LIMIT 1)`;

/**
 * Takes the marker, or refreshes it when this run has it already: safe to repeat, also at the same
 * moment. Not held means another run is on, or that this one was ended: a refresh that arrives
 * after its end must not take the marker for a run that is gone.
 */
export async function holdRunMarker(
  db: D1Database,
  input: RunMarkerInput,
  now: Date,
  subject: RunMarkerSubject = "platforms",
): Promise<RunMarkerAnswer> {
  const NEWEST = newest(subject);
  const at = now.toISOString();
  const cutoff = new Date(now.getTime() - RUN_MARKER_EXPIRY_MINUTES * 60_000).toISOString();
  // Past its expiry too: while its row is the newest, nobody took the marker since.
  await db
    .prepare(
      `UPDATE flow_runs SET ran_at = ?1
       WHERE id = ${NEWEST} AND status = '${RUNNING}' AND json_extract(detail, '$.runId') = ?2`,
    )
    .bind(at, input.runId)
    .run();
  await db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         SELECT '${RUN_MARKER_FLOW}', '${subject}', '${RUNNING}', ?1, ?2, ?3
         WHERE NOT EXISTS (SELECT 1 FROM flow_runs
                           WHERE id = ${NEWEST}
                             AND ((status = '${RUNNING}' AND ran_at > ?4)
                                  OR json_extract(detail, '$.runId') = ?5))`,
    )
    .bind(
      input.script,
      JSON.stringify({ runId: input.runId, startedAt: at }),
      at,
      cutoff,
      input.runId,
    )
    .run();
  const row = await db
    .prepare(
      `SELECT method, ran_at, status = '${RUNNING}' AND json_extract(detail, '$.runId') = ?1 AS mine,
              json_extract(detail, '$.startedAt') AS since
       FROM flow_runs WHERE id = ${NEWEST}`,
    )
    .bind(input.runId)
    .first<{ method: string; ran_at: string; mine: number; since: string }>();
  return {
    held: row!.mine === 1,
    holder: { script: row!.method, since: row!.since, lastSeen: row!.ran_at },
    expiryMinutes: RUN_MARKER_EXPIRY_MINUTES,
  };
}

/** Ends this run. False when it does not hold the marker: there is nothing to end. */
export async function endRunMarker(
  db: D1Database,
  runId: string,
  now: Date,
  subject: RunMarkerSubject = "platforms",
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE flow_runs SET status = '${ENDED}', ran_at = ?1
       WHERE id = ${newest(subject)} AND status = '${RUNNING}' AND json_extract(detail, '$.runId') = ?2
       RETURNING id`,
    )
    .bind(now.toISOString(), runId)
    .first<{ id: number }>();
  return row !== null;
}
