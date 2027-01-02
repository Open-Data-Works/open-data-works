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
import { bareHost, isMeetingPlatform } from "./meetings.js";
import { meetingTenant } from "./meetings.js";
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
/**
 * The delay between any two requests to the vendor behind a page that asks for more than the 30 s
 * other readers wait; null for every other page. Only a session's `essentials-verify.mjs
 * --slow-sites` opens such a page: the cron and the other passes are not given it (verifyQueue).
 */
export function slowSiteDelayMs(url: string): number | null {
  const platform = meetingTenant(url)?.platform;
  const delay = platform === undefined ? 0 : maxPlatformDelayMs(platform);
  return delay > 30_000 ? delay : null;
}
/**
 * For a page of such a platform: its clients' sites are one server of the vendor's, so they share one
 * pace. The name to keep it under, and the least time between two requests; null for every other page.
 */
export function vendorPace(url: string): { key: string; delayMs: number } | null {
  const platform = meetingTenant(url)?.platform;
  const delayMs = platform && ONE_REFUSAL_PLATFORMS.get(platform);
  return platform && delayMs ? { key: `platform ${platform}`, delayMs } : null;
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

/** The one platform with a single host for all its clients (client-refusals.ts). */
export const SHARED_API_PLATFORM = "legistar" satisfies MeetingPlatform;
export const isSharedApiPlatform = (platform: string): boolean => platform === SHARED_API_PLATFORM;
/** The platform whose clients are read on their own websites: a refusal there is that site's own. */
export const OWN_SITE_PLATFORM = "agendacenter" satisfies MeetingPlatform;
/** Whether a client that refuses is written down and left alone by later runs (client-refusals.ts). */
export const remembersRefusals = (platform: string): boolean =>
  isSharedApiPlatform(platform) || platform === OWN_SITE_PLATFORM;
/** A client's name in that state: on its own website the host, www. or not, http or https. */
export function clientKey(platform: string, client: string): string {
  const name = client.toLowerCase();
  if (platform !== OWN_SITE_PLATFORM) return name;
  return bareHost(name.includes("://") ? name : `https://${name}`) ?? name;
}
/**
 * Different clients of a shared host that may refuse in one run before it is the vendor's refusal.
 * One that refused us the last time too does not count (RefusalStop.expect).
 */
export const CLIENTS_TO_STOP = 5;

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
  /** remembersRefusals only: every client whose refusal was written down in this run. */
  told: Set<string>;
  /** Those that count toward CLIENTS_TO_STOP, and those that usually answer. */
  clients: Set<string>;
  /** Clients not asked again in this run: `told`, and those behind a wall page. */
  turnedAway: Set<string>;
  usual: Set<string>;
}

/** What a run does the moment it is refused (remembersRefusals): writes it down (client-refusals.ts). */
export interface RefusalHooks {
  onClient: (platform: string, client: string, reason: string) => Promise<void>;
  onStop: (platform: string) => Promise<void>;
}

/**
 * Counts refusals (401, 403, 429, a challenge page: the loaders' `wall_*`) in a row per platform.
 * One city that refuses never stops the others: its second refusal in a row adds nothing, and any
 * page the platform answers starts the count again. Kept per platform, not per host, because
 * CivicClerk and eScribe give every client a host of its own.
 *
 * On a shared host (SHARED_API_PLATFORM) a client that refuses is asked nothing more, and
 * CLIENTS_TO_STOP of them in the run (not those that refused last time: `expect`), a 429 or a refused
 * robots.txt stop the platform. A website of its own (OWN_SITE_PLATFORM) is asked nothing more after any refusal, and it speaks for itself: only
 * refusals in a row, with no page from any other site between them, stop the platform, and even then
 * each stays closed.
 */
export class RefusalStop {
  private readonly platformStates = new Map<string, PlatformState>();
  private ready: Waiting[] = [];
  /** Not to be asked from the start: refused an earlier run. `<platform>` or `<platform>|<client>`. */
  private readonly before = new Set<string>();
  /** Refused us the last time they were asked, some while ago: `<platform>|<client>`. */
  private readonly lastRefused = new Set<string>();
  /** Clients of a shared host that answered in this run: a refusal after that is news. */
  private readonly answered = new Set<string>();

  constructor(private readonly hooks: RefusalHooks | null = null) {}

  private state(platform: string): PlatformState {
    let s = this.platformStates.get(platform);
    if (!s) {
      s = {
        row: new Map(),
        share: 0,
        waiting: [],
        own: new Set(),
        closed: false,
        told: new Set(),
        clients: new Set(),
        turnedAway: new Set(),
        usual: new Set(),
      };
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
      const wasClosed = s.closed;
      if (remembersRefusals(platform)) this.noteClient(s, platform, tenant, failure, limit);
      if (this.isRepeat(platform, tenant, failure)) return;
      // One that refused while the platform answered others shows nothing by refusing again.
      if (!s.row.has(tenant) && !s.own.has(tenant)) s.share += 1 / limit;
      if (!s.row.has(tenant)) s.row.set(tenant, failure);
      // Ten tenths fall just short of 1.
      if (ONE_REFUSAL_PLATFORMS.has(platform) || s.share > 0.999) s.closed = true;
      if (s.closed && !wasClosed && remembersRefusals(platform))
        this.now(platform, () => this.hooks?.onStop(platform));
    } else if (failure === null || !/^(no_answer|robots|http_5)/.test(failure)) {
      if (isSharedApiPlatform(platform))
        this.answered.add(`${platform}|${clientKey(platform, tenant)}`);
      // An answer still on its way when the platform was closed changes nothing.
      if (s.closed) return;
      s.row.clear();
      s.share = 0;
      for (const w of s.waiting) s.own.add(w.tenant);
      this.ready.push(...s.waiting);
      s.waiting = [];
    }
  }

  private isRepeat(platform: string, tenant: string, failure: string): boolean {
    const key = `${platform}|${clientKey(platform, tenant)}`;
    return (
      isSharedApiPlatform(platform) &&
      isClientRefusal(platform, failure) &&
      this.lastRefused.has(key) &&
      !this.answered.has(key)
    );
  }

  private now(tenant: string, settle: () => Promise<void> | undefined): void {
    this.ready.push({ tenant, settle: async () => settle(), drop: () => {} });
  }

  private noteClient(
    s: PlatformState,
    platform: string,
    tenant: string,
    failure: string,
    limit: number,
  ): void {
    const shared = isSharedApiPlatform(platform);
    if (shared && /^robots_|429$/.test(failure)) {
      s.closed = true;
      return;
    }
    const client = clientKey(platform, tenant);
    s.turnedAway.add(client);
    // On a shared host only a 401 or 403 is the client's own answer, for 30 days. A challenge page is
    // one for this run.
    if (!isClientRefusal(platform, failure)) return;
    const repeat = this.isRepeat(platform, tenant, failure);
    if (limit === REFUSALS_TO_STOP && !repeat) s.usual.add(client);
    if (s.told.has(client)) return;
    s.told.add(client);
    this.now(tenant, () => this.hooks?.onClient(platform, tenant, failure));
    if (!repeat) s.clients.add(client);
    if (shared && s.clients.size >= CLIENTS_TO_STOP) s.closed = true;
  }

  /** Leaves a platform, or one client of it, alone from the start. */
  leave(platform: string, client?: string): void {
    this.before.add(client === undefined ? platform : `${platform}|${clientKey(platform, client)}`);
  }

  /**
   * A client of a shared host that may be asked again after an earlier refusal. When it refuses again
   * that is its own answer, whoever else refuses: it counts for nothing toward the platform's stop.
   */
  expect(platform: string, client: string): void {
    this.lastRefused.add(`${platform}|${clientKey(platform, client)}`);
  }

  /** Whether this client may not be asked again: it refused this run or an earlier one. */
  refused(platform: string, tenant: string): boolean {
    const client = clientKey(platform, tenant);
    return (
      this.before.has(`${platform}|${client}`) ||
      (this.platformStates.get(platform)?.turnedAway.has(client) ?? false)
    );
  }

  /**
   * After a stop: the clients that only passed on the vendor's refusal, so are not closed
   * themselves. Several in a row, with no answer between them, that let us in before. Never a website
   * of its own: whatever the reason, its refusal is its answer.
   */
  passedOn(platform: string): string[] {
    if (!isSharedApiPlatform(platform)) return [];
    const s = this.state(platform);
    const row = [...s.row.keys()].filter((t) => s.usual.has(t.toLowerCase()));
    return s.closed && row.length >= REFUSALS_TO_STOP ? row : [];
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
    return this.before.has(platform) || (this.platformStates.get(platform)?.closed ?? false);
  }

  /** What an earlier refusal kept this run from asking: a platform, or how many of its clients. */
  leftAlone(): string[] {
    const clients = new Map<string, number>();
    const out: string[] = [];
    for (const key of this.before) {
      const [platform, client] = key.split("|") as [string, string?];
      if (client === undefined) out.push(platform);
      else clients.set(platform, (clients.get(platform) ?? 0) + 1);
    }
    for (const [platform, n] of clients)
      if (!out.includes(platform)) out.push(`${platform} (${n} clients)`);
    return out.sort();
  }

  /** The platforms this run stopped asking (not those left alone from the start). */
  platforms(): string[] {
    return [...this.platformStates].flatMap(([p, s]) => (s.closed ? [p] : [])).sort();
  }

  /** The refusals that stopped a platform. */
  refusals(platform: string): Refusal[] {
    return [...this.state(platform).row].map(([tenant, reason]) => ({ tenant, reason }));
  }
}

/** Whether a refusal is one client's own: 401 or 403 on a host shared by many, any on its own site. */
export const isClientRefusal = (platform: string, reason: string): boolean =>
  (platform === OWN_SITE_PLATFORM ? /^(?:robots_)?wall_\d{3}$/ : /^wall_40[13]$/).test(reason);

/** `flow_runs`: one row per run that stopped asking a platform, and per reopening; subject_id is the platform. */
export const PLATFORM_REFUSAL_FLOW = "platform_refusal";
/** Every value `flow_runs.status` takes for this flow. `reopened`: core client-refusals.ts reopenPlatform. */
export const PLATFORM_REFUSAL_STATUSES = ["refused", "reopened"] as const;
const MAX_REFUSALS_RECORDED = 50;
const RECORDED_REASON_RE = /^(?:(?:robots_)?wall_\d{3}|robots|robots_crawl_delay|robots_changed)$/;

export interface PlatformRefusalInput {
  platform: MeetingPlatform;
  script: string;
  refusals: Refusal[];
  /** Clients of a shared host that only passed on its refusal (RefusalStop.passedOn). */
  passedOn: string[];
}

/** The request body, or why it is none. */
export function parsePlatformRefusal(body: unknown): PlatformRefusalInput | { error: string } {
  const { platform, script, refusals, passed_on } = (body ?? {}) as Record<string, unknown>;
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
  const passedOn = passed_on ?? [];
  if (!Array.isArray(passedOn) || passedOn.some((t) => !out.some((r) => r.tenant === t)))
    return { error: "passed_on must name tenants of refusals" };
  return { platform, script, refusals: out, passedOn: passedOn as string[] };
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
