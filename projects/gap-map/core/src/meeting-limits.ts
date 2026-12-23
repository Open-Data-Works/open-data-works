/**
 * Limits both meetings.ts and agenda-items.ts read while they load. The two import each other (by
 * way of the name screen), so a constant one takes from the other can be unset, depending on which
 * loads first; from here it never is.
 */

/** Largest raw response the api accepts in one post (a Legistar page of 1,000 events is ~1 MB). */
export const MAX_MEETING_RESPONSE_BYTES = 8_000_000;
