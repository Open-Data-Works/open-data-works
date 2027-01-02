/**
 * What a meeting site stores as the start time when nobody typed one: midnight (497 current CivicClerk
 * meetings in 36 governments on 2026-12-23) or 23:59 (20 in 4). Pages and files give no time for
 * these; `meetings.meeting_time` keeps the stored value. The site's clockText follows the same list.
 */
export const PLACEHOLDER_TIMES: readonly string[] = ["00:00", "23:59"];

/** A meeting's start time as given to readers: null when there is none or it is a placeholder. */
export const startTimeSql = (alias: string): string =>
  `CASE WHEN ${alias}.meeting_time IN (${PLACEHOLDER_TIMES.map((t) => `'${t}'`).join(", ")}) THEN NULL
    ELSE ${alias}.meeting_time END`;

/** For the dictionaries. */
export const START_TIME_NOTE = `empty for ${PLACEHOLDER_TIMES.join(" and ")}, which a meeting site stores when nobody typed a time`;
