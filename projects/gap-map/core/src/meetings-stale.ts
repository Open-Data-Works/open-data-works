// Governing body gone quiet (meetings index): governments whose governing body's latest meeting in
// the sources we read is old while the source still answers, or while another of their bodies is
// current; or whose source answers but holds no meeting at all (a city that moved its agendas
// elsewhere, a dormant portal). The usual cause is a platform move (Rockport TX moved from its CivicPlus AgendaCenter
// to CivicClerk in 2024: the AgendaCenter's City Council stops at 2024-10-03, its Municipal Court
// runs on), so the town page shows stale meetings as if current. Flagged governments go to
// re-discovery (scripts/meetings-rediscover.mjs). Read-only.
//
// The governing body is told by name (governing-body-names.ts). Counted: meetings from the sources
// the loader reads (not shared, on the website layer 1 stands behind, from a confirmed location:
// listMeetingSources' rule), not cancelled, not withdrawn, dated on or before today (a listing's
// future placeholders say nothing about the past). The same rules as SQL, for the routine check,
// are ops/queries/70-meetings-governing-stale.sql (generated: governingStaleOpsSql).
import { governingBodySql, normalizedNameSql } from "./governing-body-names.js";
import { quorumPhraseSql } from "./meeting-notices.js";

/** Days after which a governing body's latest meeting is stale (the brief: 90). */
export const GOVERNING_STALE_DAYS = 90;
/** Longest stale window a caller may ask for (and shortest). */
export const MAX_GOVERNING_STALE_DAYS = 3650;
export const MIN_GOVERNING_STALE_DAYS = 30;
/** Most flagged governments one page of the route lists. */
export const MAX_GOVERNING_STALE_PAGE = 500;

/** How a government's governing body stands in the meetings we read. */
export const GOVERNING_STALE_STATUSES = [
  "fresh", // the governing body met within the window
  "stale", // its latest meeting is older than the window
  "no_governing_body", // meetings, but no body name the registry reads as governing
  "no_meetings", // sources, but no past meeting counted
] as const;
export type GoverningStaleStatus = (typeof GOVERNING_STALE_STATUSES)[number];

/** Why a stale government is flagged for re-discovery (or why it is not). */
export const GOVERNING_STALE_REASONS = [
  "others_fresh", // another body met within the window: the governing body went elsewhere
  "governing_missing", // no governing body at all, another body current: it may never have been here
  "source_answers", // no body is current, but a source still loads: the listing ended
  "source_failing", // every source fails to load: a fetch problem first, not flagged
  "source_empty", // a source loads, but we hold no meeting from any source (only the loaded window is read)
] as const;
export type GoverningStaleReason = (typeof GOVERNING_STALE_REASONS)[number];

/** One government's meetings, as the aggregate query reads them. */
export interface GoverningStaleRow {
  government_id: string;
  name: string;
  state: string;
  population: number | null;
  /** Latest past meeting of a governing body (YYYY-MM-DD), or null. */
  governing_latest: string | null;
  /** Latest past meeting of any other body (or of no named body), or null. */
  other_latest: string | null;
  /** 1 when at least one source's last load succeeded. */
  reachable: number;
  /**
   * 1 when a source holds a meeting of any date, cancelled or upcoming ones too (not withdrawn
   * ones): a source with only those is not empty.
   */
  holds: number;
  /** The government's meeting sources (platform:tenant, comma-separated). */
  sources: string;
}

export interface GoverningStaleness extends GoverningStaleRow {
  status: GoverningStaleStatus;
  /**
   * Why it is flagged, or why not (source_failing): set for a stale government, for one with no
   * governing body whose other bodies are current (governing_missing), and for one whose source
   * holds no meeting (source_empty).
   */
  reason: GoverningStaleReason | null;
  /** Re-discovery should look at it. */
  flagged: boolean;
  /** Days from the governing body's latest meeting to `asOf`, or null. */
  governing_age_days: number | null;
}

/** "YYYY-MM-DD" `days` before `asOf` (UTC). */
export function staleCutoff(asOf: string, days: number): string {
  return new Date(Date.parse(`${asOf}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

const ageDays = (from: string, asOf: string) =>
  Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Classifies one government (the brief's rule): flagged when its governing body's latest meeting
 * is older than `days` and either another body is current or a source still loads, when it has
 * no governing body at all while another body is current, or when a source loads and no source of
 * it holds any meeting.
 */
export function classifyGoverningStaleness(
  row: GoverningStaleRow,
  asOf: string,
  days: number = GOVERNING_STALE_DAYS,
): GoverningStaleness {
  const cutoff = staleCutoff(asOf, days);
  const age = row.governing_latest === null ? null : ageDays(row.governing_latest, asOf);
  if (row.governing_latest === null) {
    if (row.other_latest === null) {
      const empty = row.holds === 0 && row.reachable === 1;
      return {
        ...row,
        status: "no_meetings",
        reason: empty ? "source_empty" : null,
        flagged: empty,
        governing_age_days: null,
      };
    }
    // Its source lists other bodies, currently, but never the governing body: a council that
    // moved before the loaded window, or one that never posted here (Rockport's Municipal Court).
    const missing = row.other_latest >= cutoff;
    return {
      ...row,
      status: "no_governing_body",
      reason: missing ? "governing_missing" : null,
      flagged: missing,
      governing_age_days: null,
    };
  }
  if (row.governing_latest >= cutoff)
    return { ...row, status: "fresh", reason: null, flagged: false, governing_age_days: age };
  const reason: GoverningStaleReason =
    row.other_latest !== null && row.other_latest >= cutoff
      ? "others_fresh"
      : row.reachable === 1
        ? "source_answers"
        : "source_failing";
  return {
    ...row,
    status: "stale",
    reason,
    flagged: reason !== "source_failing",
    governing_age_days: age,
  };
}

/**
 * The aggregate query: one row per active government with a loadable meeting source. `?1` is
 * today (YYYY-MM-DD); meetings after it are not counted.
 *
 * It reads every counted meeting (~570k on 2026-12-22), so the work per meeting is kept small:
 * - `raw` groups by the body as stored; the name clean-up and the body's quorum test then run once
 *   per distinct name (~35k). `b` keeps its GROUP BY so SQLite does not fold the clean-up into
 *   governingBodySql, which names it ~150 times.
 * - Withdrawn meetings (~500) come from their index as a set, and only meetings of a source that
 *   has one are looked up in it: D1 counts every look-up as a row read. `src` is MATERIALIZED
 *   because SQLite otherwise re-evaluates `has_withdrawn` for every meeting.
 */
export function governingStaleAggregateSql(today: string = "?1"): string {
  const gov = governingBodySql("b.nb");
  return `WITH src AS MATERIALIZED (
  SELECT ms.id, ms.government_id, ms.platform || ':' || ms.tenant AS label,
         CASE WHEN ms.status = 'active' AND ms.last_outcome = 'loaded' THEN 1 ELSE 0 END AS ok,
         EXISTS (SELECT 1 FROM meetings h
                 LEFT JOIN meeting_details hd ON hd.meeting_id = h.id
                 WHERE h.meeting_source_id = ms.id AND hd.withdrawn_at IS NULL) AS holds,
         ms.id IN (SELECT w.meeting_source_id FROM meeting_details wd
                   JOIN meetings w ON w.id = wd.meeting_id
                   WHERE wd.withdrawn_at IS NOT NULL) AS has_withdrawn
  FROM meeting_sources ms
  JOIN governments g ON g.id = ms.government_id AND g.is_active = 1
  JOIN government_websites gw
    ON gw.government_id = ms.government_id AND gw.status = 'found'
   AND gw.candidate_id = ms.website_candidate_id
  JOIN essential_locations el ON el.id = ms.essential_location_id AND el.verdict = 'confirmed'
  WHERE ms.status <> 'shared'
), raw AS (
  SELECT m.government_id, m.body, max(m.meeting_date) AS latest
  FROM src CROSS JOIN meetings m ON m.meeting_source_id = src.id
  WHERE m.cancelled = 0 AND m.meeting_date <= ${today}
    AND CASE WHEN src.has_withdrawn
             THEN m.id NOT IN (SELECT meeting_id FROM meeting_details
                               WHERE withdrawn_at IS NOT NULL)
             ELSE 1 END
    AND NOT ${quorumPhraseSql("m.title")}
  GROUP BY 1, 2
), b AS (
  SELECT government_id, ${normalizedNameSql("raw.body")} AS nb, max(latest) AS latest
  FROM raw
  WHERE NOT ${quorumPhraseSql("raw.body")}
  GROUP BY 1, 2
), bg AS (
  SELECT b.government_id, b.latest, CASE WHEN ${gov} THEN 1 ELSE 0 END AS governing FROM b
), k AS (
  SELECT government_id,
         max(CASE WHEN governing = 1 THEN latest END) AS governing_latest,
         max(CASE WHEN governing = 0 THEN latest END) AS other_latest
  FROM bg GROUP BY 1
), r AS (
  SELECT government_id, max(ok) AS reachable, max(holds) AS holds,
         group_concat(label, ', ') AS sources
  FROM src GROUP BY 1
)
SELECT g.id AS government_id, g.name, g.state, g.population,
       k.governing_latest, k.other_latest, r.reachable, r.holds, r.sources
FROM r JOIN governments g ON g.id = r.government_id
LEFT JOIN k ON k.government_id = r.government_id`;
}

export interface GoverningStaleReport {
  as_of: string;
  stale_days: number;
  /** Governments per status. */
  counts: Record<GoverningStaleStatus, number>;
  /**
   * Governments per reason (stale ones, no_governing_body ones flagged governing_missing, and
   * no_meetings ones flagged source_empty).
   */
  reasons: Record<GoverningStaleReason, number>;
  /** Every government read, classified, most populous first. */
  items: GoverningStaleness[];
}

/** Reads and classifies every government with a loadable meeting source. */
export async function governingStaleness(
  db: D1Database,
  opts: { now?: Date; days?: number } = {},
): Promise<GoverningStaleReport> {
  const asOf = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const days = opts.days ?? GOVERNING_STALE_DAYS;
  const { results } = await db
    .prepare(governingStaleAggregateSql())
    .bind(asOf)
    .all<GoverningStaleRow>();
  const items = results
    .map((r) => classifyGoverningStaleness(r, asOf, days))
    .sort(
      (a, b) =>
        (b.population ?? -1) - (a.population ?? -1) ||
        a.government_id.localeCompare(b.government_id),
    );
  const counts = Object.fromEntries(GOVERNING_STALE_STATUSES.map((s) => [s, 0])) as Record<
    GoverningStaleStatus,
    number
  >;
  const reasons = Object.fromEntries(GOVERNING_STALE_REASONS.map((s) => [s, 0])) as Record<
    GoverningStaleReason,
    number
  >;
  for (const i of items) {
    counts[i.status]++;
    if (i.reason) reasons[i.reason]++;
  }
  return { as_of: asOf, stale_days: days, counts, reasons, items };
}

/**
 * The routine check as one SQL statement with no parameters (ops/queries/70-...): the aggregate
 * for today, classified by the same rule at 90 days, flagged governments only, most populous
 * first. A test runs it beside `governingStaleness` and checks the file holds exactly this text.
 */
export function governingStaleOpsSql(days: number = GOVERNING_STALE_DAYS): string {
  const cutoff = `date('now', '-${days} days')`;
  return `WITH a AS (
${governingStaleAggregateSql("date('now')")}
)
SELECT government_id, name, state, population, governing_latest, other_latest, reachable, sources,
       CASE WHEN governing_latest IS NULL AND other_latest IS NULL THEN 'source_empty'
            WHEN governing_latest IS NULL THEN 'governing_missing'
            WHEN other_latest >= ${cutoff} THEN 'others_fresh'
            ELSE 'source_answers' END AS reason,
       CAST(julianday('now', 'start of day') - julianday(governing_latest) AS INTEGER)
         AS governing_age_days
FROM a
WHERE (governing_latest < ${cutoff} AND (other_latest >= ${cutoff} OR reachable = 1))
   OR (governing_latest IS NULL AND other_latest >= ${cutoff})
   OR (governing_latest IS NULL AND other_latest IS NULL AND reachable = 1 AND holds = 0)
ORDER BY population DESC, government_id`;
}
