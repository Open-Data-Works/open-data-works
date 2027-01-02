/**
 * The one way the Worker reads a government's website (user ruling 2026-12-05: robots.txt is always
 * honoured). Every request, each redirect hop included, first reads that origin's robots.txt and
 * obeys it, and requests to one site start at least MIN_DELAY_MS apart (longer when its Crawl-delay
 * says so). Functions that fetch pages take a `PoliteGetter`, not a `fetch`, so a page cannot be
 * fetched without the check.
 */
import { robotsAnswer } from "./bot-wall.js";
import { robotsAllowsPath, type RobotsRule } from "./robots-match.js";
import { REFUSAL_RETRY_DAYS, isRefusalStatus, type SiteRefusal } from "./site-refusals.js";

/** Least time between the starts of two requests to one site. */
export const MIN_DELAY_MS = 2_000;
/** A site asking for a longer Crawl-delay than this is not fetched (scripts/lib/polite.mjs). */
export const MAX_CRAWL_DELAY_MS = 30_000;
/** As long as a page gets, so a slow site is not lost for its robots.txt. */
const ROBOTS_TIMEOUT_MS = 15_000;
/** RFC 9309 asks a reader to take at least 500 KiB. */
const MAX_ROBOTS_CHARS = 512_000;
const MAX_REDIRECTS = 10;
const MAX_ROBOTS_REDIRECTS = 5;
/** A challenge script on a longer page is an ordinary page's own (website-assess.ts). */
const CHALLENGE_PAGE_CHARS = 20_000;

/**
 * The one name every reader of ours gives, with a page that says how to reach us and ask us to stop.
 * `user-agent.test.ts` fails when a file names itself some other way.
 */
export const USER_AGENT = "OpenDataWorks/1.0 (+https://opendataworks.org/contact)";

/**
 * Every name our readers use or have used. A site that names any of them is naming us: a rule
 * written for an old name still holds.
 */
export const OUR_ROBOTS_NAMES = [
  "opendataworks",
  "civicledger",
  "civicledgerbot",
  "civicdirectory",
  "civic-directory-loader",
  "gapmap",
] as const;

/** Why robots.txt kept us from a page (the external checker's ROBOTS_BLOCK_REASONS). */
export type RobotsRefusal = "disallowed" | "robots_unreachable" | "crawl_delay";

export interface RobotsPolicy {
  /** One rule set per name of ours the file has a group for, else the `*` group's. All must allow. */
  ruleSets: RobotsRule[][];
  /** The longest Crawl-delay of those groups, at least MIN_DELAY_MS. */
  delayMs: number;
  sitemaps: string[];
}

/** What a robots.txt says to us, under every name we use or have used. */
export function readRobots(text: string): RobotsPolicy {
  interface Group {
    agents: string[];
    rules: RobotsRule[];
    delay: number;
  }
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [], delay: 0 }));
      // Every word of it: a site may name us by the whole User-Agent line it saw in its logs,
      // where our name stands between others.
      const agent = value.toLowerCase();
      current.agents.push(
        ...(agent.split("/")[0]?.trim() === "*" ? ["*"] : agent.split(/[^a-z0-9-]+/)),
      );
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if ((key === "allow" || key === "disallow") && value)
      current.rules.push({ allow: key === "allow", path: sameEncoding(value) });
    if (key === "crawl-delay" && Number.isFinite(Number(value)))
      current.delay = Math.max(current.delay, Number(value));
  }
  const named = OUR_ROBOTS_NAMES.map((n) => groups.filter((g) => g.agents.includes(n))).filter(
    (g) => g.length > 0,
  );
  const chosen = named.length > 0 ? named : [groups.filter((g) => g.agents.includes("*"))];
  return {
    ruleSets: chosen.map((gs) => gs.flatMap((g) => g.rules)),
    delayMs: Math.max(MIN_DELAY_MS, ...chosen.flat().map((g) => g.delay * 1000)),
    sitemaps,
  };
}

/** Whether the policy lets us read `url`: a Disallow under any of our names wins. */
export function robotsAllows(policy: Pick<RobotsPolicy, "ruleSets">, url: string): boolean {
  const u = new URL(url);
  return policy.ruleSets.every((rules) =>
    robotsAllowsPath(rules, sameEncoding(u.pathname + u.search)),
  );
}

/** The rules that match a page robotsAllows turns down, to name them to a person. */
export function robotsRulesAgainst(policy: RobotsPolicy, url: string): RobotsRule[] {
  const u = new URL(url);
  const path = sameEncoding(u.pathname + u.search);
  return policy.ruleSets.flat().filter((r) => !r.allow && !robotsAllowsPath([r], path));
}

/** One spelling per address (RFC 9309 §2.2.2): `/%7Ea` is `/~a`, `/é` is `/%C3%A9`, a space `%20`. */
function sameEncoding(path: string): string {
  return path
    .replace(/%[0-9a-f]{2}/gi, (hex) => {
      const c = String.fromCharCode(parseInt(hex.slice(1), 16));
      return /[A-Za-z0-9\-._~]/.test(c) ? c : hex.toUpperCase();
    })
    .replace(/ /g, "%20")
    .replace(/\P{ASCII}+/gu, (raw) =>
      encodeURI(new TextDecoder().decode(new TextEncoder().encode(raw))),
    );
}

type RobotsAnswer =
  | { kind: "policy"; policy: RobotsPolicy }
  /** robots.txt answered 5xx: nothing may be read (RFC 9309 §2.3.1.4). */
  | { kind: "unreachable"; status: number }
  /**
   * A bot wall (403, 429) or Cloudflare's own 52x answered: that is the site's answer to us, its
   * pages included. What was served for robots.txt is not the page: it is passed on apart (`said`).
   */
  | {
      kind: "site_answer";
      status: number;
      /** Where it answered from: a lapsed domain bounces robots.txt to another site too. */
      landed: string;
      said: { status: number; body: string };
    }
  /**
   * Its robots.txt is kept on a site that refused one of our readers: before, so not asked, or `now`,
   * when it was. Its rules are not known, and it refused nobody itself.
   */
  | { kind: "closed"; url: string; refusal: SiteRefusal; now?: true };

export type PoliteAnswer =
  /**
   * `byRobotsTxt`: the site answered so for its robots.txt, `said` as it came; the page itself was
   * not asked for.
   */
  /**
   * `notAsked`: this site, the one a redirect led to, or the one its robots.txt is kept on refused
   * one of our readers before.
   */
  | {
      res: Response;
      url: string;
      byRobotsTxt?: true;
      said?: { status: number; body: string };
      notAsked?: SiteRefusal;
      /** The other site that refused us its robots.txt just now, for the caller to write down. */
      refusedNow?: string;
    }
  /** `status`: what robots.txt answered, for `robots_unreachable`. */
  | { refused: RobotsRefusal; blockedUrl: string; status?: number };

/**
 * The run's time is up, or another run is asking that server: the page was not asked for, and nothing
 * is known about it.
 */
export class OutOfTimeError extends Error {}

export interface PoliteOptions {
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
  /** No request starts later than this after the getter was made (OutOfTimeError). */
  budgetMs?: number;
  /**
   * For sites of one vendor's server that asks for this Crawl-delay (platform-refusal.ts): every
   * request waits this long after the last one, whichever site it is for, and a robots.txt may ask
   * for as much. Without it a Crawl-delay over MAX_CRAWL_DELAY_MS closes the site.
   */
  oneServerMs?: number;
  /**
   * The server a host is on (server-lookup.ts). With it a request also waits MIN_DELAY_MS after the
   * last one to any site on that server; a site's own Crawl-delay stays the site's.
   */
  serverOf?: (host: string) => Promise<string>;
  /** A server another run is asking now (server-use.ts): not asked, as when the time is up. */
  busyServer?: (server: string) => boolean;
  /** How many other runs ask a server: each request there waits as many times longer. */
  runsOn?: (server: string) => number;
  /** When each site may next be asked; share one to keep the gap across runs in one process. */
  slots?: Map<string, number>;
  /** Whether a site may not be asked (site-refusals.ts closedTo): checked at every hop. */
  closed?: (url: string) => SiteRefusal | null;
}

/**
 * When each site may next be asked, shared by the jobs of one Worker instance (the cron starts one
 * each minute, and two may overlap). Best effort: other instances keep their own.
 */
export const siteSlots = new Map<string, number>();

const SERVER_SLOT = "server ";

/** What a request may carry besides our User-Agent and Accept. */
export interface RequestExtras {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
}

export class PoliteGetter {
  private readonly robots = new Map<string, Promise<RobotsAnswer>>();
  private readonly servers = new Map<string, Promise<string>>();
  /** Sites that refused us a client's robots.txt in this run. */
  private readonly refusedHere = new Map<string, SiteRefusal>();
  private readonly nextSlot: Map<string, number>;
  private readonly endsAt: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly clock: () => number;

  constructor(
    /** For our own API calls only (public DNS), never for a page. */
    readonly rawFetch: typeof fetch,
    private readonly opts: PoliteOptions = {},
  ) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.clock = opts.clock ?? Date.now;
    this.nextSlot = opts.slots ?? new Map<string, number>();
    this.endsAt = this.clock() + (opts.budgetMs ?? Infinity);
    for (const [site, at] of this.nextSlot) if (at < this.clock()) this.nextSlot.delete(site);
  }

  /** Waits for this site's turn, and its server's; returns when that was. */
  async turn(url: string, delayMs: number): Promise<number> {
    const site = this.paceKey(url);
    // Looked up first: from here to the claim nothing may wait, or two callers get one turn.
    const server = await this.serverKeyOf(url);
    const now = this.clock();
    const at = Math.max(now, this.nextSlot.get(site) ?? 0, this.nextSlot.get(server ?? "") ?? 0);
    if (at > this.endsAt) throw new OutOfTimeError(`no turn for ${site} within this run`);
    this.nextSlot.set(site, at + Math.max(delayMs, this.opts.oneServerMs ?? 0));
    if (server !== null) this.nextSlot.set(server, at + MIN_DELAY_MS * (1 + this.sharers(server)));
    if (at > now) await this.sleep(at - now);
    return at;
  }

  private sharers(slot: string): number {
    return this.opts.runsOn?.(slot.slice(SERVER_SLOT.length)) ?? 0;
  }

  /** The slot of a site's server; looked up once a run, so a site does not change lanes in it. */
  private async serverKeyOf(url: string): Promise<string | null> {
    if (!this.opts.serverOf || this.opts.oneServerMs !== undefined) return null;
    const host = new URL(url).hostname;
    let server = this.servers.get(host);
    if (!server) this.servers.set(host, (server = this.opts.serverOf(host)));
    const key = await server;
    if (this.opts.busyServer?.(key)) throw new OutOfTimeError(`another run is asking ${key}`);
    return SERVER_SLOT + key;
  }

  private paceKey(url: string): string {
    return this.opts.oneServerMs === undefined ? siteOf(url) : "one server";
  }
  private get maxDelayMs(): number {
    return Math.max(MAX_CRAWL_DELAY_MS, this.opts.oneServerMs ?? 0);
  }

  private request(url: string, accept: string, signal: AbortSignal, init: RequestExtras = {}) {
    const headers = { ...init.headers, "User-Agent": USER_AGENT, Accept: accept };
    // Called unbound: Workers refuse a `fetch` whose `this` is another object.
    const fetchFn = this.rawFetch;
    return fetchFn(url, { ...init, redirect: "manual", headers, signal });
  }

  private async askRobots(origin: string): Promise<RobotsAnswer> {
    let url = `${origin}/robots.txt`;
    const passed: string[] = [];
    let res: Response;
    let askedAt: number;
    const refusalOf = (at: string) =>
      this.opts.closed?.(at) ?? this.refusedHere.get(siteOf(at)) ?? null;
    for (let hop = 0; ; hop++) {
      askedAt = await this.turn(url, MIN_DELAY_MS);
      // It may have refused another site's file while this one waited.
      const meanwhile = hop > 0 ? refusalOf(url) : null;
      if (meanwhile) return { kind: "closed", url, refusal: meanwhile };
      const signal = AbortSignal.timeout(ROBOTS_TIMEOUT_MS);
      res = await this.request(url, "text/plain,*/*;q=0.5", signal);
      const next = await redirectTarget(res, url);
      if (!next) break;
      // On to an ordinary page: there is no robots.txt here, and that page has its own rules.
      if (!new URL(next).pathname.endsWith("/robots.txt"))
        return { kind: "policy", policy: readRobots("") };
      // RFC 9309 §2.3.1.2: after five hops the file may be taken as missing.
      if (hop === MAX_ROBOTS_REDIRECTS) return { kind: "policy", policy: readRobots("") };
      // A vendor may keep its clients' files on its own host (www.x.gov/robots.txt leads to
      // cms2.revize.com/...): when that host refused us, neither it nor the site is asked.
      const refusal = refusalOf(next);
      if (refusal) return { kind: "closed", url: next, refusal };
      passed.push(url);
      url = next;
    }
    const answer = await readAnswer(res, res.url || url);
    if (
      keptElsewhere(origin, url) &&
      (isRefusalStatus(res.status) ||
        (answer.kind === "site_answer" && isRefusalStatus(answer.status)))
    ) {
      const at = this.clock();
      const refusal: SiteRefusal = {
        reader: "worker",
        at: new Date(at).toISOString(),
        until: new Date(at + REFUSAL_RETRY_DAYS * 86_400_000).toISOString(),
      };
      this.refusedHere.set(siteOf(url), refusal);
      return { kind: "closed", url, refusal, now: true };
    }
    // A vendor's server that is down (52x) says nothing of the site: only that no rules came.
    if (keptElsewhere(origin, url) && answer.kind === "site_answer")
      return { kind: "unreachable", status: answer.status };
    // The Crawl-delay it asks for counts from this request, not only from the next one.
    if (answer.kind === "policy") {
      const delayMs = Math.min(answer.policy.delayMs, this.maxDelayMs);
      const next = Math.max(this.nextSlot.get(this.paceKey(url)) ?? 0, askedAt + delayMs);
      this.nextSlot.set(this.paceKey(url), next);
    }
    // http:// to https:// to www.: the same file, not asked for again under each address.
    for (const at of [...passed.slice(1), url]) {
      const u = new URL(at);
      if (u.pathname === "/robots.txt" && !this.robots.has(u.origin))
        this.robots.set(u.origin, Promise.resolve(answer));
    }
    return answer;
  }

  /** An origin's robots.txt, kept once read; rejects when the site does not answer at all. */
  robotsFor(origin: string): Promise<RobotsAnswer> {
    let answer = this.robots.get(origin);
    if (!answer) {
      this.robots.set(origin, (answer = this.askRobots(origin)));
      // One timeout must not stand for every later page there: the next one asks again.
      answer.catch(() => this.robots.delete(origin));
    }
    return answer;
  }

  /**
   * One GET, or what `method` says. Follows redirects itself, asking each hop's robots.txt first.
   * Rejects like `fetch`.
   */
  async get(
    start: string,
    opts: {
      accept: string;
      timeoutMs: number;
      signal?: AbortSignal | undefined;
      /** False gives a redirect back as the answer, its Location unread. */
      follow?: boolean;
    } & RequestExtras,
  ): Promise<PoliteAnswer> {
    let extras: RequestExtras = {
      ...(opts.method === undefined ? {} : { method: opts.method }),
      ...(opts.body === undefined ? {} : { body: opts.body }),
      ...(opts.headers === undefined ? {} : { headers: opts.headers }),
    };
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const notAsked = this.opts.closed?.(url) ?? null;
      if (notAsked) return { res: new Response(null, { status: 403 }), url, notAsked };
      const robots = await this.robotsFor(new URL(url).origin);
      if (robots.kind === "closed")
        return {
          res: new Response(null, { status: 403 }),
          url,
          notAsked: robots.refusal,
          ...(robots.now ? { refusedNow: robots.url } : {}),
        };
      if (robots.kind === "unreachable")
        return { refused: "robots_unreachable", blockedUrl: url, status: robots.status };
      if (robots.kind === "site_answer")
        return {
          res: new Response(null, { status: robots.status }),
          url: landing(url, robots.landed),
          byRobotsTxt: true,
          said: robots.said,
        };
      const { policy } = robots;
      if (!robotsAllows(policy, url)) return { refused: "disallowed", blockedUrl: url };
      if (policy.delayMs > this.maxDelayMs) return { refused: "crawl_delay", blockedUrl: url };
      await this.turn(url, policy.delayMs);
      const timeout = AbortSignal.timeout(opts.timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const res = await this.request(url, opts.accept, signal, extras);
      const next = opts.follow === false ? null : await redirectTarget(res, url);
      if (!next) return { res, url: res.url || url };
      // As fetch does: only a 307 or 308 repeats a POST. What was meant for one origin (a cookie)
      // is not sent to another.
      const drop: string[] = [];
      if (![307, 308].includes(res.status) && extras.method === "POST") {
        extras = extras.headers ? { headers: extras.headers } : {};
        drop.push("content-type");
      }
      if (new URL(next).origin !== new URL(url).origin) drop.push("cookie", "authorization");
      if (extras.headers)
        extras.headers = Object.fromEntries(
          Object.entries(extras.headers).filter(([k]) => !drop.includes(k.toLowerCase())),
        );
      url = next;
    }
    throw new TypeError("too many redirects");
  }
}

/** Where a redirect points; null when the response is not one. */
async function redirectTarget(res: Response, from: string): Promise<string | null> {
  if (![301, 302, 303, 307, 308].includes(res.status)) return null;
  const location = res.headers.get("location");
  if (!location) return null;
  await res.body?.cancel();
  const next = new URL(location, from);
  if (next.protocol !== "http:" && next.protocol !== "https:")
    throw new TypeError(`redirect to ${next.protocol}`);
  next.hash = "";
  return next.toString();
}

/** What a robots.txt response says about the site. */
async function readAnswer(res: Response, landed: string): Promise<RobotsAnswer> {
  const body = await readChars(res, MAX_ROBOTS_CHARS);
  const { status } = res;
  const answered = { landed, said: { status, body } };
  if (status >= 520 && status <= 530) return { kind: "site_answer", status, ...answered };
  const said = robotsAnswer({
    status,
    finalUrl: landed,
    contentType: res.headers.get("content-type") ?? "",
    body,
  });
  if (status === 429) return { kind: "site_answer", status, ...answered };
  // A missing file's 404 page, or a full page, may carry a bot vendor's script and be no wall.
  const missing = status === 404 || status === 410;
  if (said === "wall" && !missing && body.length < CHALLENGE_PAGE_CHARS)
    return { kind: "site_answer", status: 403, ...answered };
  if (status >= 500) return { kind: "unreachable", status };
  return { kind: "policy", policy: readRobots(said === "file" ? body : "") };
}

/** www. and the bare name are one site. */
const siteOf = (url: string): string => new URL(url).hostname.toLowerCase().replace(/^www\./, "");

/**
 * A vendor's host keeps this client's robots.txt in a folder of the client's
 * (cms2.revize.com/revize/town/robots.txt): the site itself is where it was. A domain that lapsed or
 * moved leads to the other site's own /robots.txt.
 */
const keptElsewhere = (url: string, landed: string): boolean =>
  siteOf(url) !== siteOf(landed) && new URL(landed).pathname !== "/robots.txt";

/** The page's address when robots.txt's answer stands for it: its own, or the other site's. */
function landing(url: string, landed: string): string {
  if (siteOf(url) === siteOf(landed)) return url;
  const u = new URL(landed);
  return u.pathname === "/robots.txt" ? `${u.origin}/` : landed;
}

async function readChars(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    if (text.length >= max) {
      await reader.cancel();
      return text;
    }
  }
}

/** Why robots.txt keeps us out, with the exact rule, for a person to read. */
export async function whyRefused(
  getter: PoliteGetter,
  got: Extract<PoliteAnswer, { refused: RobotsRefusal }>,
): Promise<string> {
  const robots = await getter.robotsFor(new URL(got.blockedUrl).origin);
  if (robots.kind === "closed") return `${robots.url} is on a site that refused us before`;
  const why =
    robots.kind !== "policy"
      ? `it answered ${robots.status}`
      : got.refused === "crawl_delay"
        ? `Crawl-delay: ${robots.policy.delayMs / 1000}`
        : robotsRulesAgainst(robots.policy, got.blockedUrl)
            .map((r) => `Disallow: ${r.path}`)
            .join(", ");
  return `robots.txt keeps us out of ${got.blockedUrl}: ${why}`;
}
