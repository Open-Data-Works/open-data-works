/**
 * When a platform refuses us as a whole. On 2026-12-23 webapi.legistar.com's edge answered 403 to
 * every request from our address, robots.txt included. The loaders must then stop asking after a
 * few requests, and no client may be blamed for it: a refusal recorded against a source counts
 * toward its waiting days and its 90-day hold (meetings-reload.ts).
 *
 * From one 403 nobody can tell a client that shut us out from a platform that did. So a refusal
 * waits: it is recorded as the client's own only once the platform has answered anyone after it. When
 * the platform stops answering, or the run ends first, nothing is recorded for the client (its
 * work stays due) and a stop is recorded once, for the platform (recordPlatformRefusal).
 * @module
 */
import { recordFlowRun } from "./flow-runs.js";
import { isMeetingPlatform } from "./meetings.js";
import type { MeetingPlatform } from "./meetings.js";

/** Refusals in a row, each from a different client that let us in before, that stop a platform. */
export const REFUSALS_TO_STOP = 3;
/** The same for clients nobody has read yet, some of which never let anyone in. */
export const REFUSALS_TO_STOP_NEW = 5;
/** And for clients that refused last time too or never let us in: more than any vendor has of them. */
export const REFUSALS_TO_STOP_KNOWN = 10;
/**
 * Platforms read on the condition that the first refusal, or a robots rule that keeps us out, ends
 * the run, each with the delay its robots.txt asked for when it was allowed: never less, whatever
 * it says later (Municode Meetings and iQM2: the chief's decisions, 2026-12-23).
 */
const ONE_REFUSAL_PLATFORMS: ReadonlyMap<string, number> = new Map([
  ["municode_meetings", 15_000],
  ["iqm2", 60_000],
]);
/** The longest Crawl-delay a run waits out: 30 s, but a minute where a source is one short visit. */
export function maxPlatformDelayMs(platform: string): number {
  return Math.max(30_000, ONE_REFUSAL_PLATFORMS.get(platform) ?? 0);
}
/** A refusal under that condition: a wall, or robots.txt disallowing us or asking for more than 30 s. */
const STRICT_REFUSAL_RE = /^((?:robots_)?wall_|robots$|robots_crawl_delay$|robots_changed$)/;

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
  return Math.max(robotsDelayMs, ONE_REFUSAL_PLATFORMS.get(platform) ?? 0);
}

/** Whether the first refusal closes the platform. */
export const isStrictPlatform = (platform: string): boolean => ONE_REFUSAL_PLATFORMS.has(platform);

/** Whether a read's failure is a refusal: elsewhere a wall, there also a robots rule against us. */
export function isRefusal(platform: string, reason: string | null | undefined): boolean {
  return ONE_REFUSAL_PLATFORMS.has(platform)
    ? STRICT_REFUSAL_RE.test(reason ?? "")
    : /^(?:robots_)?wall_/.test(reason ?? "");
}

export interface Refusal {
  tenant: string;
  /** `wall_403`, `robots_wall_403` when robots.txt itself was refused, or a strict platform's robots rule. */
  reason: string;
}
interface Waiting {
  tenant: string;
  settle: () => Promise<void>;
  drop: () => void;
}
interface PlatformState {
  /** Refusals since the platform last answered, one per client. */
  row: Map<string, string>;
  /** Those clients' shares of the stop: 1 / their limit each. The platform is closed at 1. */
  share: number;
  waiting: Waiting[];
  /** Clients that refused while the platform answered others. */
  own: Set<string>;
  closed: boolean;
}

/**
 * Counts refusals (401, 403, 429, a challenge page: the loaders' `wall_*`) in a row per platform.
 * One city that refuses never stops the others: its second refusal in a row adds nothing, and any
 * page the platform answers starts the count again. Kept per platform, not per host, because
 * CivicClerk and eScribe give every client a host of its own.
 */
export class RefusalStop {
  private readonly platformStates = new Map<string, PlatformState>();
  private ready: Waiting[] = [];

  private state(platform: string): PlatformState {
    let s = this.platformStates.get(platform);
    if (!s) {
      s = { row: new Map(), share: 0, waiting: [], own: new Set(), closed: false };
      this.platformStates.set(platform, s);
    }
    return s;
  }

  /**
   * `failure` is null when the platform answered. Any other answer (a 404, a file that is no PDF)
   * starts the count again too; no answer, a server error or a robots rule says nothing either way.
   * `limit`: how many clients like this one stop the platform (REFUSALS_TO_STOP, _NEW or _KNOWN).
   * A platform of ONE_REFUSAL_PLATFORMS is closed by any refusal, whoever's.
   */
  note(platform: string, tenant: string, failure: string | null, limit = REFUSALS_TO_STOP): void {
    const s = this.state(platform);
    if (failure !== null && isRefusal(platform, failure)) {
      // One that refused while the platform answered others shows nothing by refusing again.
      if (!s.row.has(tenant) && !s.own.has(tenant)) s.share += 1 / limit;
      if (!s.row.has(tenant)) s.row.set(tenant, failure);
      // Ten tenths fall just short of 1.
      if (ONE_REFUSAL_PLATFORMS.has(platform) || s.share > 0.999) s.closed = true;
    } else if (failure === null || !/^(no_answer|robots|http_5)/.test(failure)) {
      // An answer still on its way when the platform was closed changes nothing.
      if (s.closed) return;
      s.row.clear();
      s.share = 0;
      for (const w of s.waiting) s.own.add(w.tenant);
      this.ready.push(...s.waiting);
      s.waiting = [];
    }
  }

  /**
   * What to do about a refusal just noted: `settle` records it as the client's own, once the
   * platform answers anyone; `drop` puts the work back when it does not. Call `settle()` next.
   */
  hold(
    platform: string,
    tenant: string,
    settle: () => Promise<void>,
    drop: () => void = () => {},
  ): void {
    const s = this.state(platform);
    const w = { tenant, settle, drop };
    if (s.own.has(tenant) && !s.closed) this.ready.push(w);
    else s.waiting.push(w);
  }

  /** Runs what an answer has settled. */
  async settle(): Promise<void> {
    while (this.ready.length > 0) await this.ready.shift()!.settle();
  }

  /** At the end of the run: puts back what no answer settled. How many there were, by platform. */
  drop(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [platform, s] of this.platformStates) {
      if (s.waiting.length === 0) continue;
      out[platform] = s.waiting.length;
      for (const w of s.waiting) w.drop();
      s.waiting = [];
    }
    return out;
  }

  /** Whether this client refused and nothing is known yet: ask others before asking it again. */
  waits(platform: string, tenant: string): boolean {
    return this.platformStates.get(platform)?.waiting.some((w) => w.tenant === tenant) ?? false;
  }

  stopped(platform: string): boolean {
    return this.platformStates.get(platform)?.closed ?? false;
  }

  platforms(): string[] {
    return [...this.platformStates].flatMap(([p, s]) => (s.closed ? [p] : [])).sort();
  }

  /** The refusals that stopped a platform. */
  refusals(platform: string): Refusal[] {
    return [...this.state(platform).row].map(([tenant, reason]) => ({ tenant, reason }));
  }
}

/** `flow_runs`: one row per run that stopped asking a platform; subject_id is the platform. */
export const PLATFORM_REFUSAL_FLOW = "platform_refusal";
/** Every value `flow_runs.status` takes for this flow. */
export const PLATFORM_REFUSAL_STATUSES = ["refused"] as const;
const MAX_REFUSALS_RECORDED = 50;
const RECORDED_REASON_RE = /^(?:(?:robots_)?wall_\d{3}|robots|robots_crawl_delay|robots_changed)$/;

export interface PlatformRefusalInput {
  platform: MeetingPlatform;
  script: string;
  refusals: Refusal[];
}

/** The request body, or why it is none. */
export function parsePlatformRefusal(body: unknown): PlatformRefusalInput | { error: string } {
  const { platform, script, refusals } = (body ?? {}) as Record<string, unknown>;
  if (typeof platform !== "string" || !isMeetingPlatform(platform))
    return { error: "platform is not one we read" };
  if (typeof script !== "string" || !/^[\w.-]{1,60}$/.test(script))
    return { error: "script must be the script's file name" };
  if (!Array.isArray(refusals) || refusals.length < 1 || refusals.length > MAX_REFUSALS_RECORDED)
    return { error: `refusals must list 1 to ${MAX_REFUSALS_RECORDED}` };
  const out: Refusal[] = [];
  for (const r of refusals as unknown[]) {
    const { tenant, reason } = (r ?? {}) as Record<string, unknown>;
    if (typeof tenant !== "string" || tenant.length < 1 || tenant.length > 200)
      return { error: "each refusal needs a tenant" };
    if (typeof reason !== "string" || !RECORDED_REASON_RE.test(reason))
      return { error: "each reason must be wall_<status>, robots_wall_<status> or a robots rule" };
    out.push({ tenant, reason });
  }
  return { platform, script, refusals: out };
}

/** Records that a run stopped asking a platform. No source, meeting or document is touched. */
export async function recordPlatformRefusal(
  db: D1Database,
  input: PlatformRefusalInput,
  now: Date,
): Promise<number> {
  return recordFlowRun(db, {
    flow: PLATFORM_REFUSAL_FLOW,
    subjectId: input.platform,
    status: PLATFORM_REFUSAL_STATUSES[0],
    method: input.script,
    failureReason: input.refusals[0]!.reason,
    detail: { refusals: input.refusals },
    ranAt: now.toISOString(),
  });
}
