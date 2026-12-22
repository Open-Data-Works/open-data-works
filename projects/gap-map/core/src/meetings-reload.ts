// The daily reload of meeting listings (scripts/meetings-reload.mjs): which sources are due, how far
// back each is read, and the one-line report, as functions, so the session that runs it types one
// command and judges nothing.
//
// The aim: an upcoming meeting is never older than a week in our data. Each source is listed again
// RELOAD_AFTER_DAYS after its last COMPLETE load (every page read: flow_runs `meetings_complete`),
// oldest first, from RECENT_DAYS_BACK days back to as far ahead as the platform lists; every
// FULL_EVERY_DAYS days the listing goes FULL_DAYS_BACK back instead, for meetings changed or deleted
// long after they were held. AgendaCenter has no date range: one page, the latest year.
import { REFUSALS_TO_STOP } from "./agenda-reread.js";
import {
  FULL_DAYS_BACK,
  MEETINGS_COMPLETE_FLOW,
  MEETINGS_LOAD_FLOW,
  isMeetingPlatform,
} from "./meetings.js";
import type { MeetingPlatform } from "./meetings.js";

export const RELOAD_AFTER_DAYS = 6;
export const RECENT_DAYS_BACK = 30;
export const FULL_EVERY_DAYS = 28;
/** A source whose last complete load is this old, and still waits after a run, is a problem. */
export const RELOAD_LATE_DAYS = 8;
/** Days until a failing source is asked again, by failures since its last complete load. */
export const RELOAD_RETRY_DAYS = [1, 2, 4, 8, 16] as const;
/** Minutes after which no new source is started, and after which the loader is killed. */
export const RELOAD_MAX_MINUTES = 100;
export const RELOAD_KILL_MINUTES = 115;
/** Hosts read side by side: one queue each for Legistar, CivicClerk and eScribe, the rest AgendaCenter sites. */
export const RELOAD_HOSTS = 8;
/** Most sources one due-list request answers. */
export const MAX_DUE_SOURCES_PAGE = 1000;

const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export interface DueMeetingSource {
  id: number;
  platform: MeetingPlatform;
  tenant: string;
  /** Day of the last complete load (before those were recorded: the last answer), or null. */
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

/**
 * The sources to list today, a page in id order after `afterId` (sort the whole list with
 * byLastComplete): the same sources as listMeetingSources (not shared, website found,
 * location confirmed). One whose last answer was a failure waits 1, 2, 4, 8, then 16 days.
 * Read every page before loading any: a load takes its source off the list.
 */
export async function listDueMeetingSources(
  db: D1Database,
  opts: { now: Date; platform?: MeetingPlatform | null; afterId?: number; limit?: number },
): Promise<DueMeetingSource[]> {
  const today = dayOf(opts.now.getTime());
  const limit = Math.min(Math.max(opts.limit ?? MAX_DUE_SOURCES_PAGE, 1), MAX_DUE_SOURCES_PAGE);
  const { results } = await db
    .prepare(
      `WITH src AS (
         SELECT ms.id, ms.platform, ms.tenant, ms.last_fetched_at, ms.last_outcome,
                (SELECT MAX(c.ran_at) FROM flow_runs c
                 WHERE c.flow = ?1 AND c.subject_id = 'meeting_source:' || ms.id) complete_at,
                (SELECT MAX(c.ran_at) FROM flow_runs c
                 WHERE c.flow = ?1 AND c.subject_id = 'meeting_source:' || ms.id
                   AND c.method = 'full') full_at
         FROM meeting_sources ms
         JOIN government_websites gw
           ON gw.government_id = ms.government_id AND gw.status = 'found'
          AND gw.candidate_id = ms.website_candidate_id
         JOIN essential_locations el
           ON el.id = ms.essential_location_id AND el.verdict = 'confirmed'
         WHERE ms.status <> 'shared' AND ms.id > ?3 AND (?4 IS NULL OR ms.platform = ?4)
       )
       SELECT id, platform, tenant,
              substr(COALESCE(complete_at, last_fetched_at), 1, 10) last_complete,
              substr(full_at, 1, 10) last_full,
              last_outcome IN ('fetch_failed', 'parse_failed') failing
       FROM src
       WHERE CASE
         WHEN last_fetched_at IS NULL THEN 1
         WHEN last_outcome IN ('fetch_failed', 'parse_failed') THEN
           date(last_fetched_at, '+' || (
             SELECT ${retryDays("COUNT(DISTINCT substr(f.ran_at, 1, 10))")} FROM flow_runs f
             WHERE f.flow = ?2 AND f.subject_id = 'meeting_source:' || src.id
               AND f.status <> 'loaded' AND f.ran_at > COALESCE(src.complete_at, '')
           ) || ' days') <= ?5
         ELSE date(COALESCE(complete_at, last_fetched_at), '+${RELOAD_AFTER_DAYS} days') <= ?5
       END
       ORDER BY id LIMIT ?6`,
    )
    .bind(
      MEETINGS_COMPLETE_FLOW,
      MEETINGS_LOAD_FLOW,
      opts.afterId ?? 0,
      opts.platform ?? null,
      today,
      limit,
    )
    .all<{
      id: number;
      platform: string;
      tenant: string;
      last_complete: string | null;
      last_full: string | null;
      failing: number | null;
    }>();
  const fullBefore = dayOf(opts.now.getTime() - FULL_EVERY_DAYS * DAY);
  const back = (days: number) => dayOf(opts.now.getTime() - days * DAY);
  return results.flatMap((r) => {
    if (!isMeetingPlatform(r.platform)) return [];
    const full = r.last_full === null || r.last_full <= fullBefore;
    return [
      {
        id: r.id,
        platform: r.platform,
        tenant: r.tenant,
        lastComplete: r.last_complete,
        since: back(full ? FULL_DAYS_BACK : RECENT_DAYS_BACK),
        full,
        failing: r.failing === 1,
      },
    ];
  });
}

/** Oldest complete load first, never-loaded sources before all; equal days by id. */
export function byLastComplete(a: DueMeetingSource, b: DueMeetingSource): number {
  return (a.lastComplete ?? "").localeCompare(b.lastComplete ?? "") || a.id - b.id;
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
  truncated: number;
  noAnswer: number;
  failures: number;
  errors: number;
  refusedBy: string[];
}

export interface ReloadRun {
  now: Date;
  minutes: number;
  /** Null when the loader ended without its `done` line (crashed or killed). */
  loader: ReloadTotals | null;
  loaderExit: number | null;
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
    if (l.refusedBy.length > 0)
      why.push(
        `${l.refusedBy.join(", ")} refused ${REFUSALS_TO_STOP} clients in a row; stopped asking`,
      );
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
          `failed ${n(l.failures)}, no answer ${n(l.noAnswer)}`,
        ]
      : []),
    `${Math.round(run.minutes)} min`,
  ];
  const problem = why.length > 0;
  return { line: `${problem ? `PROBLEM (${why.join("; ")}) ` : ""}${parts.join(" | ")}`, problem };
}
