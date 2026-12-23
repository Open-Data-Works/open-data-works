/**
 * The names and words of packet minutes (packet-minutes.ts). It imports nothing on purpose: both
 * meetings.ts and trust.ts need it, and importing one from the other makes a loop that breaks every
 * script loading core's dist.
 * @module
 */

/** `meeting_documents.kind` of minutes found inside a later packet. Ours, never a platform's. */
export const PACKET_MINUTES_KIND = "minutes_in_packet";

/** The label shown wherever such a link is. */
export const packetMinutesLabel = (page: number): string =>
  `Minutes found inside the packet of a later meeting (page ${page}). Found by our software; the platform does not label them.`;

/**
 * SQL (over meeting_documents `d` and its meeting `m`, by alias): a find that no longer holds,
 * because the platform lists minutes for the meeting by now. No public surface shows it.
 */
export const outdatedPacketMinutesSql = (d: string, m: string): string =>
  `(${d}.kind = '${PACKET_MINUTES_KIND}' AND (${m}.minutes_url IS NOT NULL OR EXISTS (
     SELECT 1 FROM meeting_documents x WHERE x.meeting_id = ${d}.meeting_id AND x.kind = 'minutes')))`;

/** The check of 2026-12-23 by AI readers (docs/research/minutes-in-packets): finds read, finds right. */
export const PACKET_MINUTES_CHECK = { read: 76, right: 74 } as const;
