// Meetings the 25% rule holds, settled one by one (.claude/skills/civic-essentials/SKILL.md,
// "Withdrawn meetings"). A CivicClerk listing that misses too many stored meetings is not believed
// on its own; the platform is asked for each of them instead. The api names the ids
// (recordMeetingListingComplete, `needs_lookup`), scripts/meetings-load.mjs asks, and the api checks
// the answers here before it marks anything. Hand check of 2026-12-23: 107 of 107 such meetings
// answered 404 and 32 of 32 listed ones opened.
import type { MeetingPlatform } from "./meetings.js";

/** Platforms with an address per meeting that answers 404 once the meeting is gone. */
export const LOOKUP_PLATFORMS: readonly MeetingPlatform[] = ["civicclerk"];
/** Most meetings of one source looked up in a run; a source with more stays held. */
export const MAX_LOOKUPS = 300;
/** Listed meetings asked for beside them: all must open, or a 404 says nothing. */
export const LOOKUP_CONTROLS = 3;
/** `source_snapshots.source` of the stored answers. Not `meetings_civicclerk`: that is a listing. */
export const LOOKUP_SOURCE = "meetings_lookup";
/**
 * One `flow_runs` row per lookup, subject `meeting_source:<id>`: its snapshot, and the ids it left
 * unmarked (`openIds`, `keptIds`). Written before any meeting is marked, so a call cut short after
 * that never leaves a later sweep to mark them.
 */
export const MEETINGS_LOOKUP_FLOW = "meetings_lookup";
/** Largest set of answers one post may carry, in characters. */
export const MAX_LOOKUP_CHARS = 6_000_000;

/** One answer, as the platform gave it. */
export interface LookupAnswer {
  id: string;
  url: string;
  status: number;
  /** When it was asked (ISO). */
  at: string;
  body: string;
}

/** CivicClerk's address of one meeting; null for an id that is not one of its numbers. */
export function meetingLookupUrl(tenant: string, id: string): string | null {
  return /^\d{1,12}$/.test(id) ? `https://${tenant}.api.civicclerk.com/v1/Events/${id}` : null;
}

/** Up to LOOKUP_CONTROLS listed ids, spread over the listing. */
export function lookupControls(listedIds: readonly string[]): string[] {
  const ids = [...new Set(listedIds)];
  if (ids.length <= LOOKUP_CONTROLS) return ids;
  return Array.from(
    { length: LOOKUP_CONTROLS },
    (_, i) => ids[Math.floor(((i + 0.5) * ids.length) / LOOKUP_CONTROLS)]!,
  );
}

/** Whether an answer is the meeting itself: 200, and JSON with the id that was asked for. */
export function isOpenMeeting(a: Pick<LookupAnswer, "id" | "status" | "body">): boolean {
  if (a.status !== 200) return false;
  try {
    const event = JSON.parse(a.body) as { id?: unknown } | null;
    return String(event?.id) === a.id;
  } catch {
    return false;
  }
}

/** Why an answer stops the lookup, or null: a control must open; any other opens or is a 404. */
export function lookupProblem(
  a: Pick<LookupAnswer, "id" | "status" | "body">,
  control: boolean,
): string | null {
  if (isOpenMeeting(a) || (!control && a.status === 404)) return null;
  const what = a.status === 200 ? "not the meeting" : `http_${a.status}`;
  return control ? `a listed meeting did not open (${what})` : what;
}

/** Checks the shape of a posted `lookup`: a list of answers, no more than a lookup can hold. */
export function parseLookupAnswers(value: unknown): LookupAnswer[] | null {
  if (!Array.isArray(value) || value.length > MAX_LOOKUPS + LOOKUP_CONTROLS) return null;
  const out: LookupAnswer[] = [];
  let chars = 0;
  for (const v of value as unknown[]) {
    if (typeof v !== "object" || v === null) return null;
    const { id, url, status, at, body } = v as Record<string, unknown>;
    if (
      typeof id !== "string" ||
      typeof url !== "string" ||
      typeof status !== "number" ||
      !Number.isInteger(status) ||
      typeof at !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T/.test(at) ||
      !Number.isFinite(Date.parse(at)) ||
      typeof body !== "string"
    ) {
      return null;
    }
    chars += body.length;
    out.push({ id, url, status, at, body });
  }
  return chars > MAX_LOOKUP_CHARS ? null : out;
}

/**
 * What the answers prove, or the reason they prove nothing. `gone` and `open` are the ids that are
 * not listed; the caller marks only those it found unlisted itself.
 */
export function judgeLookup(
  answers: readonly LookupAnswer[],
  load: {
    tenant: string;
    listedIds: ReadonlySet<string>;
    /** The listing's last page: an answer from before it says nothing about it. */
    after: number;
    /** The api's clock, with some room for the loader's. */
    before: number;
  },
): { gone: Set<string>; open: Set<string> } | { error: string } {
  const gone = new Set<string>();
  const open = new Set<string>();
  const controls = new Set<string>();
  for (const a of answers) {
    if (a.url !== meetingLookupUrl(load.tenant, a.id)) {
      return { error: `lookup ${a.id} is not ${load.tenant}'s address for it` };
    }
    const at = Date.parse(a.at);
    if (at < load.after || at > load.before) {
      return { error: `lookup ${a.id} was not made after the listing` };
    }
    const control = load.listedIds.has(a.id);
    const problem = lookupProblem(a, control);
    if (problem) return { error: `lookup ${a.id}: ${problem}` };
    if (controls.has(a.id) || gone.has(a.id) || open.has(a.id)) {
      return { error: `lookup ${a.id} is there twice` };
    }
    (control ? controls : a.status === 404 ? gone : open).add(a.id);
  }
  if (controls.size < LOOKUP_CONTROLS) {
    return { error: `a lookup needs ${LOOKUP_CONTROLS} listed meetings that open` };
  }
  return { gone, open };
}
