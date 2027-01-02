// The daily re-read of agenda items (scripts/agenda-reread.mjs): the rules, as functions, so the
// session that runs it types one command and judges nothing. Outcomes and roll calls arrive with the
// minutes, so a meeting is read once more AGENDA_SETTLE_DAYS or later after it was held.
import { AGENDA_ITEMS_FLOW, AGENDA_SETTLE_DAYS } from "./agenda-items.js";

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
/** The first meeting day whose agenda items we collect for every government. */
export const CATCH_UP_SINCE = "2026-01-01";
/** Minutes of a daily run that may go to older meetings nobody has asked about. */
export const CATCH_UP_MAX_MINUTES = 30;
/**
 * What the daily catch-up reads, in this order: the small backlog first. Not Legistar, which refused
 * us on 2026-12-23 and takes a request per roll call (chief, 2026-12-24).
 */
export const CATCH_UP_PLATFORMS = ["escribe", "civicclerk"] as const;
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
 * The meeting dates of the catch-up: before rereadWindow. A government listed for the first time
 * brings meetings that were already too old for the daily window, so no daily run ever read them
 * (12,433 on CivicClerk by 2026-12-24).
 */
export function catchUpWindow(now: Date): { since: string; until: string } {
  return {
    since: CATCH_UP_SINCE,
    until: dayOf(now.getTime() - (REREAD_DAYS_BACK + 1) * DAY),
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
  /** Platforms or clients not asked because they refused an earlier run (RefusalStop.leftAlone). */
  leftAlone?: string[];
  /** --catch-up: the database was busy, so the run stopped. */
  databaseBusy?: boolean;
}

export interface RereadRun {
  /** The run's start. */
  now: Date;
  minutes: number;
  /** Null when the loader ended without its `done` line (crashed or killed). */
  loader: LoaderTotals | null;
  loaderExit: number | null;
  /** The catch-up after it, by platform asked; null for one that ended without its `done` line. */
  catchUp?: Record<string, LoaderTotals | null>;
  /** Null when the name screen ended without its summary. */
  screen: { screened: number; pending: number } | null;
}

/** Reads failing above this share are a problem (from MIN_READS_FOR_SHARE reads on). */
export const MAX_FAILED_SHARE = 0.1;
const MIN_READS_FOR_SHARE = 10;

/** The one-line report. It starts with PROBLEM, and says why, when someone has to look. */
export function rereadReport(run: RereadRun): { line: string; problem: boolean } {
  const { loader: l, screen: s } = run;
  const catchUps = Object.entries(run.catchUp ?? {});
  const why: string[] = [];
  const n = (x: number) => x.toLocaleString("en-US");
  if (!l) why.push("the loader ended without a summary");
  else {
    if (l.refusedBy.length > 0) why.push(`${l.refusedBy.join(", ")} refused us; stopped asking`);
    else if (run.loaderExit !== 0) why.push(`the loader exited ${run.loaderExit ?? "killed"}`);
    if ((l.failures["script_error"] ?? 0) > 0) why.push("script errors");
    if (l.meetings >= MIN_READS_FOR_SHARE && l.meetingsFailed / l.meetings > MAX_FAILED_SHARE)
      why.push(`${n(l.meetingsFailed)} of ${n(l.meetings)} reads failed`);
    if (l.oldestLeft !== null && l.oldestLeft <= dayOf(run.now.getTime() - REREAD_OLD_DAYS * DAY))
      why.push(`a meeting of ${l.oldestLeft} is still unread`);
  }
  for (const [platform, c] of catchUps) {
    const where = `${platform} catch-up`;
    if (!c) {
      why.push(`the ${where} ended without a summary`);
      continue;
    }
    if (c.refusedBy.length > 0) why.push(`refused in the ${where}; stopped asking`);
    else if (c.meetings === 0 && (c.noAnswer > 0 || Object.keys(c.failures).length > 0))
      why.push(`nothing could be read in the ${where}`);
    if (c.databaseBusy) why.push(`the database was busy; stopped the ${where}`);
    if ((c.failures["script_error"] ?? 0) > 0) why.push(`script errors in the ${where}`);
    if (c.meetings >= MIN_READS_FOR_SHARE && c.meetingsFailed / c.meetings > MAX_FAILED_SHARE)
      why.push(`${n(c.meetingsFailed)} of ${n(c.meetings)} reads failed in the ${where}`);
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
    ...(l?.leftAlone?.length ? [`not asked, refused us earlier: ${l.leftAlone.join(", ")}`] : []),
    ...catchUps.flatMap(([platform, c]) =>
      c && c.due > 0
        ? [
            `${platform} catch-up: ${n(c.meetings - c.meetingsFailed - c.noAgenda)} read, ` +
              `${n(c.items)} items, ${n(c.left)} left`,
          ]
        : [],
    ),
    s ? `screen: ${n(s.screened)} titles, ${n(s.pending)} pending` : "screen: not finished",
    `${Math.round(run.minutes)} min`,
  ];
  const problem = why.length > 0;
  return { line: `${problem ? `PROBLEM (${why.join("; ")}) ` : ""}${parts.join(" | ")}`, problem };
}
