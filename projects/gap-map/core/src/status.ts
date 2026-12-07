/**
 * One small read of the directory's health, for the admin console (GET /admin/status and
 * scripts/status.mjs): coverage toward the Goal 1 milestones, the verification queue, what the
 * job did recently and how, and the sources on file. Cheap enough to call any time (~120k rows
 * read, mostly the governments scan). The flow_runs filters use `+flow` so SQLite reads them
 * through idx_flow_runs_recent (the last day only), not the per-flow index (all history).
 * @module
 */
import { RESOLVED_STATUSES, WEBSITE_JOIN, WEBSITE_STATUS_SQL } from "./website-absence.js";
import { UNLOADABLE_REASON, WEBSITE_VERIFY_FLOW } from "./website-verify.js";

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
  /** Of `found`, websites accepted on research evidence alone: no path can load them. */
  found_on_evidence: number;
}

const RESOLVED_IN = RESOLVED_STATUSES.map((s) => `'${s}'`).join(", ");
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
  COALESCE(SUM(w.status = 'found' AND ce.reasons LIKE '%"${UNLOADABLE_REASON}"%'), 0) found_on_evidence`;
const COVERAGE_FROM = `FROM governments g ${WEBSITE_JOIN}
  LEFT JOIN website_candidates ce ON ce.id = w.candidate_id`;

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
  sources: { source: string; snapshots: number; latest_at: string; latest_rows: number | null }[];
}

export async function directoryStatus(
  db: D1Database,
  now: Date = new Date(),
): Promise<DirectoryStatus> {
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const [coverage, queue, activity, sources] = await db.batch([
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
    db.prepare(
      `SELECT s.source, COUNT(*) snapshots, MAX(s.fetched_at) latest_at,
              (SELECT row_count FROM source_snapshots t WHERE t.source = s.source
               ORDER BY t.id DESC LIMIT 1) latest_rows
       FROM source_snapshots s GROUP BY s.source ORDER BY s.source`,
    ),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  const q = rows<DirectoryStatus["queue"]>(queue)[0];
  return {
    at: now.toISOString(),
    coverage: rows<CoverageRow>(coverage),
    queue: q ?? { pending: 0, checking: 0, last_check_at: null },
    activity: rows<DirectoryStatus["activity"][number]>(activity),
    sources: rows<DirectoryStatus["sources"][number]>(sources),
  };
}
