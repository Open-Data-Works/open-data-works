/**
 * The generic flow orchestration ledger (migration 0011). Every flow —
 * sitemap_scan today, census_sync / meetings-extraction / gov-unit<->portal
 * linking next — writes its attempts here instead of inventing its own
 * status table. What's shared is ONLY this observability layer (and
 * pattern_rules for configuration, see registry work once a flow needs it) —
 * the actual fetch/parse/match logic stays per-flow, real code, not
 * something this module tries to generalize.
 * @module
 */

export interface FlowRunInput {
  /** When it happened, when that is not now (ISO). */
  ranAt?: string;
  flow: string;
  /** gov_unit_id today; omit for a batch/whole-invocation flow with no single subject. */
  subjectId?: string | null;
  /** Flow-specific vocabulary — no shared enum, each flow defines its own (see its own tests). */
  status: string;
  method?: string | null;
  failureStage?: string | null;
  /** Coarse, low-cardinality — mirrors the error_kind convention in .claude/rules/observability.md. */
  failureReason?: string | null;
  note?: string | null;
  /** Flow-specific structured detail, JSON-encoded on write. */
  detail?: Record<string, unknown> | null;
}

export interface FlowRun {
  id: number;
  flow: string;
  subject_id: string | null;
  status: string;
  method: string | null;
  failure_stage: string | null;
  failure_reason: string | null;
  note: string | null;
  /** Raw JSON text — callers JSON.parse the specific keys their flow wrote. */
  detail: string | null;
  ran_at: string;
}

/** Records one attempt. Returns the new row's id. */
export async function recordFlowRun(db: D1Database, input: FlowRunInput): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO flow_runs
         (flow, subject_id, status, method, failure_stage, failure_reason, note, detail, ran_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
    )
    .bind(
      input.flow,
      input.subjectId ?? null,
      input.status,
      input.method ?? null,
      input.failureStage ?? null,
      input.failureReason ?? null,
      input.note ?? null,
      input.detail ? JSON.stringify(input.detail) : null,
      input.ranAt ?? new Date().toISOString(),
    )
    .first<{ id: number }>();
  return row!.id;
}

/** The append-only history for one (flow, subject), most recent first, capped. */
export async function getFlowRunHistory(
  db: D1Database,
  flow: string,
  subjectId: string,
  limit = 50,
): Promise<FlowRun[]> {
  const { results } = await db
    .prepare(
      `SELECT id, flow, subject_id, status, method, failure_stage, failure_reason, note, detail, ran_at
       FROM flow_runs WHERE flow = ? AND subject_id = ?
       ORDER BY ran_at DESC, id DESC LIMIT ?`,
    )
    .bind(flow, subjectId, Math.min(Math.max(limit, 1), 200))
    .all<FlowRun>();
  return results;
}

/** The most recent attempt for one (flow, subject), or null if never attempted. */
export async function getLatestFlowRun(
  db: D1Database,
  flow: string,
  subjectId: string,
): Promise<FlowRun | null> {
  const row = await db
    .prepare(
      `SELECT id, flow, subject_id, status, method, failure_stage, failure_reason, note, detail, ran_at
       FROM flow_runs WHERE flow = ? AND subject_id = ?
       ORDER BY ran_at DESC, id DESC LIMIT 1`,
    )
    .bind(flow, subjectId)
    .first<FlowRun>();
  return row ?? null;
}
