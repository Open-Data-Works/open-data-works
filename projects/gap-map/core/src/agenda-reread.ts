// The daily re-read of agenda items (scripts/agenda-reread.mjs): the rules, as functions, so the
// session that runs it types one command and judges nothing. Outcomes and roll calls arrive with the
// minutes, so a meeting is read once more AGENDA_SETTLE_DAYS or later after it was held.
import { AGENDA_ITEMS_FLOW, AGENDA_SETTLE_DAYS } from "./agenda-items.js";

/** Refusals in a row, each from a different client, after which a platform is asked no more. */
export const REFUSALS_TO_STOP = 5;

/**
 * Platforms read on the condition that the first refusal, or a robots rule that keeps us out, ends
 * the run (Municode Meetings: the chief's decision, 2026-12-23).
 */
const ONE_REFUSAL_PLATFORMS: ReadonlySet<string> = new Set(["municode_meetings"]);
/** A refusal under that condition: a wall, or robots.txt disallowing us or asking for more than 30 s. */
const STRICT_REFUSAL_RE = /^(wall_|robots$|robots_crawl_delay$|robots_changed$)/;
/** The delay their robots.txt asked for when they were allowed: never less, whatever it says later. */
export const ONE_REFUSAL_DELAY_MS = 15_000;

/**
 * What a robots.txt answer means on such a platform, which served the file to every tenant when it
 * was allowed: null when the file came back with a Crawl-delay, or for a plain server error (asked
 * again later); else why we stop. `wall`: the answer reads as a bot wall, whatever its status.
 * Elsewhere always null: a site without a robots.txt may be read.
 */
export function strictRobotsFailure(
  platform: string,
  answer: { status: number; isFile: boolean; wall: boolean; body: string },
): string | null {
  if (!ONE_REFUSAL_PLATFORMS.has(platform)) return null;
  // The file itself may name /captcha paths: that is no wall.
  if (answer.status === 200 && answer.isFile)
    return /^\s*crawl-delay\s*:/im.test(answer.body) ? null : "robots_changed";
  if (answer.wall || answer.status < 300) return `wall_${answer.status}`;
  return answer.status >= 500 ? null : "robots_changed";
}

/** The delay between two requests to a host of the platform, given what its robots.txt asks. */
export function platformDelayMs(platform: string, robotsDelayMs: number): number {
  return ONE_REFUSAL_PLATFORMS.has(platform)
    ? Math.max(robotsDelayMs, ONE_REFUSAL_DELAY_MS)
    : robotsDelayMs;
}

/** Why a run stopped asking these platforms, for the loaders' and the daily reports' lines. */
export function refusedNote(platforms: string[]): string {
  const strict = platforms.filter((p) => ONE_REFUSAL_PLATFORMS.has(p));
  const others = platforms.filter((p) => !ONE_REFUSAL_PLATFORMS.has(p));
  return [
    ...(others.length > 0
      ? [`${others.join(", ")} refused ${REFUSALS_TO_STOP} clients in a row`]
      : []),
    ...(strict.length > 0 ? [`${strict.join(", ")} refused us once`] : []),
  ].join("; ");
}

/**
 * Counts refusals (403, 429, 401, a challenge page: the loader's `wall_*`) in a row per platform.
 * One city that refuses never stops the others: its second refusal in a row adds nothing, and any
 * page the platform answers starts the count again. Kept per platform, not per host, because
 * CivicClerk and eScribe give every client a host of its own.
 */
export class RefusalStop {
  private readonly refused = new Map<string, Set<string>>();
  private readonly closed = new Set<string>();

  /**
   * `failure` is null when the platform answered. Any other answer (a 404, a file that is no PDF)
   * starts the count again too; no answer, a server error or a robots rule says nothing either way.
   * `known`: this client's last answer was a failure too, so another one is no news about the
   * platform. A platform of ONE_REFUSAL_PLATFORMS is closed by any refusal, known or not.
   */
  note(platform: string, tenant: string, failure: string | null, known = false): void {
    if (ONE_REFUSAL_PLATFORMS.has(platform)) {
      if (failure !== null && STRICT_REFUSAL_RE.test(failure)) this.closed.add(platform);
      return;
    }
    if (known && failure !== null) return;
    if (failure !== null && /^wall_/.test(failure)) {
      const tenants = this.refused.get(platform) ?? new Set<string>();
      tenants.add(tenant);
      this.refused.set(platform, tenants);
      if (tenants.size >= REFUSALS_TO_STOP) this.closed.add(platform);
    } else if (failure === null || !/^(no_answer|robots|http_5)/.test(failure))
      this.refused.delete(platform);
  }

  stopped(platform: string): boolean {
    return this.closed.has(platform);
  }

  platforms(): string[] {
    return [...this.closed].sort();
  }
}

/** Days back the daily re-read looks: older meetings that never answered are left alone. */
export const REREAD_DAYS_BACK = 42;
/** A meeting still unread this long after it was held is close to leaving the window: a problem. */
export const REREAD_OLD_DAYS = 35;
/** Minutes after which no new meeting is started, and after which the loader is killed. */
export const REREAD_MAX_MINUTES = 100;
export const REREAD_KILL_MINUTES = 110;
/** The name screen's own limit. All of it ends inside the two hours a background command may take. */
export const REREAD_SCREEN_MINUTES = 8;
/** Meeting ids one listing request covers, so a run never reads the whole table in one query. */
export const REREAD_ID_SPAN = 50_000;
/** Another load or reshape that wrote within this many minutes counts as running. */
export const AGENDA_BUSY_MINUTES = 5;

const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The meeting dates to re-read: held AGENDA_SETTLE_DAYS to REREAD_DAYS_BACK days ago. */
export function rereadWindow(now: Date): { since: string; until: string } {
  return {
    since: dayOf(now.getTime() - REREAD_DAYS_BACK * DAY),
    until: dayOf(now.getTime() - AGENDA_SETTLE_DAYS * DAY),
  };
}

/**
 * The last write of an agenda load, roll-call pass or reshape (flow_runs `agenda_items_load`: methods items, votes,
 * reshape) at or after `since`, or null. Reads idx_flow_runs_recent only. What
 * writes nothing is seen by its run marker (run-marker.ts), not here. `flows`: look for other flows' runs too.
 */
export async function lastAgendaWrite(
  db: D1Database,
  since: string,
  flows: readonly string[] = [AGENDA_ITEMS_FLOW],
): Promise<{ method: string | null; ranAt: string } | null> {
  const row = await db
    .prepare(
      `SELECT method, ran_at FROM flow_runs INDEXED BY idx_flow_runs_recent
       WHERE ran_at >= ?1 AND flow IN (SELECT value FROM json_each(?2)) ORDER BY ran_at DESC LIMIT 1`,
    )
    .bind(since, JSON.stringify(flows))
    .first<{ method: string | null; ran_at: string }>();
  return row ? { method: row.method, ranAt: row.ran_at } : null;
}

/** What agenda-items-load.mjs prints on its `done` line, as far as the report reads it. */
export interface LoaderTotals {
  due: number;
  meetings: number;
  meetingsFailed: number;
  left: number;
  oldestLeft: string | null;
  items: number;
  inserted: number;
  voteResponses: number;
  noAgenda: number;
  parseFailed: number;
  noAnswer: number;
  failures: Record<string, number>;
  refusedBy: string[];
}

export interface RereadRun {
  /** The run's start. */
  now: Date;
  minutes: number;
  /** Null when the loader ended without its `done` line (crashed or killed). */
  loader: LoaderTotals | null;
  loaderExit: number | null;
  /** Null when the name screen ended without its summary. */
  screen: { screened: number; pending: number } | null;
}

/** Reads failing above this share are a problem (from MIN_READS_FOR_SHARE reads on). */
export const MAX_FAILED_SHARE = 0.1;
const MIN_READS_FOR_SHARE = 10;

/** The one-line report. It starts with PROBLEM, and says why, when someone has to look. */
export function rereadReport(run: RereadRun): { line: string; problem: boolean } {
  const { loader: l, screen: s } = run;
  const why: string[] = [];
  const n = (x: number) => x.toLocaleString("en-US");
  if (!l) why.push("the loader ended without a summary");
  else {
    if (l.refusedBy.length > 0) why.push(`${refusedNote(l.refusedBy)}; stopped asking`);
    else if (run.loaderExit !== 0) why.push(`the loader exited ${run.loaderExit ?? "killed"}`);
    if ((l.failures["script_error"] ?? 0) > 0) why.push("script errors");
    if (l.meetings >= MIN_READS_FOR_SHARE && l.meetingsFailed / l.meetings > MAX_FAILED_SHARE)
      why.push(`${n(l.meetingsFailed)} of ${n(l.meetings)} reads failed`);
    if (l.oldestLeft !== null && l.oldestLeft <= dayOf(run.now.getTime() - REREAD_OLD_DAYS * DAY))
      why.push(`a meeting of ${l.oldestLeft} is still unread`);
  }
  if (!s) why.push("the name screen did not finish");
  else if (s.pending > 0) why.push(`${n(s.pending)} titles still unscreened`);

  const failed = l
    ? [
        ...Object.entries(l.failures).map(([k, v]) => `${k} ${n(v)}`),
        ...(l.noAnswer ? [`no answer ${n(l.noAnswer)}`] : []),
        ...(l.parseFailed ? [`unreadable ${n(l.parseFailed)}`] : []),
        ...(l.noAgenda ? [`no agenda ${n(l.noAgenda)}`] : []),
      ].join(", ") || "none"
    : "";
  const parts = [
    `Re-read ${dayOf(run.now.getTime())}: ` +
      (l
        ? `${n(l.due)} due, ${n(l.meetings - l.meetingsFailed - l.noAgenda)} read, ${n(l.left)} left`
        : "no counts"),
    ...(l
      ? [
          `${n(l.items)} items, ${n(l.inserted)} new`,
          `${n(l.voteResponses)} roll calls`,
          `failed: ${failed}`,
        ]
      : []),
    s ? `screen: ${n(s.screened)} titles, ${n(s.pending)} pending` : "screen: not finished",
    `${Math.round(run.minutes)} min`,
  ];
  const problem = why.length > 0;
  return { line: `${problem ? `PROBLEM (${why.join("; ")}) ` : ""}${parts.join(" | ")}`, problem };
}
