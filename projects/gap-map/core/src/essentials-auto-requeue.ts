/**
 * The cron refills the layer 2 verify queue (`ESSENTIALS_AUTO_REQUEUE`): when few locations are
 * pending, it sends the next few of the pre-guard confirmed cohorts back to `pending` through
 * `requeueLocations`, the code path of `scripts/essentials-requeue.mjs`, so the cron's own
 * verification (essentials-verify-job.ts) re-judges them under today's guards. No agent feeds it.
 *
 * Each cohort is the SQL of an ops query (ops/queries/2x-essentials-*-requeue.sql, minus its
 * comments and LIMIT) and the reason slug the by-hand requeue used, so a location an agent already
 * requeued is not listed again; `essentials-auto-requeue.test.ts` runs both on one database and
 * compares. Cohorts are drained in order. A location that cannot be requeued (an address
 * verification refuses) is logged `skipped_refused` under the same reason, which also takes it
 * out of the list, so it cannot hold the head of a cohort. Never writes a verdict itself.
 * @module
 */
import { recordFlowRun } from "./flow-runs.js";
import {
  awaitingVerificationSql,
  ESSENTIALS_REQUEUE_FLOW,
  MAX_REQUEUE_LOCATIONS,
  requeueLocations,
} from "./essentials-verify.js";
import { refusedUrl } from "./refused-urls.js";

export interface RequeueCohort {
  /** Short name for logs. */
  name: string;
  /** The reason slug `essentials-requeue.mjs --reason` used; also what excludes finished rows. */
  reason: string;
  /** Selects `location_id` (other columns allowed); ends without LIMIT or semicolon. */
  sql: string;
}

/** Pre-guard confirmed cohorts, drained in this order (ops queries 27, 26, 29, 31 and 28). */
export const REQUEUE_COHORTS: readonly RequeueCohort[] = [
  {
    name: "notices",
    reason: "notices-guards-2026-12",
    sql: `SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category = 'notices_news' AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
  AND coalesce(l.verified_at, '') < '2026-12-15'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'notices-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY CASE l.host_kind WHEN 'other_site' THEN 0 ELSE 1 END, l.verified_at, l.id`,
  },
  {
    name: "permits",
    reason: "permits-guards-2026-12",
    sql: `WITH c AS (
  SELECT l.id, l.government_id,
         ' ' || lower(replace(replace(replace(replace(replace(replace(replace(replace(replace(
           coalesce(l.label, ''), '-', ' '), '_', ' '), '/', ' '), ',', ' '), '&', ' '), '(', ' '),
           ')', ' '), ':', ' '), '.', ' ')) || ' ' AS w
  FROM essential_locations l
  JOIN government_websites gw ON gw.government_id = l.government_id
    AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
  JOIN governments g ON g.id = l.government_id AND g.is_active = 1
  WHERE l.category = 'permits_licensing' AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
    AND coalesce(l.verified_at, '') < '2026-12-10'
),
k AS (
  SELECT id, government_id, w,
    CASE
      WHEN (w LIKE '%permit%' OR w LIKE '%licen%') AND (
        w LIKE '% burn %' OR w LIKE '% burning %' OR w LIKE '% parking %' OR w LIKE '% vehicle%' OR w LIKE '% manure %'
        OR w LIKE '% heavy load %' OR w LIKE '% oversize%' OR w LIKE '% overweight %'
        OR w LIKE '% dumpster%' OR w LIKE '% roll off %' OR w LIKE '% rolloff%' OR w LIKE '% raffle%' OR w LIKE '% bingo %'
        OR w LIKE '% taxi%' OR w LIKE '% food truck%' OR w LIKE '% block party %'
        OR w LIKE '% golf cart%' OR w LIKE '% alarm%' OR w LIKE '% noise %'
        OR w LIKE '% driveway%' OR w LIKE '% culvert%' OR w LIKE '% street opening %'
        OR w LIKE '% street cut %' OR w LIKE '% curb cut %' OR w LIKE '% road cut %'
        OR w LIKE '% dock %' OR w LIKE '% mooring %' OR w LIKE '% shellfish %'
        OR w LIKE '% hawker%' OR w LIKE '% door to door %' OR w LIKE '% kennel%'
        OR w LIKE '% chicken%' OR w LIKE '% livestock %' OR w LIKE '% blasting %'
        OR w LIKE '% open fire%' OR w LIKE '% recreational fire%' OR w LIKE '% hvac %'
        OR w LIKE '% dog %' OR w LIKE '% firework%' OR w LIKE '% sign permit%' OR w LIKE '% tent %'
        OR w LIKE '% parade %' OR w LIKE '% special event %' OR w LIKE '% liquor %'
        OR w LIKE '% alcohol%' OR w LIKE '% well permit%' OR w LIKE '% septic %'
        OR w LIKE '% fence %' OR w LIKE '% pool %' OR w LIKE '% solicit%' OR w LIKE '% peddler%'
        OR w LIKE '% garage sale %' OR w LIKE '% yard sale %' OR w LIKE '% film%'
        OR w LIKE '% encroachment %' OR w LIKE '% excavation %' OR w LIKE '% water meter %'
        OR w LIKE '% firearm%' OR w LIKE '% concealed %' OR w LIKE '% cemetery %')
        THEN 'narrow'
      WHEN w LIKE '%permit%report%' OR w LIKE '%permit%activity%' OR w LIKE '%permit%statistic%'
        OR w LIKE '%permits issued%' OR w LIKE '% monthly %permit%' OR w LIKE '% annual %permit%'
        THEN 'reports'
      WHEN (w LIKE '%zoning%' OR w LIKE '%planning%') AND w NOT LIKE '%permit%'
        AND w NOT LIKE '%licen%' AND w NOT LIKE '%inspect%' AND w NOT LIKE '%building%'
        AND w NOT LIKE '%code%'
        THEN 'zoning'
    END AS why
  FROM c
)
SELECT k.id AS location_id, k.why
FROM k
WHERE k.why IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = k.government_id
                    AND q.method = 'permits-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = k.id)
ORDER BY CASE k.why WHEN 'narrow' THEN 0 WHEN 'reports' THEN 1 ELSE 2 END, k.id`,
  },
  {
    name: "budget",
    reason: "budget-guards-2026-12",
    sql: `SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category = 'budget_finance' AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
  AND coalesce(l.verified_at, '') < '2026-12-02'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'budget-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY CASE WHEN lower(coalesce(l.label, '')) LIKE '%budget%' THEN 1 ELSE 0 END,
         l.verified_at, l.id`,
  },
  {
    // Empty News Flash listings (noticesGuard, 2026-12-20): about 2,200 pages, before `strict`.
    name: "newsflash",
    reason: "newsflash-2026-12",
    sql: `SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category = 'notices_news' AND l.verdict = 'confirmed'
  AND (lower(l.url) LIKE '%/civicalerts.aspx%' OR lower(l.url) LIKE '%/m/newsflash%')
  AND lower(l.url) NOT LIKE '%aid=%' AND lower(l.url) NOT LIKE '%/home/detail%'
  AND l.verified_at < '2026-12-20T15:31'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'newsflash-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY l.verified_at, l.id`,
  },
  {
    // The 2026-12-15 strict guards (categoryGuard) were never applied to old verdicts: on
    // 2026-12-20 every published elections, meetings, ordinances and records location still
    // carried a verdict from before them (seed-20261220 re-check, docs/audits).
    name: "strict",
    reason: "strict-guards-2026-12",
    sql: `SELECT l.id AS location_id
FROM essential_locations l
JOIN government_websites gw ON gw.government_id = l.government_id
  AND gw.status = 'found' AND gw.candidate_id = l.website_candidate_id
JOIN governments g ON g.id = l.government_id AND g.is_active = 1
WHERE l.category IN ('elections', 'meetings', 'ordinances_code', 'public_records')
  AND l.verdict = 'confirmed' AND l.verified_at IS NOT NULL AND l.host_kind <> 'vendor'
  AND coalesce(l.verified_at, '') < '2026-12-16'
  AND NOT EXISTS (SELECT 1 FROM flow_runs q
                  WHERE q.flow = 'essentials_requeue' AND q.subject_id = l.government_id
                    AND q.method = 'strict-guards-2026-12'
                    AND json_extract(q.detail, '$.location_id') = l.id)
ORDER BY CASE l.host_kind WHEN 'other_site' THEN 0 ELSE 1 END, l.verified_at, l.id`,
  },
];

/**
 * A cohort whose query found nothing is not asked again for this long. The cutoffs are fixed dates, so
 * a finished cohort seldom gains a row: a website lane A puts back, or a recheck another cohort asked
 * for that got no answer and returned with its old date. Such a row waits up to this long. Each asking
 * reads the whole category: four finished ones cost ~370,000 rows a tick on 2026-12-22.
 */
export const COHORT_RECHECK_HOURS = 24;
/** flow_runs flow that remembers it: subject = the cohort's reason slug. */
export const COHORT_FLOW = "essentials_requeue_cohort";
export const COHORT_EXHAUSTED_STATUS = "exhausted";
/** Requeue only while fewer than this many locations wait for verification. */
export const AUTO_REQUEUE_THRESHOLD = 200;
/**
 * Most locations one tick sends back. Each costs about 4 subrequests (look-up, update, re-derive,
 * log), and a Worker invocation may make 1,000: the admin route's 200 is the proven ceiling, 100
 * leaves room beside the tick's other work.
 */
export const MAX_AUTO_REQUEUE_BATCH = 100;
/** Every Nth minute (an even one: the odd ones verify) the cron may refill the queue. */
export const AUTO_REQUEUE_EVERY_MINUTES = 10;
export const AUTO_REQUEUE_MINUTE = 4;
export const SKIPPED_REFUSED_STATUS = "skipped_refused";
/**
 * Hosts that answer the api Worker's own fetches with 403 while they serve a person, and the
 * session-run verifier: CivicClerk portals and Legistar (2026-12-20: 4 of 22 confirmed meetings
 * portals the cron rechecked came back `blocked`). The cron never sends their confirmed
 * locations back for a recheck it cannot do; recheck them with essentials-verify.mjs instead.
 */
export const WORKER_BLOCKED_HOST_RE = /(^|\.)(civicclerk\.com|legistar\.com|legistar1\.com)$/i;
export const SKIPPED_WORKER_BLOCKED_STATUS = "skipped_worker_blocked";

/** Whether the cron cannot fetch this address itself (WORKER_BLOCKED_HOST_RE). */
export function isWorkerBlocked(url: string): boolean {
  try {
    return WORKER_BLOCKED_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** ESSENTIALS_AUTO_REQUEUE: locations per tick; unset, 0 or anything else is off. Capped. */
export function autoRequeueBatchSize(env: { ESSENTIALS_AUTO_REQUEUE?: string }): number {
  const raw = env.ESSENTIALS_AUTO_REQUEUE ?? "";
  if (!/^\d+$/.test(raw)) return 0;
  return Math.min(Number.parseInt(raw, 10), MAX_AUTO_REQUEUE_BATCH);
}

export function isAutoRequeueTick(scheduledTime: number): boolean {
  return (
    new Date(scheduledTime).getUTCMinutes() % AUTO_REQUEUE_EVERY_MINUTES === AUTO_REQUEUE_MINUTE
  );
}

export interface AutoRequeueSummary {
  /** Locations waiting for verification that the cron's queue would serve. */
  pending: number;
  /** True when pending was at or above the threshold and nothing was requeued. */
  enough: boolean;
  requeued: number;
  skippedRefused: number;
  /** Cohort rows on a host that blocks the Worker (WORKER_BLOCKED_HOST_RE), logged and left out. */
  skippedWorkerBlocked: number;
  /** Per cohort name: requeued here. */
  cohorts: Record<string, number>;
  /** True when no cohort had a location left to send (asked now, or within COHORT_RECHECK_HOURS). */
  exhausted: boolean;
}

/** Pending locations the cron could verify now (current website, active government, not render-held). */
export async function countServablePending(db: D1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM essential_locations l
       CROSS JOIN government_websites w ON w.government_id = l.government_id
       CROSS JOIN governments g ON g.id = l.government_id
       WHERE ${awaitingVerificationSql("l")} AND w.status = 'found'
         AND w.candidate_id = l.website_candidate_id AND g.is_active = 1
         AND NOT EXISTS (SELECT 1 FROM flow_runs h
                WHERE h.flow = 'essentials_verify' AND h.subject_id = l.government_id
                  AND h.status = 'render_held' AND json_extract(h.detail, '$.location_id') = l.id
                  AND h.ran_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days'))`,
    )
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Reasons of the cohorts found empty within COHORT_RECHECK_HOURS. */
async function recentlyExhausted(db: D1Database, now: Date): Promise<Set<string>> {
  const since = new Date(now.getTime() - COHORT_RECHECK_HOURS * 3_600_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT DISTINCT subject_id FROM flow_runs WHERE flow = ? AND status = ? AND ran_at > ?`,
    )
    .bind(COHORT_FLOW, COHORT_EXHAUSTED_STATUS, since)
    .all<{ subject_id: string }>();
  return new Set(results.map((r) => r.subject_id));
}

/**
 * When fewer than `threshold` locations are pending, send up to `limit` of the next cohort
 * locations back to pending. Cohorts drain in order; a cohort that is empty hands on to the next and
 * is not read again for COHORT_RECHECK_HOURS.
 */
export async function autoRequeueEssentials(
  db: D1Database,
  opts: { limit: number; threshold?: number; now?: Date },
): Promise<AutoRequeueSummary> {
  const limit = Math.min(Math.max(opts.limit, 0), MAX_AUTO_REQUEUE_BATCH, MAX_REQUEUE_LOCATIONS);
  const threshold = opts.threshold ?? AUTO_REQUEUE_THRESHOLD;
  const summary: AutoRequeueSummary = {
    pending: 0,
    enough: false,
    requeued: 0,
    skippedRefused: 0,
    skippedWorkerBlocked: 0,
    cohorts: {},
    exhausted: false,
  };
  if (limit === 0) return summary;
  summary.pending = await countServablePending(db);
  if (summary.pending >= threshold) {
    summary.enough = true;
    return summary;
  }
  const finished = await recentlyExhausted(db, opts.now ?? new Date());
  let room = limit;
  let sawAny = false;
  for (const cohort of REQUEUE_COHORTS) {
    if (room <= 0) break;
    if (finished.has(cohort.reason)) continue;
    const { results } = await db
      .prepare(`${cohort.sql}\nLIMIT ?`)
      .bind(room)
      .all<{ location_id: number }>();
    if (results.length === 0) {
      await recordFlowRun(db, {
        flow: COHORT_FLOW,
        subjectId: cohort.reason,
        status: COHORT_EXHAUSTED_STATUS,
      });
      continue;
    }
    sawAny = true;
    const ids = results.map((r) => r.location_id);
    const urls = await db
      .prepare(
        `SELECT id, government_id, url FROM essential_locations WHERE id IN (${ids.map(() => "?").join(",")})`,
      )
      .bind(...ids)
      .all<{ id: number; government_id: string; url: string }>();
    const refused = urls.results.filter((u) => refusedUrl(u.url) !== null);
    const blocked = urls.results.filter(
      (u) => refusedUrl(u.url) === null && isWorkerBlocked(u.url),
    );
    for (const [rows, status] of [
      [refused, SKIPPED_REFUSED_STATUS],
      [blocked, SKIPPED_WORKER_BLOCKED_STATUS],
    ] as const) {
      for (const u of rows) {
        // Keeps the row out of this cohort's list from now on; the cron never requeues it.
        await recordFlowRun(db, {
          flow: ESSENTIALS_REQUEUE_FLOW,
          subjectId: u.government_id,
          status,
          method: cohort.reason,
          detail: { location_id: u.id },
        });
      }
    }
    const skippedIds = new Set([...refused, ...blocked].map((u) => u.id));
    const sendable = ids.filter((id) => !skippedIds.has(id));
    summary.skippedRefused += refused.length;
    summary.skippedWorkerBlocked += blocked.length;
    if (sendable.length > 0) {
      const r = await requeueLocations(db, sendable, cohort.reason);
      summary.requeued += r.requeued;
      summary.cohorts[cohort.name] = (summary.cohorts[cohort.name] ?? 0) + r.requeued;
    }
    room -= ids.length;
  }
  summary.exhausted = !sawAny;
  return summary;
}
