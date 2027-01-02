// The daily reload of meeting listings (scripts/meetings-reload.mjs): which sources are due, how far
// back each is read, and the one-line report, as functions, so the session that runs it types one
// command and judges nothing.
//
// The aim: an upcoming meeting is never older than a week in our data. Each source is listed again
// RELOAD_AFTER_DAYS after its last COMPLETE load (every page read: flow_runs `meetings_complete`),
// oldest first, from RECENT_DAYS_BACK days back to as far ahead as the platform lists; once
// in every FULL_EVERY_DAYS days the listing goes FULL_DAYS_BACK back instead, for meetings changed or deleted
// long after they were held. AgendaCenter has no date range: one page, the latest year.
import {
  FULL_DAYS_BACK,
  MEETINGS_COMPLETE_FLOW,
  MEETINGS_LOAD_FLOW,
  isMeetingPlatform,
} from "./meetings.js";
import type { MeetingPlatform } from "./meetings.js";
import { clientOpenSql } from "./client-refusals.js";
import { SOURCE_MOVED_FLOW } from "./website-move-log.js";

export const RELOAD_AFTER_DAYS = 6;
export const RECENT_DAYS_BACK = 30;
export const FULL_EVERY_DAYS = 28;
/** A source whose last complete load is this old, and still waits after a run, is a problem. */
export const RELOAD_LATE_DAYS = 8;
/** Days until a source that is not read whole is asked again, by the days tried since it last was. */
export const RELOAD_RETRY_DAYS = [1, 2, 4, 8, 16] as const;
/**
 * A source on a vendor's shared service (HOLD_PLATFORMS) that never loaded, failed on
 * REFUSED_DAYS_TO_HOLD days or more and was refused the last time (REFUSED_REASONS) is held: off the
 * due list and out of the late count, and asked once more every REFUSED_RETRY_DAYS days, so it comes
 * back by itself if the platform opens it. On 2026-12-23: 14 Legistar clients (403 or 400) and 7
 * eScribe Board Manager addresses (401). One that ever loaded is not held: its meetings are shown, so
 * someone should see that they grow old. Nor is an AgendaCenter: it is on the government's own site,
 * where a wall can pass.
 */
export const HOLD_PLATFORMS: readonly MeetingPlatform[] = ["legistar", "civicclerk", "escribe"];
export const REFUSED_DAYS_TO_HOLD = 2;
export const REFUSED_RETRY_DAYS = 90;
/** Failures that are the platform's own answer about this address, not a passing fault. */
export const REFUSED_REASONS = [
  "wall_401",
  "wall_403",
  "http_400",
  "http_404",
  "http_410",
] as const;
/** Minutes after which no new source is started, and after which the loader is killed. */
export const RELOAD_MAX_MINUTES = 100;
export const RELOAD_KILL_MINUTES = 115;
/** Hosts read side by side, as agenda-reread.mjs and meetings-discover.mjs: 8 overloaded D1 on 2026-12-21. */
export const RELOAD_HOSTS = 3;
/** Most sources one due-list request answers. */
export const MAX_DUE_SOURCES_PAGE = 1000;

const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface DueMeetingSource {
  id: number;
  governmentId: string;
  platform: MeetingPlatform;
  tenant: string;
  /** Day of the last complete load (when none is on record: of the last answer), or null. */
  lastComplete: string | null;
  /** First day to list. */
  since: string;
  /** The listing goes the whole year back. */
  full: boolean;
  /** Its last answer was a failure: refusing again says nothing new about the platform. */
  failing: boolean;
}

/** SQL for the days a failing source waits after `n` failed days. */
const retryDays = (n: string) =>
  `CASE ${RELOAD_RETRY_DAYS.map((d, i) => `WHEN ${n} <= ${i + 1} THEN ${d}`).join(" ")} ELSE ${RELOAD_RETRY_DAYS.at(-1)!} END`;

/** The sources that are read at all (as listMeetingSources): not shared, website and location confirmed. */
const LOADABLE = `FROM meeting_sources ms
  JOIN government_websites gw
    ON gw.government_id = ms.government_id AND gw.status = 'found'
   AND gw.candidate_id = ms.website_candidate_id
  JOIN essential_locations el ON el.id = ms.essential_location_id AND el.verdict = 'confirmed'
  WHERE ms.status <> 'shared' AND (?2 IS NULL OR ms.platform = ?2)`;
/** Newest complete load of source `ms`, optionally of one method. */
const lastComplete = (and = "") =>
  `(SELECT MAX(c.ran_at) FROM flow_runs c
    WHERE c.flow = ?1 AND c.subject_id = 'meeting_source:' || ms.id ${and})`;

/** SQL: is source `ms` held (REFUSED_DAYS_TO_HOLD)? The first test spares healthy sources the rest. */
const HELD = `COALESCE(COALESCE(ms.last_outcome, '') = 'fetch_failed'
  AND ms.platform IN (${HOLD_PLATFORMS.map((p) => `'${p}'`).join(", ")})
  AND NOT EXISTS (SELECT 1 FROM meetings m WHERE m.meeting_source_id = ms.id)
  AND NOT EXISTS (SELECT 1 FROM flow_runs h WHERE h.flow = '${MEETINGS_LOAD_FLOW}'
    AND h.subject_id = 'meeting_source:' || ms.id AND h.status = 'loaded')
  AND (SELECT h.failure_reason FROM flow_runs h WHERE h.flow = '${MEETINGS_LOAD_FLOW}'
    AND h.subject_id = 'meeting_source:' || ms.id ORDER BY h.id DESC LIMIT 1)
    IN (${REFUSED_REASONS.map((r) => `'${r}'`).join(", ")})
  AND (SELECT COUNT(DISTINCT substr(h.ran_at, 1, 10)) FROM flow_runs h
    WHERE h.flow = '${MEETINGS_LOAD_FLOW}' AND h.subject_id = 'meeting_source:' || ms.id)
    >= ${REFUSED_DAYS_TO_HOLD}, 0)`;

/** Complete loads are on record after this day; what was loaded until then counts as whole. */
export const COMPLETE_RECORDED_AFTER = "2026-12-22";
/** SQL: the days source `listed` was loaded, or failed to, since its last complete load. */
const TRIED = `SELECT COUNT(DISTINCT substr(f.ran_at, 1, 10)) FROM flow_runs f
  WHERE f.flow = ?3 AND f.subject_id = 'meeting_source:' || listed.id
    -- What it answered at an address it has since moved from says nothing about the new one.
    AND f.id > COALESCE((SELECT MAX(v.id) FROM flow_runs v WHERE v.flow = '${SOURCE_MOVED_FLOW}'
      AND v.subject_id = 'meeting_source:' || listed.id), 0)
    AND substr(f.ran_at, 1, 10) > MAX('${COMPLETE_RECORDED_AFTER}', COALESCE(substr(complete_at, 1, 10), ''))`;

/**
 * Has a new FULL_EVERY_DAYS-day period begun for this source since `lastFull`? Periods start on a
 * day set by the id, so the year-long listings of all sources never fall due in the same days.
 */
export function fullIsDue(id: number, lastFull: string | null, today: string): boolean {
  if (lastFull === null) return true;
  const period = (day: string) =>
    Math.floor((Date.parse(day) / DAY + (id % FULL_EVERY_DAYS)) / FULL_EVERY_DAYS);
  return period(today) > period(lastFull);
}

/**
 * The sources to list today, a page in id order after `afterId` (sort the whole list with
 * byLastComplete). A load cut short, or a sweep's dry run, is no complete load: its source is still
 * due. One that failed, or was tried on more than one day since its last complete load, waits
 * RELOAD_RETRY_DAYS by those days; one that never let us in waits longer (REFUSED_DAYS_TO_HOLD). (No
 * answer at all is not recorded, so it is asked daily.) Read
 * every page before loading any: a load takes its source off the list.
 */
export async function listDueMeetingSources(
  db: D1Database,
  opts: { now: Date; platform?: MeetingPlatform | null; afterId?: number; limit?: number },
): Promise<DueMeetingSource[]> {
  const today = dayOf(opts.now.getTime());
  const limit = Math.min(Math.max(opts.limit ?? MAX_DUE_SOURCES_PAGE, 1), MAX_DUE_SOURCES_PAGE);
  const { results } = await db
    .prepare(
      `WITH listed AS (
         SELECT ms.id, ms.government_id, ms.platform, ms.tenant, ms.last_fetched_at,
                COALESCE(ms.last_outcome IN ('fetch_failed', 'parse_failed'), 0) failing,
                ${HELD} held,
                ${lastComplete()} complete_at,
                ${lastComplete("AND c.method = 'full'")} full_at,
                (SELECT c.method = 'recent' AND c.failure_reason = 'empty_listing' FROM flow_runs c
                 WHERE c.flow = ?1 AND c.subject_id = 'meeting_source:' || ms.id
                 ORDER BY c.id DESC LIMIT 1) empty
         ${LOADABLE} AND ms.id > ?4 AND ${clientOpenSql("ms", opts.now)}
       ), src AS (
         SELECT *, (${TRIED}) tried, (${TRIED} AND substr(f.ran_at, 1, 10) < ?5) tried_before
         FROM listed
       )
       SELECT id, government_id, platform, tenant, failing, empty, tried_before,
              substr(COALESCE(complete_at, last_fetched_at), 1, 10) last_complete,
              substr(full_at, 1, 10) last_full
       FROM src
       WHERE CASE
         WHEN held THEN date(last_fetched_at, '+${REFUSED_RETRY_DAYS} days') <= ?5
         WHEN failing OR tried > 1 THEN
           date(last_fetched_at, '+' || ${retryDays("tried")} || ' days') <= ?5
         WHEN complete_at IS NULL THEN 1
         ELSE date(complete_at, '+${RELOAD_AFTER_DAYS} days') <= ?5
       END
       ORDER BY id LIMIT ?6`,
    )
    .bind(
      MEETINGS_COMPLETE_FLOW,
      opts.platform ?? null,
      MEETINGS_LOAD_FLOW,
      opts.afterId ?? 0,
      today,
      limit,
    )
    .all<{
      id: number;
      government_id: string;
      platform: string;
      tenant: string;
      last_complete: string | null;
      last_full: string | null;
      failing: number;
      empty: number | null;
      tried_before: number;
    }>();
  return results.flatMap((r) => {
    if (!isMeetingPlatform(r.platform)) return [];
    // An empty month marks nothing (recordMeetingListingComplete); the year says more. A try that
    // did not get through leaves the year for later: what is coming up matters first.
    const full = r.tried_before === 0 && (r.empty === 1 || fullIsDue(r.id, r.last_full, today));
    return [
      {
        id: r.id,
        governmentId: r.government_id,
        platform: r.platform,
        tenant: r.tenant,
        lastComplete: r.last_complete,
        since: reloadSince(full, opts.now),
        full,
        failing: r.failing === 1,
      },
    ];
  });
}

/** First day a full or a recent listing reads. */
export function reloadSince(full: boolean, now: Date): string {
  return dayOf(now.getTime() - (full ? FULL_DAYS_BACK : RECENT_DAYS_BACK) * DAY);
}

/**
 * How many sources are read at all, and how many of them were last read whole RELOAD_LATE_DAYS or
 * more ago, or never: failing sources too, which the due list leaves out between tries. `held` ones
 * (REFUSED_DAYS_TO_HOLD) are counted apart, in neither number.
 */
export async function countLateMeetingSources(
  db: D1Database,
  opts: { now: Date; platform?: MeetingPlatform | null },
): Promise<{ sources: number; late: number; held: number }> {
  const row = await db
    .prepare(
      `SELECT SUM(NOT held) sources, SUM(at <= ?3 AND NOT held) late, SUM(held) held FROM (
         SELECT ${HELD} held, substr(COALESCE(${lastComplete()},
           CASE WHEN ms.last_outcome = 'loaded'
             AND substr(ms.last_fetched_at, 1, 10) <= '${COMPLETE_RECORDED_AFTER}' THEN ms.last_fetched_at END, ''), 1, 10) at
         ${LOADABLE})`,
    )
    .bind(
      MEETINGS_COMPLETE_FLOW,
      opts.platform ?? null,
      dayOf(opts.now.getTime() - RELOAD_LATE_DAYS * DAY),
    )
    .first<{ sources: number | null; late: number | null; held: number | null }>();
  return { sources: row?.sources ?? 0, late: row?.late ?? 0, held: row?.held ?? 0 };
}

/** Oldest complete load first, never-loaded sources before all; equal days by id. */
export function byLastComplete(a: DueMeetingSource, b: DueMeetingSource): number {
  return (a.lastComplete ?? "").localeCompare(b.lastComplete ?? "") || a.id - b.id;
}

/**
 * The order to read them in: the oldest first, with every third source of a platform, and its last,
 * the one read whole most recently. So when the platform itself refuses us, three requests show it
 * (RefusalStop), while a few old sources that refuse by themselves always meet one that answers:
 * their refusals are recorded as their own, and they cannot stop the platform again every day.
 */
export function reloadOrder(sources: readonly DueMeetingSource[]): DueMeetingSource[] {
  const sorted = [...sources].sort(byLastComplete);
  const queues = new Map<string, DueMeetingSource[]>();
  for (const s of sorted) queues.set(s.platform, [...(queues.get(s.platform) ?? []), s]);
  for (const [platform, oldest] of queues) {
    const good = oldest.filter((s) => s.lastComplete !== null && !s.failing);
    const recent = good.slice(-Math.floor(oldest.length / 3) - 1).reverse();
    const rest = oldest.filter((s) => !recent.includes(s));
    const last = recent.shift();
    const order: DueMeetingSource[] = [];
    // Two between each, more when too few let us in the last time.
    const gap = Math.max(2, Math.ceil(rest.length / (recent.length + 1)));
    while (rest.length > 0 || recent.length > 0)
      order.push(...rest.splice(0, gap), ...recent.splice(0, 1));
    queues.set(platform, last ? [...order, last] : order);
  }
  // Each platform keeps its places in the list, so none waits for another's to be through.
  return sorted.map((s) => queues.get(s.platform)!.shift()!);
}

/** What meetings-load.mjs --due prints on its `done` line, as far as the report reads it. */
export interface ReloadTotals {
  due: number;
  sources: number;
  complete: number;
  left: number;
  /** Day of the oldest last complete load among the sources left. */
  oldestLeft: string | null;
  inserted: number;
  updated: number;
  withdrawn: number;
  suspicious: number;
  /** Held meetings asked for one by one, and of those marked; the rest was left alone. */
  lookedUp: number;
  gone: number;
  open: number;
  kept: number;
  truncated: number;
  noAnswer: number;
  failures: number;
  errors: number;
  refusedBy: string[];
  /**
   * AgendaCenter sources not asked, as the town's own site refused another of our readers
   * (site-refusals.ts). Counted in neither `due` nor `left`: they keep their meetings and are due
   * again once the site may be asked.
   */
  closedSites?: number;
  /** Meetings that may show twice since their AgendaCenter moved (MeetingLoadResult.maybeTwice). */
  maybeTwice?: string[];
  /** Platforms or clients not asked because they refused an earlier run (RefusalStop.leftAlone). */
  leftAlone?: string[];
}

export interface ReloadRun {
  now: Date;
  minutes: number;
  /** Null when the loader ended without its `done` line (crashed or killed). */
  loader: ReloadTotals | null;
  loaderExit: number | null;
  /** countLateMeetingSources after the run; null when the api did not say. */
  late: { sources: number; late: number; held?: number } | null;
}

/** Sources failing above this share are a problem (from MIN_SOURCES_FOR_SHARE sources on). */
export const MAX_FAILED_SOURCES_SHARE = 0.1;
const MIN_SOURCES_FOR_SHARE = 20;

/** The one-line report. It starts with PROBLEM, and says why, when someone has to look. */
export function reloadReport(run: ReloadRun): { line: string; problem: boolean } {
  const l = run.loader;
  const n = (x: number) => x.toLocaleString("en-US");
  const why: string[] = [];
  if (!l) why.push("the loader ended without a summary");
  else {
    const failed = l.sources - l.complete;
    if (l.refusedBy.length > 0) why.push(`${l.refusedBy.join(", ")} refused us; stopped asking`);
    else if (run.loaderExit !== 0) why.push(`the loader exited ${run.loaderExit ?? "killed"}`);
    if (l.errors > 0) why.push(`${n(l.errors)} script errors`);
    if (l.truncated > 0) why.push(`${n(l.truncated)} listings longer than a load reads`);
    if (l.sources >= MIN_SOURCES_FOR_SHARE && failed / l.sources > MAX_FAILED_SOURCES_SHARE)
      why.push(`${n(failed)} of ${n(l.sources)} sources not read whole`);
    if (l.oldestLeft !== null && l.oldestLeft <= dayOf(run.now.getTime() - RELOAD_LATE_DAYS * DAY))
      why.push(`a source last read whole on ${l.oldestLeft} still waits`);
  }
  const parts = [
    `Meetings reload ${dayOf(run.now.getTime())}: ` +
      (l ? `${n(l.due)} due, ${n(l.complete)} read whole, ${n(l.left)} left` : "no counts"),
    ...(l
      ? [
          `${n(l.inserted)} new, ${n(l.updated)} changed, ${n(l.withdrawn)} withdrawn`,
          `held by the 25% rule: ${n(l.suspicious)}`,
          ...(l.lookedUp > 0 || l.open > 0 || l.kept > 0
            ? [
                `looked up ${n(l.lookedUp)}: ${n(l.gone)} gone and marked, ${n(l.open)} still open` +
                  `; ${n(l.kept)} past ones with an agenda or minutes kept`,
              ]
            : []),
          `failed ${n(l.failures)}, no answer ${n(l.noAnswer)}`,
        ]
      : []),
    ...(l?.maybeTwice?.length
      ? [`may show twice after the site moved, look at both: ${l.maybeTwice.join("; ")}`]
      : []),
    ...(l?.closedSites
      ? [`not asked, the town's own site refused another of our readers: ${n(l.closedSites)}`]
      : []),
    ...(l?.leftAlone?.length ? [`not asked, refused us earlier: ${l.leftAlone.join(", ")}`] : []),
    run.late
      ? `not read whole for ${RELOAD_LATE_DAYS} days: ${n(run.late.late)} of ${n(run.late.sources)} sources`
      : "late sources: not counted",
    ...(run.late?.held
      ? [`never let us in, asked every ${REFUSED_RETRY_DAYS} days: ${n(run.late.held)}`]
      : []),
    `${Math.round(run.minutes)} min`,
  ];
  const problem = why.length > 0;
  return { line: `${problem ? `PROBLEM (${why.join("; ")}) ` : ""}${parts.join(" | ")}`, problem };
}
