/**
 * Layer 2 verification as a bounded job for the api worker's cron: the same fetch etiquette and
 * the same reports as `scripts/essentials-verify.mjs`, a few locations per tick, so a requeued
 * cohort drains on Cloudflare instead of in an agent session. It posts through
 * `recordVerifications`, the one path that judges and records (`via` = "cron").
 *
 * Etiquette (never relaxed): our real User-Agent; robots.txt (our token's group, else `*`;
 * wildcards; Crawl-delay ≤ MAX_CRAWL_DELAY_MS); at most one location per host per tick, so ticks a
 * minute apart keep every host ≥ 2 s apart, and a second request to the same host inside a tick
 * waits out the host's delay; a bot wall is `blocked_waf` and never worked around.
 *
 * What the job does not do: render a page in a browser. A budget page a guard would reject on its
 * HTML (`needsRenderedCheck`) is left pending and logged `render_held` once; the cron's queue then
 * skips it (`skipRenderHeld`) until the container script (which has a browser) judges it.
 * @module
 */
import { compactHtml } from "./html.js";
import { recordFlowRun } from "./flow-runs.js";
import { isHomepageEcho } from "./page-features.js";
import { robotsAllowsPath } from "./robots-match.js";
import type { RobotsRule } from "./robots-match.js";
import {
  ESSENTIALS_VERIFY_FLOW,
  MAX_VERIFY_PAGE_CHARS,
  needsRenderedCheck,
  recordVerifications,
  tenantProbeUrl,
  verifyQueue,
} from "./essentials-verify.js";
import type { VerifyQueueItem, VerifyReport } from "./essentials-verify.js";
import type { VendorCategory } from "./vendors.js";

export const ESSENTIALS_VERIFY_VIA = "cron";
/** The flow_runs status of a budget page left for the container script's browser. */
export const RENDER_HELD_STATUS = "render_held";
export const ESSENTIALS_USER_AGENT = "CivicLedger/1.0 opendataworks.org";
const UA_TOKEN = "civicledger";
export const MIN_DELAY_MS = 2_000;
/** A robots.txt Crawl-delay above this is not honoured by any run: the site is `blocked_robots`. */
export const MAX_CRAWL_DELAY_MS = 30_000;
/** Longest wait inside a tick before a second request to one host (the homepage comparison). */
const MAX_IN_TICK_WAIT_MS = 6_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** Bytes read of one page (a Worker has 128 MB; six pages decode at once). */
const MAX_READ_BYTES = 3_000_000;
/**
 * Wall clock for one location, robots.txt to verdict. 8 at a time over a 15-location batch is two
 * rounds, so a tick ends inside the 2 minutes before the next odd minute starts.
 */
const LOCATION_DEADLINE_MS = 60_000;
/** Past this much of its deadline a location skips the optional homepage comparison. */
const LATE_MS = 25_000;
const DEFAULT_CONCURRENCY = 8;
/** The queue rows looked at per batch slot: one per host, so duplicates and holds need spare rows. */
const QUEUE_OVERFETCH = 4;
/** A tick where more than this share (and at least OUTAGE_MIN) got no answer reports nothing. */
const OUTAGE_SHARE = 0.8;
const OUTAGE_MIN = 10;

const CHALLENGE_RE =
  /<title>\s*(access denied|just a moment|one moment, please|attention required|request rejected|you are being redirected|your access to this site has been limited|verifying your browser)|errors\.edgesuite\.net|_incapsula_resource|cf-chl-|sgcaptcha|app\.ddosnull\.com|sucuri_cloudproxy_js|document\.cookie\s*=\s*["']humans_\d+=/i;
const SMALL_CHALLENGE_RE = /captcha/i;
const SMALL_PAGE_CHARS = 10_000;

export interface FetchedPage {
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
}

/** A bot wall or challenge page (never worked around). */
export function isWall(p: Pick<FetchedPage, "status" | "body">): boolean {
  return (
    [401, 403, 429].includes(p.status) ||
    CHALLENGE_RE.test(p.body.slice(0, 5000)) ||
    (p.body.length < SMALL_PAGE_CHARS && SMALL_CHALLENGE_RE.test(p.body))
  );
}

export type RobotsState =
  | { kind: "unreachable" }
  | { kind: "wall" }
  | { kind: "ok"; rules: RobotsRule[]; delayMs: number };

/** robots.txt → our group's rules (else `*`) and the Crawl-delay, at least MIN_DELAY_MS. */
export function parseRobots(text: string): { rules: RobotsRule[]; delayMs: number } {
  const groups: { agents: string[]; rules: RobotsRule[]; delay: number | null }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([^:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] ?? "").trim().toLowerCase();
    const value = (m[2] ?? "").trim();
    if (key === "user-agent") {
      if (!lastWasAgent || !cur) groups.push((cur = { agents: [], rules: [], delay: null }));
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if ((key === "allow" || key === "disallow") && value)
      cur.rules.push({ allow: key === "allow", path: value });
    if (key === "crawl-delay" && Number.isFinite(Number(value))) cur.delay = Number(value);
  }
  const mine =
    groups.find((g) => g.agents.some((a) => a !== "*" && UA_TOKEN.includes(a))) ??
    groups.find((g) => g.agents.includes("*"));
  return {
    rules: mine?.rules ?? [],
    delayMs: Math.max(MIN_DELAY_MS, (mine?.delay ?? 0) * 1000),
  };
}

/** What a robots.txt fetch says (RFC 9309 §2.3.1): the file, a wall, or nothing to obey. */
export function robotsAnswer(p: FetchedPage): "file" | "wall" | "none" {
  if (p.status === 200 && !/<html|<!doctype/i.test(p.body.slice(0, 500))) return "file";
  if (p.status === 429 || CHALLENGE_RE.test(p.body.slice(0, 5000))) return "wall";
  if (p.status >= 400 && p.status < 500) return "none";
  return isWall(p) ? "wall" : "none";
}

export interface VerifyJobOptions {
  /** Locations to check this tick (distinct hosts). */
  limit: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Waits between two requests to one host; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  concurrency?: number;
  /** Wall clock for one location; tests shorten it. */
  deadlineMs?: number;
}

export interface VerifyJobSummary {
  queued: number;
  checked: number;
  held: number;
  noAnswer: number;
  outage: boolean;
  confirmed: number;
  rejected: number;
  unreadable: number;
}

/** The body as text, at most MAX_READ_BYTES of it (the rest is not downloaded). */
async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (bytes >= MAX_READ_BYTES) {
      await reader.cancel();
      break;
    }
  }
  return text + decoder.decode();
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

const bare = (url: string): string => (hostOf(url) ?? "").replace(/^www\./, "");

/**
 * Check up to `limit` pending locations, one per host, and record the verdicts. Never throws for a
 * site's failure: a site that does not answer is an attempt (three make it unreadable).
 */
export async function verifyEssentialsBatch(
  db: D1Database,
  bucket: R2Bucket,
  opts: VerifyJobOptions,
): Promise<VerifyJobSummary> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const summary: VerifyJobSummary = {
    queued: 0,
    checked: 0,
    held: 0,
    noAnswer: 0,
    outage: false,
    confirmed: 0,
    rejected: 0,
    unreadable: 0,
  };
  if (opts.limit <= 0) return summary;

  const queue = await verifyQueue(db, {
    limit: Math.min(opts.limit * QUEUE_OVERFETCH, 200),
    skipRenderHeld: true,
  });
  summary.queued = queue.length;
  // One location per host: the next tick, a minute on, keeps the host's delay.
  const seen = new Set<string>();
  const batch: VerifyQueueItem[] = [];
  for (const loc of queue) {
    const host = hostOf(loc.url)?.replace(/^www\./, "") ?? null;
    if (host === null || seen.has(host)) continue;
    seen.add(host);
    batch.push(loc);
    if (batch.length >= opts.limit) break;
  }
  if (batch.length === 0) return summary;

  const robotsByOrigin = new Map<string, Promise<RobotsState>>();
  const get = async (
    url: string,
    signal?: AbortSignal,
    forceBody = false,
  ): Promise<FetchedPage | null> => {
    try {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const res = await fetchFn(url, {
        redirect: "follow",
        headers: {
          "User-Agent": ESSENTIALS_USER_AGENT,
          Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const contentType = res.headers.get("content-type") ?? "";
      // A document (PDF, Word) is judged by its label, never read: do not pull it into memory.
      const body =
        forceBody || /html|xml|text\/plain/i.test(contentType || "text/html")
          ? compactHtml(await readCapped(res), MAX_VERIFY_PAGE_CHARS)
          : await res.body?.cancel().then(() => "");
      // Cloudflare's own error page for a site whose origin is down (52x): not an answer of the
      // site's, and a platform incident must trip the outage guard, not record verdicts.
      if (res.status >= 520 && res.status <= 530 && /cloudflare/i.test((body ?? "").slice(0, 2000)))
        return null;
      return { status: res.status, finalUrl: res.url || url, contentType, body: body ?? "" };
    } catch {
      return null;
    }
  };
  const robotsFor = (origin: string): Promise<RobotsState> => {
    let p = robotsByOrigin.get(origin);
    if (!p) {
      p = (async (): Promise<RobotsState> => {
        const page = await get(`${origin}/robots.txt`, undefined, true);
        if (page === null) return { kind: "unreachable" };
        const kind = robotsAnswer(page);
        if (kind === "wall") return { kind: "wall" };
        return kind === "file"
          ? { kind: "ok", ...parseRobots(page.body) }
          : { kind: "ok", rules: [], delayMs: MIN_DELAY_MS };
      })();
      robotsByOrigin.set(origin, p);
    }
    return p;
  };
  const allowed = (r: Extract<RobotsState, { kind: "ok" }>, url: string): boolean => {
    const u = new URL(url);
    return robotsAllowsPath(r.rules, u.pathname + u.search);
  };

  /** `tenant_found` for a vendor whose page is one shell for every tenant (CivicClerk). */
  const tenantAnswers = new Map<string, Promise<{ tenantFound?: boolean }>>();
  const tenantFound = (url: string): Promise<{ tenantFound?: boolean }> => {
    const probe = tenantProbeUrl(url);
    if (probe === null) return Promise.resolve({});
    let answer = tenantAnswers.get(probe);
    if (!answer) {
      answer = (async () => {
        const robots = await robotsFor(new URL(probe).origin);
        if (robots.kind !== "ok" || !allowed(robots, probe)) return {};
        if (robots.delayMs > MAX_IN_TICK_WAIT_MS) return {};
        // robots.txt was this host's last request: wait its delay before the probe.
        await sleep(robots.delayMs);
        const api = await get(probe);
        if (api?.status === 404) return { tenantFound: false };
        if (api?.status === 200) return { tenantFound: true };
        return {};
      })();
      tenantAnswers.set(probe, answer);
    }
    return answer;
  };

  const homepages = new Map<string, Promise<FetchedPage | null>>();
  /** Whether an own-host page only served the homepage again (core isHomepageEcho). */
  const homeEcho = async (
    loc: VerifyQueueItem,
    page: FetchedPage,
    delayMs: number,
  ): Promise<{ homeEcho?: boolean }> => {
    try {
      if (!loc.website_url || !/html|xml/i.test(page.contentType || "html")) return {};
      if (bare(loc.url) !== bare(loc.website_url)) return {};
      if (delayMs > MAX_IN_TICK_WAIT_MS) return {};
      const homeRobots = await robotsFor(new URL(loc.website_url).origin);
      if (homeRobots.kind !== "ok" || !allowed(homeRobots, loc.website_url)) return {};
      if (homeRobots.delayMs > MAX_IN_TICK_WAIT_MS) return {};
      let pending = homepages.get(loc.website_url);
      if (!pending) {
        pending = (async () => {
          await sleep(Math.max(delayMs, homeRobots.delayMs));
          return get(loc.website_url!);
        })();
        homepages.set(loc.website_url, pending);
      }
      const home = await pending;
      if (!home || home.status !== 200 || isWall(home)) return {};
      return {
        homeEcho: isHomepageEcho(
          { url: loc.url, finalUrl: page.finalUrl, body: page.body },
          { url: loc.website_url, finalUrl: home.finalUrl, body: home.body },
        ),
      };
    } catch {
      return {};
    }
  };

  type Outcome = VerifyReport | "held" | null;
  const check = async (
    loc: VerifyQueueItem,
    signal: AbortSignal,
    started: number,
  ): Promise<Outcome> => {
    const fetchedAt = (opts.now?.() ?? new Date()).toISOString();
    const miss = (access: VerifyReport["access"], status = 0): VerifyReport => ({
      locationId: loc.location_id,
      access,
      fetchedAt,
      status,
      finalUrl: loc.url,
      contentType: null,
      body: "",
    });
    const robots = await robotsFor(new URL(loc.url).origin);
    if (robots.kind === "unreachable") return null;
    if (robots.kind === "wall") return miss("blocked_waf");
    if (!allowed(robots, loc.url) || robots.delayMs > MAX_CRAWL_DELAY_MS)
      return miss("blocked_robots");
    // The robots.txt fetch was this host's request this moment: wait its delay (≤ 30 s).
    await sleep(robots.delayMs);
    if (signal.aborted) return null;
    const page = await get(loc.url, signal);
    if (page === null) return null;
    if (isWall(page)) return miss("blocked_waf", page.status);
    const extra: { tenantFound?: boolean; homeEcho?: boolean } =
      page.status === 200
        ? {
            ...(await tenantFound(loc.url)),
            ...(Date.now() - started < LATE_MS ? await homeEcho(loc, page, robots.delayMs) : {}),
          }
        : {};
    const report: VerifyReport = {
      locationId: loc.location_id,
      access: "ok",
      fetchedAt,
      status: page.status,
      finalUrl: page.finalUrl,
      contentType: page.contentType,
      body: page.body,
      ...extra,
    };
    // A budget page a guard would reject on its HTML needs the browser: not ours to judge.
    if (
      needsRenderedCheck({
        category: loc.category as VendorCategory,
        url: loc.url,
        finalUrl: report.finalUrl,
        access: "ok",
        status: report.status,
        contentType: report.contentType ?? undefined,
        body: report.body.slice(0, MAX_VERIFY_PAGE_CHARS),
        tenantFound: extra.tenantFound,
        homeEcho: extra.homeEcho,
      })
    )
      return "held";
    return report;
  };

  const results: Outcome[] = new Array<Outcome>(batch.length).fill(null);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(opts.concurrency ?? DEFAULT_CONCURRENCY, batch.length) },
    async () => {
      while (next < batch.length) {
        const i = next++;
        const loc = batch[i]!;
        try {
          // Past its deadline a location has no answer; the abandoned fetches are not waited for.
          let timer: ReturnType<typeof setTimeout> | undefined;
          const cancel = new AbortController();
          const deadline = new Promise<null>((r) => {
            timer = setTimeout(() => {
              cancel.abort();
              r(null);
            }, opts.deadlineMs ?? LOCATION_DEADLINE_MS);
          });
          try {
            results[i] = await Promise.race([check(loc, cancel.signal, Date.now()), deadline]);
          } finally {
            clearTimeout(timer);
            cancel.abort(); // anything of this location still in flight stops with it
          }
        } catch {
          results[i] = null;
        }
      }
    },
  );
  await Promise.all(workers);

  const reports: VerifyReport[] = [];
  for (const [i, r] of results.entries()) {
    const loc = batch[i]!;
    if (r === "held") {
      summary.held++;
      await recordFlowRun(db, {
        flow: ESSENTIALS_VERIFY_FLOW,
        subjectId: loc.government_id,
        status: RENDER_HELD_STATUS,
        method: ESSENTIALS_VERIFY_VIA,
        detail: { location_id: loc.location_id, category: loc.category },
      });
    } else if (r === null) {
      summary.noAnswer++;
      reports.push({
        locationId: loc.location_id,
        access: "no_answer",
        fetchedAt: (opts.now?.() ?? new Date()).toISOString(),
        status: 0,
        finalUrl: loc.url,
        contentType: null,
        body: "",
      });
    } else {
      reports.push(r);
    }
  }
  // Most of the tick got no answer: our network, not the sites. Spend nobody's tries.
  const asked = batch.length - summary.held;
  if (asked >= OUTAGE_MIN && summary.noAnswer / asked > OUTAGE_SHARE) {
    summary.outage = true;
    return summary;
  }
  if (reports.length === 0) return summary;
  const done = await recordVerifications(db, bucket, reports, ESSENTIALS_VERIFY_VIA, opts.now);
  summary.checked = done.checked;
  summary.confirmed = done.confirmed;
  summary.rejected = done.rejected;
  summary.unreadable = done.unreadable;
  return summary;
}
