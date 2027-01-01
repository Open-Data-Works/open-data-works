/**
 * Layer 2 verification as a bounded job for the api worker's cron: the same fetch etiquette and
 * the same reports as `scripts/essentials-verify.mjs`, a few locations per tick, so a requeued
 * cohort drains on Cloudflare instead of in an agent session. It posts through
 * `recordVerifications`, the one path that judges and records (`via` = "cron").
 *
 * Etiquette (never relaxed): every page is read through `PoliteGetter`, which asks each host's
 * robots.txt first, on every redirect too, and keeps its Crawl-delay (at least 2 s) between
 * requests to one site. One location per host per tick. A page robots.txt closes, there or where it
 * redirects to, is `blocked_robots`; a bot wall is `blocked_waf` and never worked around. A page of
 * a site that refused us before gets that answer without a request.
 *
 * What the job does not do: render a page in a browser. A budget page a guard would reject on its
 * HTML (`needsRenderedCheck`) is left pending and logged `render_held` once; the cron's queue then
 * skips it (`skipRenderHeld`) until the container script (which has a browser) judges it.
 * @module
 */
import { isWall, type FetchedPage as WallPage } from "./bot-wall.js";
import { compactHtml } from "./html.js";
import { recordFlowRun } from "./flow-runs.js";
import { isHomepageEcho } from "./page-features.js";
import {
  OutOfTimeError,
  PoliteGetter,
  robotsAllows,
  siteSlots,
  type PoliteAnswer,
} from "./polite-get.js";
import {
  ESSENTIALS_VERIFY_FLOW,
  MAX_VERIFY_PAGE_CHARS,
  needsRenderedCheck,
  recordVerifications,
  verifyQueue,
} from "./essentials-verify.js";
import type { VerifyQueueItem, VerifyReport } from "./essentials-verify.js";
import {
  closedTo,
  isRefusalStatus,
  keepRefusalPage,
  loadSiteAnswers,
  noteSiteAnswer,
  type SiteRefusal,
} from "./site-refusals.js";
import type { VendorCategory } from "./vendors.js";

/** `notAsked`: the site behind it refused one of our readers before; the status is that answer's. */
type FetchedPage = WallPage & {
  notAsked?: SiteRefusal;
  /** The answer came for robots.txt, and was this; the page was not asked for. */
  robotsSaid?: { status: number; body: string };
};

export const ESSENTIALS_VERIFY_VIA = "cron";
/** The flow_runs status of a budget page left for the container script's browser. */
export const RENDER_HELD_STATUS = "render_held";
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
/**
 * A location out of time on a site that asks for at least this Crawl-delay: the delay, kept again on
 * each redirect, is why. Recorded as `blocked_robots`, not as a site that gave no answer.
 */
const SLOW_CRAWL_DELAY_MS = 15_000;
const DEFAULT_CONCURRENCY = 8;
/** The queue rows looked at per batch slot: one per host, so duplicates and holds need spare rows. */
const QUEUE_OVERFETCH = 4;
/** A tick where more than this share (and at least OUTAGE_MIN) got no answer reports nothing. */
const OUTAGE_SHARE = 0.8;
const OUTAGE_MIN = 10;

export interface VerifyJobOptions {
  /** Locations to check this tick (distinct hosts). */
  limit: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** The server a host is on: its sites share one pace too (polite-get.ts). */
  serverOf?: (host: string) => Promise<string>;
  /** A server another run is asking: its pages stay in the queue, for a later tick. */
  busyServer?: (server: string) => boolean;
  /** How many other runs ask a server (polite-get.ts). */
  runsOn?: (server: string) => number;
  /** Waits between two requests to one host; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** The time by which turns at a site are kept (tests). */
  clock?: () => number;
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
  /** Not fetched: robots.txt disallows the page, or asks for a longer wait than a run can keep. */
  blockedByRobots: number;
  /** Not fetched: robots.txt answered with a server error. Counted in `noAnswer` too. */
  robotsUnreachable: number;
  /** Not fetched: the site refused one of our readers before (site-refusals.ts). */
  notAsked: number;
  /** Left in the queue: another run is asking their server. */
  serverBusy: number;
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
  let closed: ReturnType<typeof closedTo> = () => null;
  const getter = new PoliteGetter(opts.fetchImpl ?? fetch, {
    closed: (url) => closed(url),
    ...(opts.sleep ? { sleep: opts.sleep } : { slots: siteSlots }),
    ...(opts.clock ? { clock: opts.clock } : {}),
    ...(opts.serverOf ? { serverOf: opts.serverOf } : {}),
    ...(opts.busyServer ? { busyServer: opts.busyServer } : {}),
    ...(opts.runsOn ? { runsOn: opts.runsOn } : {}),
  });
  const summary: VerifyJobSummary = {
    queued: 0,
    checked: 0,
    held: 0,
    noAnswer: 0,
    outage: false,
    confirmed: 0,
    rejected: 0,
    unreadable: 0,
    blockedByRobots: 0,
    robotsUnreachable: 0,
    notAsked: 0,
    serverBusy: 0,
  };
  if (opts.limit <= 0) return summary;

  const queue = await verifyQueue(db, {
    limit: Math.min(opts.limit * QUEUE_OVERFETCH, 200),
    skipRenderHeld: true,
    reader: "worker",
    ...(opts.now ? { now: opts.now() } : {}),
  });
  summary.queued = queue.length;
  // One location per host: the next tick, a minute on, keeps the host's delay.
  const seen = new Set<string>();
  const { serverOf, busyServer } = opts;
  // All of the queue read, for those whose server another run is asking must not fill the tick.
  const most = busyServer ? queue.length : opts.limit;
  const candidates: VerifyQueueItem[] = [];
  const batch: VerifyQueueItem[] = [];
  const refused: VerifyQueueItem[] = [];
  for (const loc of queue) {
    if (loc.refused) {
      if (refused.length < opts.limit) refused.push(loc);
      continue;
    }
    if (candidates.length === most) continue;
    const host = hostOf(loc.url)?.replace(/^www\./, "") ?? null;
    if (host === null || seen.has(host)) continue;
    seen.add(host);
    candidates.push(loc);
  }
  // All looked up together, so that a slow answer costs the tick once.
  const busy = await Promise.all(
    candidates.map(async ({ url }) =>
      busyServer && serverOf ? busyServer(await serverOf(new URL(url).hostname)) : false,
    ),
  );
  for (const [i, loc] of candidates.entries()) {
    if (batch.length === opts.limit) break;
    if (busy[i]) summary.serverBusy++;
    else batch.push(loc);
  }
  if (batch.length === 0 && refused.length === 0) return summary;
  if (batch.length > 0)
    closed = closedTo(
      await loadSiteAnswers(
        db,
        batch.map((l) => l.government_id),
      ),
      "worker",
      opts.now?.() ?? new Date(),
    );

  /** One page, by the rules of its robots.txt; null when nothing answered. */
  const get = async (
    url: string,
    signal?: AbortSignal,
  ): Promise<FetchedPage | Extract<PoliteAnswer, { refused: unknown }> | "busy" | null> => {
    try {
      const got = await getter.get(url, {
        accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        timeoutMs: REQUEST_TIMEOUT_MS,
        signal,
      });
      if ("refused" in got) return got;
      if (got.refusedNow)
        await noteSiteAnswer(db, {
          url: got.refusedNow,
          reader: "worker",
          refused: true,
          at: (opts.now?.() ?? new Date()).toISOString(),
        });
      const { res } = got;
      const contentType = res.headers.get("content-type") ?? "";
      // A document (PDF, Word) is judged by its label, never read: do not pull it into memory.
      const body = /html|xml|text\/plain/i.test(contentType || "text/html")
        ? compactHtml(await readCapped(res), MAX_VERIFY_PAGE_CHARS)
        : ((await res.body?.cancel()) ?? "");
      // Cloudflare's own error page for a site whose origin is down (52x): not an answer of the
      // site's, and a platform incident must trip the outage guard, not record verdicts. An empty
      // body is robots.txt's 52x (polite-get.ts).
      if (
        res.status >= 520 &&
        res.status <= 530 &&
        (!body || /cloudflare/i.test(body.slice(0, 2000)))
      )
        return null;
      return {
        status: res.status,
        finalUrl: got.url,
        contentType,
        body,
        ...(got.said ? { robotsSaid: got.said } : {}),
        ...(got.notAsked ? { notAsked: got.notAsked } : {}),
      };
    } catch (err) {
      // This getter has no time budget: a redirect led to a server another run is asking.
      if (err instanceof OutOfTimeError) return "busy";
      return null;
    }
  };
  /** Whether a second request to this address may be made, and soon enough for this tick. */
  const quick = async (url: string): Promise<boolean> => {
    const robots = await getter.robotsFor(new URL(url).origin);
    return (
      robots.kind === "policy" &&
      robotsAllows(robots.policy, url) &&
      robots.policy.delayMs <= MAX_IN_TICK_WAIT_MS
    );
  };

  const homepages = new Map<string, ReturnType<typeof get>>();
  /** Whether an own-host page only served the homepage again (core isHomepageEcho). */
  const homeEcho = async (
    loc: VerifyQueueItem,
    page: FetchedPage,
  ): Promise<{ homeEcho?: boolean }> => {
    try {
      if (!loc.website_url || !/html|xml/i.test(page.contentType || "html")) return {};
      if (bare(loc.url) !== bare(loc.website_url)) return {};
      if (!(await quick(loc.url)) || !(await quick(loc.website_url))) return {};
      let pending = homepages.get(loc.website_url);
      if (!pending) homepages.set(loc.website_url, (pending = get(loc.website_url)));
      const home = await pending;
      if (!home || home === "busy" || "refused" in home || home.status !== 200 || isWall(home))
        return {};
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

  type Outcome = VerifyReport | "held" | "busy" | null;
  const miss = (
    loc: VerifyQueueItem,
    access: VerifyReport["access"],
    status = 0,
    finalUrl = loc.url,
  ): VerifyReport => ({
    locationId: loc.location_id,
    access,
    fetchedAt: (opts.now?.() ?? new Date()).toISOString(),
    status,
    finalUrl,
    contentType: null,
    body: "",
  });
  /** Locations whose site asks for a long Crawl-delay. */
  const slow = new Set<number>();
  const check = async (
    loc: VerifyQueueItem,
    signal: AbortSignal,
    started: number,
  ): Promise<Outcome> => {
    const fetchedAt = (opts.now?.() ?? new Date()).toISOString();
    const robots = await getter.robotsFor(new URL(loc.url).origin);
    if (robots.kind === "policy" && robots.policy.delayMs >= SLOW_CRAWL_DELAY_MS)
      slow.add(loc.location_id);
    const page = await get(loc.url, signal);
    if (signal.aborted || page === null) return null;
    if (page === "busy") return "busy";
    if ("refused" in page) {
      // Its server fails: no answer from the site, and nothing else may be read (RFC 9309).
      if (page.refused === "robots_unreachable") {
        summary.robotsUnreachable++;
        return null;
      }
      summary.blockedByRobots++;
      return miss(loc, "blocked_robots", 0, page.blockedUrl);
    }
    if (isWall(page))
      return {
        ...miss(loc, "blocked_waf", page.status, page.finalUrl),
        wallBody: page.robotsSaid?.body ?? page.body,
        ...(page.robotsSaid ? { wallRobotsStatus: page.robotsSaid.status } : {}),
        ...(page.notAsked ? { notAsked: true as const } : {}),
      };
    const extra: { homeEcho?: boolean } =
      page.status === 200
        ? {
            ...(Date.now() - started < LATE_MS ? await homeEcho(loc, page) : {}),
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
          const deadline = new Promise<Outcome>((r) => {
            timer = setTimeout(() => {
              cancel.abort();
              if (!slow.has(loc.location_id)) return r(null);
              summary.blockedByRobots++;
              r(miss(loc, "blocked_robots"));
            }, opts.deadlineMs ?? LOCATION_DEADLINE_MS);
          });
          try {
            results[i] = await Promise.race([check(loc, cancel.signal, Date.now()), deadline]);
          } finally {
            clearTimeout(timer);
            cancel.abort(); // anything of this location still in flight stops with it
          }
        } catch (err) {
          results[i] = err instanceof OutOfTimeError ? "busy" : null;
        }
      }
    },
  );
  await Promise.all(workers);

  const reports: VerifyReport[] = [];
  /** Not asked in the end, for a server in use: no answer of ours, nor an attempt. */
  let redirected = 0;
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
    } else if (r === "busy") {
      summary.serverBusy++;
      redirected++;
    } else if (r === null) {
      summary.noAnswer++;
      reports.push(miss(loc, "no_answer"));
    } else {
      reports.push(r);
    }
  }
  // Most of the tick got no answer: our network, not the sites. Spend nobody's tries. A robots.txt
  // server error is an answer: counted here, sites that stay broken would hold the queue for good.
  const asked = batch.length - summary.held - redirected;
  if (
    asked >= OUTAGE_MIN &&
    (summary.noAnswer - summary.robotsUnreachable) / asked > OUTAGE_SHARE
  ) {
    summary.outage = true;
    // A refusal is the site's own answer all the same: the next tick must not ask it again.
    for (const r of reports) {
      if (r.access !== "blocked_waf" || r.notAsked) continue;
      const met = { url: r.finalUrl, status: r.wallRobotsStatus ?? r.status, at: r.fetchedAt };
      const wallKey = isRefusalStatus(met.status)
        ? null
        : await keepRefusalPage(bucket, { ...met, body: r.wallBody ?? "" }).catch(() => null);
      await noteSiteAnswer(db, { ...met, reader: "worker", refused: true, wallKey });
    }
    return summary;
  }
  // Pages of a site that refused us: the same answer, without asking again.
  for (const loc of refused) reports.push({ ...miss(loc, "blocked_waf", 403), notAsked: true });
  summary.notAsked = refused.length;
  if (reports.length === 0) return summary;
  const done = await recordVerifications(db, bucket, reports, ESSENTIALS_VERIFY_VIA, opts.now);
  summary.checked = done.checked;
  summary.confirmed = done.confirmed;
  summary.rejected = done.rejected;
  summary.unreadable = done.unreadable;
  return summary;
}
