/**
 * One small read of the directory's health, for the admin console (GET /admin/status and
 * scripts/status.mjs): coverage toward the Goal 1 milestones, the verification queue, what the
 * job did recently and how, and the sources on file. Cheap enough to call any time: a few seeks
 * per government and one read of the snapshot index (status.test.ts holds the query plans). The
 * flow_runs filters use `+flow` so SQLite reads them through idx_flow_runs_recent (the last day
 * only), not the per-flow index (all history).
 * @module
 */
import { RESOLVED_STATUSES, WEBSITE_JOIN, WEBSITE_STATUS_SQL } from "./website-absence.js";
import {
  HELD_BY_CAP,
  UNLOADABLE_REASON,
  WEBSITE_VERIFY_FLOW,
  WITHDRAWAL_FLOW,
  WITHDRAWALS_PER_DAY,
} from "./website-verify.js";
import { NOT_FOUND_REPEAT_DAYS } from "./standard-search.js";
import { WEBSITE_RESEARCH_FLOW } from "./website-research.js";

/**
 * Coverage of one government type (or 'all'). `found` counts websites; `resolved` adds the
 * governments confirmed to have none (website-absence.ts) — the milestones track resolved.
 */
export interface CoverageRow {
  gov_type: string;
  governments: number;
  found: number;
  pct: number;
  pop_pct: number;
  /** One publisher says no website: still being researched. */
  none_found: number;
  confirmed_none: number;
  resolved: number;
  resolved_pct: number;
  resolved_pop_pct: number;
  /**
   * Not found after a standard search (rulings/directory-not-found v2): a not_found flow run in
   * the last NOT_FOUND_REPEAT_DAYS, and neither found nor confirmed none since.
   */
  not_found: number;
  /** found + confirmed_none + not_found: the ruling's "answered", on the same base. */
  answered: number;
  answered_pct: number;
  answered_pop_pct: number;
  /** Of `found`, websites accepted on research evidence alone: no path can load them. */
  found_on_evidence: number;
}

const RESOLVED_IN = RESOLVED_STATUSES.map((s) => `'${s}'`).join(", ");
// One seek per government through idx_flow_runs_subject, never a join to a derived list: SQLite
// builds no index on that list and reads all of it for every government (7,599 rows x 38,736
// governments x 2 timed this route out on 2026-12-22).
const NOT_FOUND_JOIN = `LEFT JOIN flow_runs nf ON nf.id = (SELECT MAX(id) FROM flow_runs
    WHERE flow = '${WEBSITE_RESEARCH_FLOW}' AND status = 'not_found' AND subject_id = g.id
      AND ran_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${NOT_FOUND_REPEAT_DAYS} days'))`;
const NOT_FOUND_SQL = `(${WEBSITE_STATUS_SQL} NOT IN (${RESOLVED_IN}) AND nf.subject_id IS NOT NULL)`;
const ANSWERED_SQL = `(${WEBSITE_STATUS_SQL} IN (${RESOLVED_IN}) OR ${NOT_FOUND_SQL})`;
const COVERAGE_COLUMNS = `COUNT(*) governments, SUM(${WEBSITE_STATUS_SQL} = 'found') found,
  ROUND(100.0 * SUM(${WEBSITE_STATUS_SQL} = 'found') / COUNT(*), 1) pct,
  ROUND(100.0 * SUM(CASE WHEN ${WEBSITE_STATUS_SQL} = 'found' THEN g.population ELSE 0 END)
        / SUM(g.population), 1) pop_pct,
  SUM(${WEBSITE_STATUS_SQL} = 'none_found') none_found,
  SUM(${WEBSITE_STATUS_SQL} = 'confirmed_none') confirmed_none,
  SUM(${WEBSITE_STATUS_SQL} IN (${RESOLVED_IN})) resolved,
  ROUND(100.0 * SUM(${WEBSITE_STATUS_SQL} IN (${RESOLVED_IN})) / COUNT(*), 1) resolved_pct,
  ROUND(100.0 * SUM(CASE WHEN ${WEBSITE_STATUS_SQL} IN (${RESOLVED_IN}) THEN g.population ELSE 0 END)
        / SUM(g.population), 1) resolved_pop_pct,
  SUM(${NOT_FOUND_SQL}) not_found,
  SUM(${ANSWERED_SQL}) answered,
  ROUND(100.0 * SUM(${ANSWERED_SQL}) / COUNT(*), 1) answered_pct,
  ROUND(100.0 * SUM(CASE WHEN ${ANSWERED_SQL} THEN g.population ELSE 0 END)
        / SUM(g.population), 1) answered_pop_pct,
  COALESCE(SUM(w.status = 'found' AND ce.reasons LIKE '%"${UNLOADABLE_REASON}"%'), 0) found_on_evidence`;
const COVERAGE_FROM = `FROM governments g ${WEBSITE_JOIN}
  LEFT JOIN website_candidates ce ON ce.id = w.candidate_id
  ${NOT_FOUND_JOIN}`;

export interface DirectoryStatus {
  at: string;
  coverage: CoverageRow[];
  queue: { pending: number; checking: number; last_check_at: string | null };
  /** Checks logged in the last hour, and in the 23 hours before, by status and method. */
  activity: {
    window: "last_hour" | "hours_1_to_24";
    status: string;
    method: string | null;
    checks: number;
  }[];
  /** Websites scheduled checks withdrew today, and those held past the cap that still wait. */
  withdrawals: {
    today: number;
    cap: number;
    held: number;
    /** The commonest reason among the held: one rule's mistake shows as one reason. */
    held_top_reason: string | null;
    held_top_count: number;
  };
  sources: { source: string; snapshots: number; latest_at: string; latest_rows: number | null }[];
}

export async function directoryStatus(
  db: D1Database,
  now: Date = new Date(),
): Promise<DirectoryStatus> {
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const [coverage, queue, activity, sources, withdrawals] = await db.batch([
    db.prepare(
      `SELECT g.gov_type, ${COVERAGE_COLUMNS}
       ${COVERAGE_FROM} WHERE g.is_active = 1 GROUP BY g.gov_type
       UNION ALL
       SELECT 'all', ${COVERAGE_COLUMNS}
       ${COVERAGE_FROM} WHERE g.is_active = 1`,
    ),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM website_candidates WHERE verdict = 'pending'
                 AND government_id NOT IN
                   (SELECT government_id FROM government_websites WHERE status = 'found')) pending,
              (SELECT COUNT(*) FROM website_candidates WHERE verdict = 'checking') checking,
              (SELECT MAX(ran_at) FROM flow_runs WHERE ran_at > ?1 AND +flow = ?2) last_check_at`,
      )
      .bind(dayAgo, WEBSITE_VERIFY_FLOW),
    db
      .prepare(
        `SELECT CASE WHEN ran_at > ?1 THEN 'last_hour' ELSE 'hours_1_to_24' END window, status, method,
              COUNT(*) checks
       FROM flow_runs WHERE ran_at > ?2 AND +flow = ?3
       GROUP BY 1, 2, 3 ORDER BY 1, checks DESC`,
      )
      .bind(hourAgo, dayAgo, WEBSITE_VERIFY_FLOW),
    // The newest row by fetched_at is one seek in idx_source_snapshots_source; by id it would read
    // and sort every snapshot of the source. The count reads that index only, never the table.
    db.prepare(
      `SELECT s.source, COUNT(*) snapshots, MAX(s.fetched_at) latest_at,
              (SELECT row_count FROM source_snapshots t WHERE t.source = s.source
               ORDER BY t.fetched_at DESC LIMIT 1) latest_rows
       FROM source_snapshots s GROUP BY s.source ORDER BY s.source`,
    ),
    // Through idx_flow_runs_subject's flow prefix: this flow's few rows only.
    db
      .prepare(
        `WITH held AS (
           SELECT failure_reason reason, json_extract(detail, '$.candidate_id') candidate_id, MAX(id)
           FROM flow_runs WHERE flow = ?1 AND status = 'held' GROUP BY 2),
         waiting AS (
           SELECT h.reason, COUNT(*) n FROM held h
           CROSS JOIN website_candidates c ON c.id = h.candidate_id
             AND c.reasons LIKE '%"${HELD_BY_CAP}"%'
           JOIN government_websites w ON w.government_id = c.government_id
             AND w.candidate_id = c.id
           GROUP BY 1)
         SELECT (SELECT COUNT(*) FROM flow_runs
                 WHERE flow = ?1 AND subject_id = ?2 AND status = 'withdrawn') today,
                COALESCE((SELECT SUM(n) FROM waiting), 0) held,
                (SELECT reason FROM waiting ORDER BY n DESC, reason LIMIT 1) held_top_reason,
                COALESCE((SELECT MAX(n) FROM waiting), 0) held_top_count`,
      )
      .bind(WITHDRAWAL_FLOW, now.toISOString().slice(0, 10)),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  const q = rows<DirectoryStatus["queue"]>(queue)[0];
  return {
    at: now.toISOString(),
    coverage: rows<CoverageRow>(coverage),
    queue: q ?? { pending: 0, checking: 0, last_check_at: null },
    activity: rows<DirectoryStatus["activity"][number]>(activity),
    withdrawals: {
      ...(rows<Omit<DirectoryStatus["withdrawals"], "cap">>(withdrawals)[0] ?? {
        today: 0,
        held: 0,
        held_top_reason: null,
        held_top_count: 0,
      }),
      cap: WITHDRAWALS_PER_DAY,
    },
    sources: rows<DirectoryStatus["sources"][number]>(sources),
  };
}
