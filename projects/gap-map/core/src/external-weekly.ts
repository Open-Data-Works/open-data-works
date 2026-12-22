/**
 * The weekly outside check (scripts/external-weekly.mjs): its bounds and its one-line report, so
 * the session that runs it judges nothing.
 */

/** The narrow external queue (externalQueue's `scope`): what the weekly check may look at. */
export const EXTERNAL_WEEKLY_SCOPE = "weekly";
/**
 * Days before the weekly scope tries a candidate again: under seven, or a run that starts a minute
 * earlier than last week's would find nothing due.
 */
export const EXTERNAL_WEEKLY_RETRY_DAYS = 6;
/** Most candidates one run looks at. About 80 were in scope on 2026-12-22. */
export const EXTERNAL_WEEKLY_MAX = 200;
/** The checker is stopped after this long; what it had judged by then is stored. */
export const EXTERNAL_WEEKLY_KILL_MINUTES = 45;

/** The `done` line of verify-external.mjs. */
export interface ExternalTotals {
  fetched: number;
  noAnswer: number;
  blockedByRobots: number;
  reported: number;
  websitesFound: number;
  verdicts: Record<string, number>;
}

export interface ExternalWeeklyRun {
  now: Date;
  minutes: number;
  /** Candidates in scope when the run started. */
  due: number;
  limit: number;
  /** Null when the checker ended without its `done` line (crashed or killed). */
  checker: ExternalTotals | null;
  checkerExit: number | null;
}

/** From this many tries on, no page at all means our own network is the likely cause. */
const MIN_TRIES_ALL_SILENT = 10;

/** The one-line report. It starts with PROBLEM, and says why, when someone has to look. */
export function externalWeeklyReport(run: ExternalWeeklyRun): { line: string; problem: boolean } {
  const { checker: c, due, limit } = run;
  const n = (x: number) => x.toLocaleString("en-US");
  const why: string[] = [];
  if (!c) why.push("the checker ended without a summary");
  else {
    if (run.checkerExit !== 0) why.push(`the checker exited ${run.checkerExit ?? "killed"}`);
    const asked = c.fetched + c.noAnswer;
    if (c.fetched === 0 && asked >= MIN_TRIES_ALL_SILENT)
      why.push(`none of ${n(asked)} sites answered: check this side's network`);
    // It walks up from the lowest id, so next week would try the same first ones again.
    if (due > EXTERNAL_WEEKLY_MAX) why.push(`${n(due)} due is more than one run ever reaches`);
    if (due > 0 && asked + c.blockedByRobots === 0) why.push("nothing was tried");
  }
  const tried = c ? c.fetched + c.noAnswer + c.blockedByRobots : 0;
  const verdicts = c
    ? Object.entries(c.verdicts)
        .map(([k, v]) => `${k} ${n(v)}`)
        .join(", ") || "none"
    : "";
  const parts = [
    `Outside check ${run.now.toISOString().slice(0, 10)}: ${n(due)} due` +
      (c ? `, ${n(tried)} tried, ${n(Math.max(due - tried, 0))} left` : ", no counts") +
      (due > limit ? ` (limit ${n(limit)})` : ""),
    ...(c
      ? [
          `${n(c.websitesFound)} websites found`,
          `verdicts: ${verdicts}`,
          `no answer ${n(c.noAnswer)}, robots.txt said no ${n(c.blockedByRobots)}`,
        ]
      : []),
    `${Math.round(run.minutes)} min`,
  ];
  const problem = why.length > 0;
  return { line: `${problem ? `PROBLEM (${why.join("; ")}) ` : ""}${parts.join(" | ")}`, problem };
}
