/**
 * The website verification job: claims pending `website_candidates`, fetches each URL once
 * (following redirects and one client-side redirect), saves the page to R2 as evidence,
 * assesses it (website-assess.ts) and records the verdict. An accepted candidate is the only
 * thing that sets `governments.website_url` (CLAUDE.md, the candidate rule).
 *
 * Runs from the api worker's cron and from POST /admin/websites/verify. Each run is bounded
 * (`limit` candidates, `concurrency` fetches at a time) so it fits one Worker invocation; the
 * backlog drains across runs. A run that dies leaves its rows in `checking`; the next run
 * returns rows claimed more than STALE_CLAIM_MS ago to `pending`.
 * @module
 */
import { isSiteRefusal } from "./bot-wall.js";
import { WEBSITE_VERIFY_FLOW } from "./flow-names.js";
import { MOVED_FLOW, movedHosts } from "./website-move-log.js";
import { HOSTED_PAGE_REF, PROBE_SOURCE } from "./address-probe.js";
import { WEBSITE_STATUSES, refreshNoneStatusStatement } from "./website-absence.js";
import {
  ACCEPT_SCORE,
  assessHomepage,
  isGeoBlockPage,
  clientRedirectTarget,
  carriesAds,
  atSiteRoot,
  civicLinkFor,
  contactLinkFor,
  countyMismatch,
  GENERATED_LOOKALIKE,
  hostNamesGovernment,
  LINKED_CIVIC,
  linkedCivicService,
  orgTitle,
  LISTING_DOUBTS,
  OTHER_OPERATOR_SITE,
  placeSiblingFor,
  siblingMismatch,
  stateMismatch,
  visibleText,
  isCountyHost,
  OWN_SITE,
  type Assessment,
  type CandidateVerdict,
  type CheckVerdict,
  type FetchedPage,
  type GovernmentIdentity,
} from "./website-assess.js";
import { CISA_SOURCE, isVendorOriginHost, websiteHostRank, websiteRank } from "./cisa-dotgov.js";
import {
  OutOfTimeError,
  PoliteGetter,
  siteSlots,
  type PoliteOptions,
  type RobotsRefusal,
} from "./polite-get.js";
import {
  REFUSAL_RETRY_DAYS,
  isRefusalReason,
  NOT_ASKED,
  REFUSED_WORKER,
  closedTo,
  hostSql,
  loadSiteAnswers,
  refusedReasonsSql,
  type SiteAnswers,
  type SiteRefusal,
  QUEUE_PAGE,
  noteSiteAnswer,
  isRefusalStatus,
  refusalFilter,
} from "./site-refusals.js";
import { isOnGov, LOST_ADDRESS, LOST_TRACE, lostAddressTraces } from "./lost-address.js";
import { EXTERNAL_WEEKLY_RETRY_DAYS, type EXTERNAL_WEEKLY_SCOPE } from "./external-weekly.js";

export { WEBSITE_VERIFY_FLOW };
export const MAX_VERIFY_BATCH = 50;
export const STALE_CLAIM_MS = 15 * 60 * 1000;

/**
 * Maintenance: how long a verdict stands before the job re-checks it (when the pending queue
 * is empty and the caller asks for re-checks). Sites move and domains lapse; dead or blocked
 * ones are retried sooner because those failures are often temporary.
 */
export const RECHECK_AFTER_DAYS: Readonly<Record<"accepted" | "rejected" | "retry", number>> = {
  accepted: 90,
  rejected: 180,
  retry: 30, // unreachable and inconclusive
};

/**
 * The reason on a registered .gov turned down because it is a department's or an archive's
 * (garvincountysheriff.gov), written when they were cleared out. Never re-checked: the page names
 * the government and is on a .gov, so its content alone would be accepted (100 of 208 on
 * 2026-12-22).
 */
export const DEPARTMENT_DOMAIN = "department_domain";

/**
 * A research candidate whose site we cannot load (user decision 2026-10-14, docs/decisions.md):
 * research marks a proposal `unloadable` when two sources off the site and a page of the site in a
 * search index name it as this government's; the stored marker is this suffix on its source_ref.
 */
export const UNLOADABLE_REF = "#unloadable";
/**
 * Reason prefix of a verdict an audit set (rejectCandidates): a person or a stronger model read
 * the page and found it is not this government's website. No check overturns it: it is never
 * claimed again, and a new candidate on the same site is rejected with it.
 */
export const AUDIT_PREFIX = "audit:";
/**
 * Second reason of a host-only audit (rejectCandidates' hostOnly) and of its copies: it condemns
 * only the exact host it read, `www.` included, not every spelling of the site. For a host whose
 * www. and bare names serve different sites: Shortsville NY's www. served a bakery while the bare
 * host was the village's site (2026-12-05). Without it an audit condemns every spelling (siteKey),
 * as a hijacked domain serves the same page at all of them.
 */
export const AUDIT_HOST_ONLY = "audit_scope:host";

/** Whether a candidate's reasons carry a host-only audit (AUDIT_HOST_ONLY). */
function isHostOnlyAudit(reasons: string | null): boolean {
  return (reasons ?? "").includes(`"${AUDIT_HOST_ONLY}"`);
}

/**
 * Keys under which an audit-rejected site condemns other candidates of its government: every
 * spelling (siteKey), or for a host-only audit only its exact host (exactSiteKey, `=`-marked so
 * the two never collide). A candidate is condemned when any of auditLookupKeys is in the set.
 */
function auditKey(govId: string, url: string, hostOnly: boolean): string {
  return hostOnly ? `${govId} =${exactSiteKey(url)}` : `${govId} ${siteKey(url)}`;
}
function auditLookupKeys(govId: string, url: string): [string, string] {
  return [auditKey(govId, url, false), auditKey(govId, url, true)];
}
/** Reason prefix of a page robots.txt kept us from reading (`robots:disallowed`, ...). */
export const ROBOTS_NO = "robots:";
/** Reason of a row the run had no time left for (RUN_BUDGET_MS): given back, never stored. */
const OUT_OF_TIME = "out_of_time";
/**
 * A government's website that robots.txt closes to us is kept as it stands, with the date we last
 * read it, and asked again after this many days.
 */
export const ROBOTS_RETRY_DAYS = 30;

/** The reason an unloadable site is accepted on: evidence only, re-checked more often. */
export const UNLOADABLE_REASON = "research_unreachable_confirmed";
export const UNLOADABLE_RECHECK_DAYS = 30;
/** The external checker must have tried and got no answer within this many days. */
export const UNLOADABLE_EXTERNAL_DAYS = 60;

/** Failures that say the site exists but did not answer: timeout, refused/reset, TLS, Cloudflare 52x. */
const CONNECTION_LEVEL_RE = /^(?:network:(?:timeout|connection|tls|proxy_error)|http_52[0-7])$/;
export const isConnectionLevel = (reason: string | undefined): boolean =>
  CONNECTION_LEVEL_RE.test(reason ?? "");

/**
 * Failures that often clear on their own: no answer in time, a refused or reset connection, a
 * proxy hiccup. A DNS miss, a TLS fault, a 404 and a Cloudflare 52x are not here: they held a day
 * later in the 2026-12-15 re-check, while 7 of 32 sites lost to a single timeout came back.
 */
const TRANSIENT_FAILURE_RE = /^network:(?:timeout|connection|proxy_error)$/;
export const isTransientFailure = (reason: string | undefined): boolean =>
  TRANSIENT_FAILURE_RE.test(reason ?? "");
/** failure_reason of the flow_runs row that records a website kept through its first transient failure. */
export const DEFERRED_FAILURE = "kept:retry_unreachable";
/**
 * A website is withdrawn for a transient failure only when an earlier one was logged at least
 * RETRY_GAP_MS ago (and within RETRY_WINDOW_MS, so a failure last month does not count).
 */
export const RETRY_GAP_MS = 6 * 60 * 60 * 1000;
export const RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A check that confirmed nothing leaves `verified_at` as it was: that date is public
 * (website_last_verified, the town page), so it only ever says when a check last confirmed the
 * website. When to try again is this mark in the reasons, `retry_after:<ISO time>`; the next check
 * that decides writes its own reasons over it.
 */
export const RETRY_AFTER = "retry_after:";
/** A website kept because another path verified it is tried again, by that path, after this long. */
export const KEPT_RETRY_DAYS = 3;
/** SQL: the row waits for no retry, or its time has come. Takes the current ISO time as `now`. */
const retryIsDue = (reasons: string, now: string): string =>
  `(INSTR(COALESCE(${reasons}, ''), '"${RETRY_AFTER}') = 0
    OR SUBSTR(${reasons}, INSTR(${reasons}, '"${RETRY_AFTER}') + ${RETRY_AFTER.length + 1}, 24) <= ${now})`;

const FETCH_TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 2_000_000;

export interface VerifyOptions {
  /** Candidates to check this run (capped at MAX_VERIFY_BATCH). */
  limit: number;
  /** Re-check these candidate ids whatever their verdict, instead of claiming pending ones. */
  candidateIds?: readonly number[];
  /** `candidateIds` came from a job, not a person: the day's cap on withdrawals holds (heldWithdrawals). */
  scheduled?: boolean;
  /** When fewer than `limit` are pending, top the batch up with verdicts due a re-check. */
  recheckStale?: boolean;
  /**
   * Look for pending candidates the cheap way (`QUICK_PENDING_SQL`), which misses a government without
   * a `government_websites` row. For the cron, which looks the complete way every tenth minute.
   */
  quickClaim?: boolean;
  /** Simultaneous fetches. Workers allow 6 open connections per invocation. */
  concurrency?: number;
  fetchImpl?: typeof fetch;
  /** Waits between two requests to one site; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** The server a host is on: its sites share one pace too (polite-get.ts). */
  serverOf?: (host: string) => Promise<string>;
  /** A server another run is asking: its candidates are given back, for a later run. */
  busyServer?: (server: string) => boolean;
  /** How many other runs ask a server (polite-get.ts). */
  runsOn?: (server: string) => number;
  /** The polite getter's clock and budget, for tests. */
  polite?: Partial<PoliteOptions>;
  now?: () => Date;
}

/**
 * A run starts no request later than this: results are written at its end, inside the claim's
 * STALE_CLAIM_MS and the cron's 15 minutes. Sites with a long Crawl-delay can use it up.
 */
export const RUN_BUDGET_MS = 8 * 60 * 1000;

/** The getter every page of this job is read through (robots.txt first, polite-get.ts). */
export function websiteGetter(
  fetchFn: typeof fetch,
  opts: Partial<PoliteOptions> = {},
): PoliteGetter {
  return new PoliteGetter(fetchFn, opts);
}

export interface VerifySummary {
  checked: number;
  verdicts: Partial<Record<CandidateVerdict, number>>;
  /** Governments whose website_url this run set (newly found or updated). */
  websitesFound: number;
  /** Governments whose website this run withdrew (its accepted candidate failed a re-check). */
  websitesWithdrawn: number;
  /** Of those, websites another accepted candidate of the government took over. */
  websitesPromoted: number;
  /** Alternates accepted under older rules, sent back to be checked instead of promoted. */
  alternatesRechecked: number;
  reclaimed: number;
  /** Of `checked`, how many were scheduled re-checks of an earlier verdict. */
  rechecked: number;
  /** Websites kept although this check failed: it went another way than the one that verified them. */
  kept: number;
  /** Websites kept because the day's cap on withdrawals was spent; they wait for a person. */
  held: number;
  /** External fetches that got no HTTP answer, logged as `no_answer`. */
  noAnswer: number;
  /** Pages robots.txt did not let us read, never fetched: logged as `blocked_by_robots`. */
  blockedByRobots: number;
  /** Rows given back unchecked: the run's time was up (RUN_BUDGET_MS), or their server in use. */
  outOfTime: number;
  /** Not asked: the site's last answer to one of our readers was a refusal (site-refusals.ts). */
  notAsked: number;
  /** Their candidate ids, when there are any. */
  notAskedIds?: number[];
}

interface ClaimedCandidate {
  id: number;
  government_id: string;
  url: string;
  source: string;
  /** Evidence from the previous check, if any: an unchanged page is not stored again. */
  evidence_r2_key: string | null;
  /** Where the previous check landed: a re-check of a government's website fetches this. */
  final_url: string | null;
  /** The previous check's reasons (JSON): says how it was fetched (`via:<method>`). */
  reasons: string | null;
  /** `snapshot:<id>` (+ UNLOADABLE_REF when research vouched for a site we cannot load). */
  source_ref: string | null;
  /** What this row said before it was claimed; absent on a row never decided. */
  was?: { verdict: string; verified_at: string | null };
}

export interface GovernmentRow extends GovernmentIdentity {
  id: string;
  county_name?: string | null;
  website_candidate_id: number | null;
  /** The current website's URL, to rank a rival against. */
  website_url?: string | null;
}

export interface CheckResult {
  /** How the page was fetched (`via:` reason). */
  via: FetchMethod;
  candidate: ClaimedCandidate;
  page: FetchedPage;
  assessment: Assessment;
  evidenceKey: string | null;
}

/** Census WEB_ADDRESS values are hand-typed: add a scheme, trim, reject what isn't a URL. */
export function normalizeCandidateUrl(raw: string): string | null {
  const t = raw.trim();
  if (t === "" || /\s/.test(t)) return null;
  const withScheme = /^https?:\/\//i.test(t) ? t : `http://${t}`;
  try {
    const u = new URL(withScheme);
    if (!u.hostname.includes(".")) return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/** Query parameters that only track how a visitor arrived; never part of a site's address. */
const TRACKING_PARAM_RE = /^(?:utm_[a-z_]+|fbclid|gclid|msclkid|mc_[a-z]+|doing_wp_cron)$/i;

/**
 * Where a page lives, as opposed to where a bot wall parked us: a SiteGround captcha
 * (`/.well-known/sgcaptcha/?r=/path`) or a `/recaptcha/?next=/path` gate becomes the page it
 * guards, a Cloudflare `/cdn-cgi/` path the site root, and tracking parameters are dropped.
 * Without this, 549 governments carried a captcha URL as their website (2026-10-13).
 */
export function cleanLandingUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw;
  }
  // A malformed redirect (`Location: https://https//townoflake.wi.gov/`) parses as the host
  // "https" with the real host in the path. Two found websites carried one (Nov 2026), one of
  // them a lapsed county domain bounced to an article elsewhere: read it as the host it names.
  if ((u.hostname === "https" || u.hostname === "http") && u.pathname.startsWith("//")) {
    try {
      u = new URL(`${u.protocol}${u.pathname}${u.search}`);
    } catch {
      return raw;
    }
  }
  const back = (param: string) => {
    const t = u.searchParams.get(param);
    return t && t.startsWith("/") && !t.startsWith("//") ? t : "/";
  };
  let path: string | null = null;
  if (u.pathname.startsWith("/.well-known/sgcaptcha")) path = back("r");
  else if (/^\/recaptcha\/?$/.test(u.pathname)) path = back("next");
  else if (u.pathname.startsWith("/cdn-cgi/")) path = "/";
  if (path !== null) {
    try {
      u = new URL(path, u.origin);
    } catch {
      u = new URL("/", u.origin);
    }
  }
  for (const k of [...u.searchParams.keys()])
    if (TRACKING_PARAM_RE.test(k)) u.searchParams.delete(k);
  u.hash = "";
  return u.toString().replace(/\?$/, "");
}

/** Host without `www.`, lower case; null for a malformed URL. */
function bareHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The URL's hostname, lowercased, `www.` kept (a host-only audit, AUDIT_HOST_ONLY). */
function exactHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Whether a fetch stayed on the candidate's site: the same host, `www.` aside, or one a
 * subdomain of the other (`ci.creswell.or.us` and `creswell.or.us`).
 */
export function staysOnSite(candidateUrl: string, finalUrl: string): boolean {
  const a = bareHost(candidateUrl);
  const b = bareHost(finalUrl);
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function networkErrorKind(err: unknown): string {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  if (/timeout|timed out|abort/i.test(msg)) return "timeout";
  if (/dns|resolve|not known|ENOTFOUND|name.*not.*found/i.test(msg)) return "dns";
  if (/tls|ssl|certificate|handshake/i.test(msg)) return "tls";
  return "connection";
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total >= MAX_BODY_BYTES) {
      await reader.cancel();
      break;
    }
  }
  const all = new Uint8Array(Math.min(total, MAX_BODY_BYTES));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, all.byteLength - off);
    all.set(c.subarray(0, take), off);
    off += take;
    if (off >= all.byteLength) break;
  }
  return new TextDecoder().decode(all);
}

/**
 * One GET through the polite getter: robots.txt first, on every redirect hop. Never throws:
 * failures come back as a null status, and a page robots.txt closes to us as `robots`.
 */
export async function fetchPage(getter: PoliteGetter, url: string): Promise<FetchedPage> {
  const none = { status: null, finalUrl: url, contentType: null, body: null };
  try {
    const got = await getter.get(url, {
      accept: "text/html,application/xhtml+xml,*/*;q=0.8",
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    if ("refused" in got)
      return {
        ...none,
        robots: {
          reason: got.refused,
          blockedUrl: got.blockedUrl,
          ...(got.status === undefined ? {} : { status: got.status }),
        },
      };
    return {
      status: got.res.status,
      finalUrl: cleanLandingUrl(got.url),
      contentType: got.res.headers.get("content-type"),
      body: await readCapped(got.res),
      ...(got.notAsked ? { notAsked: got.notAsked } : {}),
      ...(got.refusedNow ? { refusedNow: got.refusedNow } : {}),
    };
  } catch (err) {
    if (err instanceof OutOfTimeError) return { ...none, outOfTime: true };
    return { ...none, networkError: networkErrorKind(err) };
  }
}

/**
 * Public DNS for a hostname, via Cloudflare's DNS-over-HTTPS API. A Worker's fetch() reports
 * a hostname that does not resolve as HTTP 530 (error 1016), and the same status for a live
 * Cloudflare-proxied site its internal routing cannot reach (see sitemap-scan.ts); public DNS
 * tells the two apart.
 */
export async function publicDns(
  fetchFn: typeof fetch,
  hostname: string,
): Promise<"resolves" | "no_record" | "unknown"> {
  try {
    const res = await fetchFn(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=A`,
      { headers: { Accept: "application/dns-json" }, signal: AbortSignal.timeout(5_000) },
    );
    if (!res.ok) return "unknown";
    const body: { Status?: number; Answer?: unknown[] } = await res.json();
    if (body.Status === 0 && (body.Answer?.length ?? 0) > 0) return "resolves";
    // NXDOMAIN (3), a dead delegation (SERVFAIL, 2: "no reachable authority") or a name with
    // no address (NOERROR without answers, e.g. a .gov apex that only serves mail): nothing
    // to fetch at this host.
    if (body.Status === 3 || body.Status === 2 || body.Status === 0) return "no_record";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/** Turns a Workers 530 into what it means: a dead hostname, or a live site we can't route to. */
async function explain530(fetchFn: typeof fetch, page: FetchedPage): Promise<FetchedPage> {
  if (page.status !== 530) return page;
  let host = "";
  try {
    host = new URL(page.finalUrl).hostname;
  } catch {
    return page;
  }
  const dns = await publicDns(fetchFn, host);
  if (dns === "resolves") return { ...page, status: null, body: null, networkError: "cf_routing" };
  if (dns === "no_record") return { ...page, status: null, body: null, networkError: "dns" };
  return page;
}

/** The same address with `www.` added to its host, or taken off it. */
function wwwTwin(u: URL): string {
  const twin = new URL(u);
  twin.hostname = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
  return twin.toString();
}

/**
 * The alternates worth trying after a failure, in order: the `www.` twin when the name does not
 * resolve; on a TLS or connection failure (or an origin certificate error) the other scheme,
 * then the `www.` twin (lexingtonva.gov redirects to itself forever, www.lexingtonva.gov is the
 * city's site). A timeout tries the other scheme only: the twin is usually the same slow server.
 */
function alternateUrls(url: string, page: FetchedPage, wwwTwinToo: boolean): string[] {
  const tlsStatus = page.status === 525 || page.status === 526;
  if (page.status !== null && !tlsStatus) return [];
  if (page.networkError === "cf_routing") return [];
  try {
    const u = new URL(url);
    const twin = wwwTwin(u);
    if (page.networkError === "dns") return [twin];
    u.protocol = u.protocol === "http:" ? "https:" : "http:";
    return page.networkError === "timeout" || !wwwTwinToo ? [u.toString()] : [u.toString(), twin];
  } catch {
    return [];
  }
}

/**
 * Candidate sources whose URL a person or research agent confirmed on the web, with evidence
 * stored in the research snapshot (website-research.ts).
 */
export const RESEARCH_SOURCES: readonly string[] = ["ai", "manual"];

/** Reason prefix: the page is another county's government of the same name (countyMismatch). */
export const COUNTY_MISMATCH = "county_mismatch:";
/** Reason prefix: the page is a same-named government of another kind in this county. */
export const SIBLING_MISMATCH = "sibling_mismatch:";
/** Reason prefix: the page is a same-named government of another state (stateMismatch). */
export const STATE_MISMATCH = "state_mismatch:";

/** Inconclusive reasons research cannot settle: the page itself says it is something else. */
const PAGE_CONTRADICTS = (r: string) =>
  r === "non_government_title" ||
  r === OTHER_OPERATOR_SITE ||
  r === "empty_page" ||
  r === GENERATED_LOOKALIKE ||
  r.startsWith("not_html:") ||
  r.startsWith(COUNTY_MISMATCH) ||
  r.startsWith(SIBLING_MISMATCH) ||
  r.startsWith(STATE_MISMATCH);

/**
 * Sources that name a URL for a government after looking: research (ai, manual) and a state
 * directory's listing (directory.ts), with the reason each acceptance records.
 */
const LISTED_BY: Readonly<Record<string, string>> = {
  ...Object.fromEntries(RESEARCH_SOURCES.map((s) => [s, "research_confirmed"])),
  directory: "directory_listed",
};

/**
 * Reason prefix for a fetch that ended on another site than the candidate's. A directory or a
 * researcher vouches for its URL, not for wherever that URL now redirects (a lapsed domain
 * bounced to a domain marketplace, a town's old domain to the chamber of commerce), so a blocked
 * page there is not accepted on their word. A CISA .gov is exempt: only its government controls
 * where it points.
 */
export const OFF_SITE = "off_site:";

/** Sources with a rule of their own (acceptOnSource); the others take the page's verdict. */
export const OWN_RULE_SOURCES: readonly string[] = [CISA_SOURCE, ...Object.keys(LISTED_BY)];

/**
 * What a candidate's source proves when the page alone is inconclusive. Never overrides a
 * rejection or a dead site.
 *
 * - `registry_owner`: a .gov domain is issued only to a verified U.S. government, and the CISA
 *   matcher (cisa-dotgov.ts) proposes one only when its registered organization is exactly this
 *   government. When its server answers but blocks automated visitors (WAF 403, challenge,
 *   503), ownership is proven and the block says the site is live.
 * - `research_confirmed` / `directory_listed`: a researcher found this URL for this government
 *   and cited an independent source, or the state's directory of its governments lists it. Accepted when the site blocks us or our wording rules cannot find the
 *   name (`indy.gov`, `nashville.gov`), not when the page contradicts it (a library's title,
 *   an empty page, a file).
 */
export function acceptOnSource(source: string, a: Assessment): Assessment {
  if (a.verdict !== "inconclusive") return a;
  if (a.reasons.some((r) => r.startsWith(OFF_SITE))) return a;
  // Never read because robots.txt says so: no source's word stands in for the page.
  if (a.reasons.some((r) => r.startsWith(ROBOTS_NO))) return a;
  const blocked = a.reasons[0]?.startsWith("blocked:") ?? false;
  // A page whose title names another government and which never says this one's name anywhere
  // (a county homepage, Schoharie County's notice for seven towns, Fulton County OH's for Dover
  // Township) is not this government's site, whoever listed it. County pages devoted to a
  // township say its name in the text (text_name) and are not caught.
  const nobodys =
    a.reasons.includes("name_not_found") &&
    a.reasons.includes("title_names_other_government") &&
    !a.reasons.includes("text_name");
  // A directory listed the URL once; a page with no government evidence that reads as a
  // festival, tourism or community site, has no municipal-service word, or names another
  // operator as its owner or only contact, is not the government's today (LISTING_DOUBTS in
  // website-assess.ts). Research cites a source checked
  // when it was proposed and keeps its own rule.
  const outlived = source === "directory" && a.reasons.some((r) => LISTING_DOUBTS.includes(r));
  // A state directory listed the URL for a town; the page is a county's own (its title names the
  // county) on the county's host: a tax-information page, the county homepage (Hackett and
  // Bergen WI, 2026-12-15). The listing does not make it the town's website.
  const host = /^host:(.+)$/.exec(a.reasons.find((r) => r.startsWith("host:")) ?? "")?.[1];
  const countysOwn =
    source === "directory" &&
    a.reasons.includes("title_names_other_government") &&
    host !== undefined &&
    isCountyHost(host);
  let reason: string | null = null;
  if (source === CISA_SOURCE && blocked) reason = "registry_owner";
  else if (
    LISTED_BY[source] &&
    !nobodys &&
    !outlived &&
    !countysOwn &&
    (blocked || !a.reasons.some(PAGE_CONTRADICTS))
  )
    reason = LISTED_BY[source] ?? null;
  if (!reason) return a;
  return {
    ...a,
    verdict: "accepted",
    score: Math.max(a.score, ACCEPT_SCORE),
    reasons: [reason, ...a.reasons],
  };
}

/** The refusals met at an address whose page is not kept: written down all the same. */
const refusalsMet = (p: FetchedPage): Pick<FetchedPage, "refusedNow" | "refusedToo"> => ({
  ...(p.refusedNow ? { refusedNow: p.refusedNow } : {}),
  ...(p.refusedToo ? { refusedToo: p.refusedToo } : {}),
  ...(!p.notAsked &&
  p.status !== null &&
  isSiteRefusal({ status: p.status, contentType: p.contentType, body: p.body ?? "" })
    ? { refusedToo: { url: p.finalUrl, status: p.status } }
    : {}),
});

/**
 * Fetches a candidate: the listed URL, up to two alternates after a failure (alternateUrls), one
 * client redirect. At most five subrequests (page, DNS check, alternates, redirect hop), and one
 * more for an address with a path (markSoft404); robots.txt of each origin comes on top. Where
 * robots.txt closes the page, that is the answer: no other spelling is tried to get around it.
 *
 * `wwwTwin: false` keeps to the candidate's own host after a connection failure: a re-check of a
 * government's current website (an outage must stay a transient failure, not become the twin's
 * parked page or 404), and a government whose www and bare hosts serve different sites
 * (AUDIT_HOST_ONLY).
 */
export async function fetchCandidate(
  getter: PoliteGetter,
  url: string,
  opts: { wwwTwin?: boolean } = {},
): Promise<FetchedPage> {
  let page = await explain530(getter.rawFetch, await fetchPage(getter, url));
  if (page.robots || page.outOfTime) return page;
  const unresolved = page.networkError === "dns";
  for (const [i, alt] of alternateUrls(url, page, opts.wwwTwin ?? true).entries()) {
    const second = await fetchPage(getter, alt);
    if (second.outOfTime) return second;
    // The listed address under another scheme or spelling: its robots.txt speaks for the site. The
    // www twin's of a host that failed to connect says nothing about that host.
    if (second.robots && (i === 0 || unresolved)) return second;
    // The www twin of a host that failed to connect counts only when it serves a page: its error
    // says nothing about the listed address.
    const limit = i > 0 && !unresolved ? 400 : 500;
    if (second.status !== null && second.status !== 530 && second.status < limit) {
      page = i > 0 && !unresolved ? { ...second, twinFor: page } : second;
      break;
    }
    page = { ...page, ...refusalsMet(second) };
  }
  if (page.status !== null && page.status < 400 && page.body) {
    const target = clientRedirectTarget(page.body, page.finalUrl);
    if (target && target !== page.finalUrl) {
      const hop = await fetchPage(getter, target);
      // The page only points on to one we may not read: nothing here says whose site it is.
      if (hop.robots || hop.outOfTime || hop.notAsked) return hop;
      if (hop.status !== null && hop.status < 400)
        page = page.twinFor ? { ...hop, twinFor: page.twinFor } : hop;
      else page = { ...page, ...refusalsMet(hop) };
    }
    page = await markSoft404(getter, page);
  }
  return page;
}

/** An assessment without its trailing `via:` reason (followCivicLink works on the page's own). */
function stripVia(a: Assessment): Assessment {
  return a.reasons.at(-1)?.startsWith("via:") ? { ...a, reasons: a.reasons.slice(0, -1) } : a;
}

/**
 * A directory listing held back only by a listing doubt (LISTING_DOUBTS)
 * gets one more look: the homepage's one same-site Government / City Hall / Residents / Council /
 * Departments link (civicLinkFor), or failing that its "Contact" link (contactLinkFor), fetched
 * when robots.txt allows it. When that page reads as the
 * government's own section (linkedCivicService), the doubt is cleared and the reasons carry
 * `linked_civic:<path>`; otherwise the reasons say why not. At most two subrequests.
 */
export async function followCivicLink(
  getter: PoliteGetter,
  gov: GovernmentIdentity,
  page: FetchedPage,
  a: Assessment,
): Promise<{ assessment: Assessment; linked: FetchedPage | null }> {
  const unchanged = { assessment: a, linked: null };
  if (a.verdict !== "inconclusive" || !page.body) return unchanged;
  if (!a.reasons.some((r) => LISTING_DOUBTS.includes(r))) return unchanged;
  // Only when the doubt is all that holds the listing back (not another government's title,
  // a non-government title or an off-site landing): otherwise the follow can change nothing.
  const cleared = { ...a, reasons: a.reasons.filter((r) => !LISTING_DOUBTS.includes(r)) };
  if (acceptOnSource("directory", cleared).verdict !== "accepted") return unchanged;
  const civic = civicLinkFor(page.body, page.finalUrl);
  // A contact page can clear only on an office address, which a page off its host's root cannot
  // claim (atSiteRoot): no fallback there.
  // Nor on an organisation's homepage (a cemetery association's contact page lists its clerk@).
  const link =
    civic ??
    (atSiteRoot(page.finalUrl) && !orgTitle(a.title ?? "")
      ? contactLinkFor(page.body, page.finalUrl)
      : null);
  if (!link) return unchanged;
  if (carriesAds(page.body, page.finalUrl))
    return { assessment: { ...a, reasons: [...a.reasons, "linked_ads"] }, linked: null };
  const target = new URL(link);
  const note = (reason: string, linked: FetchedPage | null = null) => ({
    assessment: { ...a, reasons: [...a.reasons, reason] },
    linked,
  });
  const linked = await fetchPage(getter, link);
  if (linked.outOfTime) return { assessment: a, linked };
  if (linked.robots) return note("linked_robots");
  if (linked.status === null || linked.status >= 400 || !linked.body)
    return note("linked_unreachable");
  if (!staysOnSite(page.finalUrl, linked.finalUrl)) return note("linked_off_site");
  if (carriesAds(linked.body, linked.finalUrl)) return note("linked_ads", linked);
  const judged = linkedCivicService(gov, linked.body, linked.finalUrl, {
    homeUrl: page.finalUrl,
    homeTitle: a.title,
    contactPage: civic === null,
  });
  if (!judged.cleared) return note(judged.reason, linked);
  return {
    assessment: { ...cleared, reasons: [...cleared.reasons, `${LINKED_CIVIC}${target.pathname}`] },
    linked,
  };
}

/** Statuses a working homepage has been seen sent with (Norwood NY 500, Yuma County CO 404). */
const ERROR_HOMEPAGE_STATUSES: readonly number[] = [404, 500];
/** Reason prefix of a homepage accepted despite its error status (readErrorHomepage). */
const ERROR_HOMEPAGE = "error_homepage:";

/**
 * A site's homepage that arrives whole but with an error status: a broken plugin or template sets
 * the status while every visitor sees the government's page. Accepted only when the page at the
 * site's root would be accepted with a 200 on its own words, its title names the government, and a
 * same-site government or contact page it links to (robots.txt allowing) loads and names the
 * government too, so a site really gone or a stale error template stays unreachable. At most two
 * subrequests, only for such a page. The reasons carry `error_homepage:<status>`.
 */
export async function readErrorHomepage(
  getter: PoliteGetter,
  gov: GovernmentIdentity,
  page: FetchedPage,
  a: Assessment,
): Promise<{ assessment: Assessment; linked: FetchedPage | null }> {
  const unchanged = { assessment: a, linked: null };
  if (page.status === null || !ERROR_HOMEPAGE_STATUSES.includes(page.status) || !page.body)
    return unchanged;
  if (a.reasons[0] !== `http_${page.status}` || !atSiteRoot(page.finalUrl)) return unchanged;
  const read = assessHomepage(gov, { ...page, status: 200 });
  if (read.verdict !== "accepted") return unchanged;
  if (!read.reasons.some((r) => r === "title_phrase" || r === "title_name")) return unchanged;
  const link = civicLinkFor(page.body, page.finalUrl) ?? contactLinkFor(page.body, page.finalUrl);
  if (!link) return unchanged;
  const target = new URL(link);
  const linked = await fetchPage(getter, link);
  if (linked.outOfTime) return { assessment: a, linked };
  if (!linked.body || !staysOnSite(page.finalUrl, linked.finalUrl)) return unchanged;
  const inner = assessHomepage(gov, { ...linked, status: 200 });
  // A site whose every page is sent with a 500 (Norwood NY's WordPress) still shows each page's
  // own title; an error template shows the same one everywhere. A 404 inside is a missing page.
  const ownPage =
    linked.status === 200 ||
    (linked.status === 500 && page.status === 500 && inner.title !== read.title);
  if (!ownPage) return unchanged;
  const named = inner.reasons.some((r) =>
    ["title_phrase", "title_name", "text_phrase", "text_name"].includes(r),
  );
  if (inner.verdict === "rejected" || inner.verdict === "unreachable" || !named) return unchanged;
  const reasons = [
    ...read.reasons,
    `${ERROR_HOMEPAGE}${page.status}`,
    `linked_page:${target.pathname}`,
  ];
  return { assessment: { ...read, reasons }, linked };
}

const titleOf = (html: string) => /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? "";

/**
 * A page under a path that is not the site's root is checked against a sibling address that
 * cannot exist: a site that answers it with the same page (same title, length within 3%) serves
 * one shell for every address (carrollcountyohio.us answers /townships/zz… as it answers
 * /townships/harrisontownship.html), so the address is no page of its own. One more subrequest,
 * only for addresses with a path.
 */
const INDEX_FILE_RE = /^(?:index|default|home)(?:\.(?:html?|php|aspx?|jsp|cfm))?$/i;

async function markSoft404(getter: PoliteGetter, page: FetchedPage): Promise<FetchedPage> {
  let u: URL;
  try {
    u = new URL(page.finalUrl);
  } catch {
    return page;
  }
  const segs = u.pathname.split("/").filter(Boolean);
  // /Default.asp, /index.php?lang=en: the root page under its file name. A CMS that answers any
  // address with its homepage (monroevilleal.gov, logancountyil.gov) makes that homepage no less
  // the site's own.
  if (segs.length === 1 && INDEX_FILE_RE.test(segs[0] ?? "")) return page;
  if (segs.length === 0 || !page.body) return page;
  u.pathname = nonsenseSiblingPath(u.pathname, segs);
  u.search = "";
  const sibling = await fetchPage(getter, u.toString());
  if (sibling.outOfTime) return sibling;
  if (sibling.status === null || sibling.status >= 400 || !sibling.body) return page;
  const a = page.body.length;
  const b = sibling.body.length;
  const sameLength = Math.abs(a - b) / Math.max(a, b, 1) <= 0.03;
  if (sameLength && titleOf(page.body) === titleOf(sibling.body)) return { ...page, soft404: true };
  return page;
}

/**
 * The address of a page that cannot exist next to this one. Sites that route by a numeric id
 * (CivicPlus: fultoncountyoh.com/1921/German) answer /1921/<anything> with the same page, so
 * there the id changes and the slug stays; elsewhere the last segment is replaced.
 */
export function nonsenseSiblingPath(pathname: string, segs: string[]): string {
  const idAt = segs.findIndex((seg, i) => i < segs.length - 1 && /^\d+$/.test(seg));
  if (idAt >= 0) {
    return `/${segs.map((seg, i) => (i === idAt ? "99999999" : seg)).join("/")}${
      pathname.endsWith("/") ? "/" : ""
    }`;
  }
  const last = segs[segs.length - 1]!;
  const ext = /\.[a-z0-9]{2,5}$/i.exec(last)?.[0] ?? "";
  return `/${[...segs.slice(0, -1), `zz-no-such-page-${siteKeyHash(last)}${ext}`].join("/")}${
    pathname.endsWith("/") && !ext ? "/" : ""
  }`;
}

/** A short stable token from a path segment, so a retry asks for the same sibling. */
function siteKeyHash(s: string): string {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/**
 * The URL we stand behind for an accepted candidate: where the page actually lives. Repeated
 * slashes in the path collapse: rogersar.gov redirects to `https://www.rogersar.gov//`, and 12
 * found websites carried such a URL (Nov 2026) though the single-slash address serves the same
 * page.
 */
export function websiteUrlFor(
  page: FetchedPage,
  candidate?: { url: string; gov: GovernmentIdentity },
): string {
  const own = candidate === undefined ? null : ownDomainBehindOrigin(page.finalUrl, candidate);
  try {
    const u = new URL(own ?? page.finalUrl);
    u.hash = "";
    u.pathname = u.pathname.replace(/\/{2,}/g, "/");
    return u.toString();
  } catch {
    return page.finalUrl;
  }
}

/**
 * The government's own domain in front of a hosting vendor's origin: greenecountytngov.com
 * redirects to bisgreengovprd.wpenginepowered.com, and the address the county publishes is the
 * first. Only a candidate host that carries the government's name and no department word
 * (websiteHostRank 2): a forwarding domain, a shortener or another body's host keeps the landing.
 * The candidate's scheme and host (the address that answered, http when the source gave none),
 * with the landing's path and query: a stale deep path the redirect left behind is not kept.
 * On wixsite.com the first path segment is the site's name at Wix, not a page: worthcountymo.us
 * lands on <account>.wixsite.com/worthcountymo and has no /worthcountymo of its own (Worth County
 * MO, Herndon PA), so it is dropped. Null otherwise (the landing stands).
 */
function ownDomainBehindOrigin(
  finalUrl: string,
  candidate: { url: string; gov: GovernmentIdentity },
): string | null {
  const landed = bareHost(finalUrl);
  const own = normalizeCandidateUrl(candidate.url);
  const ownHost = own === null ? null : bareHost(own);
  if (!landed || !own || !ownHost || !isVendorOriginHost(landed) || isVendorOriginHost(ownHost))
    return null;
  if (websiteHostRank(own, candidate.gov) !== 2) return null;
  try {
    const out = new URL(finalUrl);
    const front = new URL(own);
    out.protocol = front.protocol;
    out.host = front.host;
    if (landed.endsWith(".wixsite.com")) out.pathname = out.pathname.replace(/^\/[^/]+/, "") || "/";
    out.username = "";
    out.password = "";
    return out.toString();
  } catch {
    return null;
  }
}

/**
 * Evidence is keyed by content: a re-check that finds the same page reuses the stored copy
 * instead of writing another one.
 */
export async function evidenceKey(candidateId: number, body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${evidencePrefix(candidateId)}${hex}.html`;
}

/** Where every stored page of one candidate lives. */
export const evidencePrefix = (candidateId: number): string =>
  `evidence/website_candidates/${candidateId}/`;

async function pool<T, R>(items: readonly T[], size: number, fn: (t: T) => Promise<R>) {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * One site, however it was written: lowercased, without scheme, `www.` or trailing slashes.
 * SITE_KEY_SQL is the same transformation in SQLite; a test keeps the two in step.
 */
export function siteKey(url: string): string {
  return url
    .toLowerCase()
    .replaceAll("https://", "")
    .replaceAll("http://", "")
    .replaceAll("www.", "")
    .replace(/\/+$/, "");
}
export const SITE_KEY_SQL = `rtrim(replace(replace(replace(lower(url), 'https://', ''), 'http://', ''), 'www.', ''), '/')`;

/**
 * siteKey without dropping `www.`: one exact host and path, for a host-only audit
 * (AUDIT_HOST_ONLY). EXACT_SITE_KEY_SQL is the same in SQLite.
 */
export function exactSiteKey(url: string): string {
  return url.toLowerCase().replaceAll("https://", "").replaceAll("http://", "").replace(/\/+$/, "");
}
export const EXACT_SITE_KEY_SQL = `rtrim(replace(replace(lower(url), 'https://', ''), 'http://', ''), '/')`;

const RETURNED = "id, government_id, url, source, evidence_r2_key, final_url, reasons, source_ref";

/** How a page was fetched: from the Worker on Cloudflare, or from outside it. */
export type FetchMethod = "worker" | "container" | (string & {});

/** A candidate's stored reasons; none when they are missing or not a list. */
function parseReasons(reasons: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(reasons ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The method a stored check used (its `via:` reason); checks before #62 were all the Worker's. */
export function checkMethod(reasons: string | readonly string[] | null): FetchMethod {
  const list = typeof reasons === "string" ? parseReasons(reasons) : (reasons ?? []);
  const via = list.find((r) => r.startsWith("via:"));
  return via ? via.slice(4) : "worker";
}

/**
 * The next pending candidates (`?` is the limit). Candidates of governments that already have a
 * website wait: they are alternates, checked only if that website is later withdrawn.
 */
export const PENDING_SQL = `SELECT id FROM website_candidates WHERE verdict = 'pending'
  AND government_id NOT IN (SELECT government_id FROM government_websites WHERE status = 'found')
  ORDER BY verdict, government_id, id LIMIT ?`;

/**
 * The same candidates in the same order, for governments with a `government_websites` row (all
 * 38,736 on 2026-12-22; one a Census reload adds has none until layer 1 records something).
 * PENDING_SQL collects every government with a website and tries every waiting alternate against
 * them: 56,320 rows to find nothing, on nearly every tick. This starts from the governments without
 * a website and looks up their candidates: 13,596 rows (live, 2026-12-22). CROSS JOIN fixes that order.
 */
export const QUICK_PENDING_SQL = `SELECT c.id FROM government_websites w
  CROSS JOIN website_candidates c ON c.verdict = 'pending' AND c.government_id = w.government_id
  WHERE w.status IN (${WEBSITE_STATUSES.filter((s) => s !== "found")
    .map((s) => `'${s}'`)
    .join(", ")})
  ORDER BY c.government_id, c.id LIMIT ?`;

/** SQL: when the log says a check last confirmed this candidate. */
const LOGGED_CONFIRMATION_SQL = `(SELECT MAX(f.ran_at) FROM flow_runs f
     WHERE f.flow = '${WEBSITE_VERIFY_FLOW}' AND f.subject_id = website_candidates.government_id
       AND f.status = 'accepted' AND f.note = website_candidates.url)`;

/**
 * SQL: the same, or when the website was set: a copy of a site already checked (`same_site_as:`)
 * has no log row of its own.
 */
const EARLIER_CONFIRMATION_SQL = `COALESCE(${LOGGED_CONFIRMATION_SQL},
    (SELECT w.updated_at FROM government_websites w
     WHERE w.government_id = website_candidates.government_id
       AND w.candidate_id = website_candidates.id))`;

/**
 * SQL: the date of the last check that confirmed the website. The claim put its own time in
 * `verified_at`, so a claimed row gets the old date back: from before the claim (the parameter), or
 * from the log. A row an outside check reports on was never claimed and keeps its date.
 */
const LAST_CONFIRMED_SQL = `CASE verdict WHEN 'checking'
    THEN COALESCE(?, ${EARLIER_CONFIRMATION_SQL}, verified_at) ELSE verified_at END`;

async function claim(
  db: D1Database,
  opts: VerifyOptions,
  nowIso: string,
): Promise<{ claimed: ClaimedCandidate[]; reclaimed: number; rechecked: number }> {
  const limit = Math.max(0, Math.min(Math.floor(opts.limit), MAX_VERIFY_BATCH));
  if (opts.candidateIds && opts.candidateIds.length > 0) {
    const ids = opts.candidateIds.slice(0, MAX_VERIFY_BATCH);
    const was = await selectByIds<EarlierRow, number>(db, "website_candidates", EARLIER, ids);
    const { results } = await db
      .prepare(
        `UPDATE website_candidates SET verdict = 'checking', verified_at = ?
         WHERE id IN (${ids.map(() => "?").join(",")})
           AND (reasons IS NULL OR reasons NOT LIKE '%"${AUDIT_PREFIX}%')
         RETURNING ${RETURNED}`,
      )
      .bind(nowIso, ...ids)
      .all<ClaimedCandidate>();
    return { claimed: withEarlier(results, was), reclaimed: 0, rechecked: 0 };
  }
  if (limit === 0) return { claimed: [], reclaimed: 0, rechecked: 0 };
  const staleBefore = new Date(Date.parse(nowIso) - STALE_CLAIM_MS).toISOString();
  // A dead run's claims. A government's current website goes back to accepted, dated by the check
  // that confirmed it: as `pending` it would wait for ever, since a government with a website has no
  // candidates claimed, and its public date would be that of a check that never finished.
  const isCurrent = `EXISTS (SELECT 1 FROM government_websites w
    WHERE w.government_id = website_candidates.government_id
      AND w.candidate_id = website_candidates.id AND w.status = 'found')`;
  const reclaim = await db
    .prepare(
      `UPDATE website_candidates SET
         verdict = CASE WHEN ${isCurrent} THEN 'accepted' ELSE 'pending' END,
         verified_at = CASE WHEN ${isCurrent}
           THEN COALESCE(${EARLIER_CONFIRMATION_SQL}, verified_at) ELSE verified_at END
       WHERE verdict = 'checking' AND verified_at < ?`,
    )
    .bind(staleBefore)
    .run();
  const { results } = await db
    .prepare(
      `UPDATE website_candidates SET verdict = 'checking', verified_at = ?
       WHERE id IN (${opts.quickClaim ? QUICK_PENDING_SQL : PENDING_SQL})
       RETURNING ${RETURNED}`,
    )
    .bind(nowIso, limit)
    .all<ClaimedCandidate>();
  const reclaimed = reclaim.meta.changes ?? 0;
  if (!opts.recheckStale || results.length >= limit) {
    return { claimed: results, reclaimed, rechecked: 0 };
  }
  // Maintenance: oldest verdicts past their re-check age. A full scan of the candidate
  // table, so callers ask for it only now and then (the cron: every 10 minutes).
  const day = 24 * 60 * 60 * 1000;
  const before = (days: number) => new Date(Date.parse(nowIso) - days * day).toISOString();
  // Read before they are claimed: the claim overwrites the verdict and its date, which a check that
  // reads nothing (robots.txt, out of time) has to put back.
  const due = await db
    .prepare(
      `SELECT ${EARLIER} FROM website_candidates
       WHERE ((verdict = 'accepted' AND verified_at < ?
               AND (reasons IS NULL OR reasons NOT LIKE '%"via:%'
                    OR reasons LIKE '%"via:worker"%'))
           OR (verdict = 'accepted' AND verified_at < ?
               AND reasons LIKE '%"${UNLOADABLE_REASON}"%')
           OR (verdict = 'rejected' AND verified_at < ?
               AND (reasons IS NULL
                    OR (reasons NOT LIKE '%"${AUDIT_PREFIX}%'
                        AND reasons NOT LIKE '%"${DEPARTMENT_DOMAIN}"%')))
           OR (verdict IN ('unreachable', 'inconclusive') AND verified_at < ?)
           -- Kept through a check that confirmed nothing: tried again long before its age. Only
           -- what the Worker verified, or where only it may ask (REFUSED_WORKER): the rest waits
           -- for the outside checker (externalQueue).
           OR (verdict = 'accepted' AND reasons LIKE '%"${RETRY_AFTER}%'
               AND (reasons NOT LIKE '%"via:%' OR reasons LIKE '%"via:worker"%'
                    OR reasons LIKE '%"${REFUSED_WORKER}"%')))
         AND ${retryIsDue("reasons", "?")}
         -- A row robots.txt closed to us keeps its old date: ask only now and then.
         AND NOT (COALESCE(reasons, '') LIKE '%"${ROBOTS_NO}%'
                  AND EXISTS (SELECT 1 FROM flow_runs f
                    WHERE f.flow = '${WEBSITE_VERIFY_FLOW}'
                      AND f.subject_id = website_candidates.government_id
                      AND f.status = '${ROBOTS_BLOCKED_STATUS}'
                      AND f.note = website_candidates.url AND f.ran_at > ?))
       ORDER BY verified_at LIMIT ?`,
    )
    .bind(
      before(RECHECK_AFTER_DAYS.accepted),
      before(UNLOADABLE_RECHECK_DAYS),
      before(RECHECK_AFTER_DAYS.rejected),
      before(RECHECK_AFTER_DAYS.retry),
      nowIso,
      before(ROBOTS_RETRY_DAYS),
      limit - results.length,
    )
    .all<EarlierRow>();
  if (due.results.length === 0) return { claimed: results, reclaimed, rechecked: 0 };
  // A run that overlaps may have claimed one of them since.
  const stale = await db
    .prepare(
      `UPDATE website_candidates SET verdict = 'checking', verified_at = ?
       WHERE id IN (SELECT value FROM json_each(?)) AND verdict NOT IN ('checking', 'pending')
       RETURNING ${RETURNED}`,
    )
    .bind(nowIso, JSON.stringify(due.results.map((r) => r.id)))
    .all<ClaimedCandidate>();
  return {
    claimed: [...results, ...withEarlier(stale.results, due.results)],
    reclaimed,
    rechecked: stale.results.length,
  };
}

const EARLIER = "id, verdict, verified_at";
interface EarlierRow {
  id: number;
  verdict: string;
  verified_at: string | null;
}

/** The claimed rows with what each said before (`was`), where it had been decided. */
function withEarlier(
  claimed: readonly ClaimedCandidate[],
  earlier: readonly EarlierRow[],
): ClaimedCandidate[] {
  const byId = new Map(
    earlier
      .filter((r) => r.verdict && r.verdict !== "pending" && r.verdict !== "checking")
      .map((r) => [r.id, { verdict: r.verdict, verified_at: r.verified_at }]),
  );
  return claimed.map((c) => {
    const was = byId.get(c.id);
    return was ? { ...c, was } : c;
  });
}

/** D1 binds at most 100 parameters per statement. */
const D1_MAX_PARAMS = 100;

/** `SELECT <columns> FROM <table> WHERE id IN (ids)`, in slices D1 accepts. */
async function selectByIds<T, K extends string | number>(
  db: D1Database,
  table: string,
  columns: string,
  ids: readonly K[],
  idColumn = "id",
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += D1_MAX_PARAMS) {
    const slice = unique.slice(i, i + D1_MAX_PARAMS);
    const { results } = await db
      .prepare(
        `SELECT ${columns} FROM ${table} WHERE ${idColumn} IN (${slice.map(() => "?").join(",")})`,
      )
      .bind(...slice)
      .all<T>();
    out.push(...results);
  }
  return out;
}

async function loadGovernments(
  db: D1Database,
  ids: readonly string[],
): Promise<Map<string, GovernmentRow>> {
  const rows = await selectByIds<
    Omit<GovernmentRow, "website_candidate_id" | "website_url">,
    string
  >(db, "governments", "id, name, gov_type, state, county_name", ids);
  const sites = await selectByIds<
    {
      government_id: string;
      candidate_id: number | null;
      website_url: string | null;
    },
    string
  >(db, "government_websites", "government_id, candidate_id, website_url", ids, "government_id");
  const siteOf = new Map(sites.map((w) => [w.government_id, w]));
  return new Map(
    rows.map((g) => {
      const w = siteOf.get(g.id);
      return [
        g.id,
        {
          ...g,
          website_candidate_id: w?.candidate_id ?? null,
          website_url: w?.website_url ?? null,
        },
      ];
    }),
  );
}

/**
 * robots.txt answered 5xx, so the page may not be read. A government's website is kept: its pages
 * may well work, and we never asked for them. For any other candidate the status is the site's
 * answer, judged as the homepage's own would be.
 */
function robotsDown(current: boolean, page: FetchedPage): FetchedPage {
  const { robots } = page;
  if (current || robots?.reason !== "robots_unreachable" || robots.status === undefined)
    return page;
  return { status: robots.status, finalUrl: robots.blockedUrl, contentType: null, body: "" };
}

/** The refusal that keeps the Worker from asking for this candidate's page now. */
function refusalOfCandidate(
  answers: SiteAnswers,
  c: ClaimedCandidate,
  gov: GovernmentRow | undefined,
  now: Date,
): SiteRefusal | null {
  const landed = gov?.website_candidate_id === c.id ? c.final_url : null;
  return (
    answers.refusal(c.url, "worker", now) ??
    (landed === null ? null : answers.refusal(landed, "worker", now))
  );
}

/** Not asked: a site that refused us gives this candidate the same answer (notAsked). */
function onEarlierRefusal(
  c: ClaimedCandidate,
  gov: GovernmentRow,
  refusal: SiteRefusal,
  bucket: R2Bucket,
  at: Date,
): Promise<CheckResult> {
  const url = normalizeCandidateUrl(c.url) ?? c.url;
  const page = { status: 403, finalUrl: url, contentType: null, body: "", notAsked: refusal };
  return assessAndStore(c, gov, url, page, bucket, at, "worker");
}

async function check(
  candidate: ClaimedCandidate,
  gov: GovernmentRow | undefined,
  bucket: R2Bucket,
  getter: PoliteGetter,
  at: Date,
  /** False when an audit judged one of this government's hosts apart from its www twin. */
  wwwTwin = true,
): Promise<CheckResult> {
  const url = normalizeCandidateUrl(candidate.url);
  if (!gov || !url) {
    const page: FetchedPage = {
      status: null,
      finalUrl: candidate.url,
      contentType: null,
      body: null,
    };
    return {
      candidate,
      page,
      assessment: {
        verdict: "rejected",
        score: 0,
        reasons: [gov ? "malformed_url" : "unknown_government"],
        title: null,
      },
      evidenceKey: null,
      via: "worker",
    };
  }
  // A re-check of a government's current website starts where the last check landed.
  const current = gov.website_candidate_id === candidate.id;
  // Only while it stays on the candidate's site: a landing elsewhere (a WAF bounce to Google)
  // is no place to start.
  const landed =
    current && candidate.final_url
      ? normalizeCandidateUrl(cleanLandingUrl(candidate.final_url))
      : null;
  const target = landed && staysOnSite(url, landed) ? landed : url;
  let page = await fetchCandidate(getter, target, { wwwTwin: wwwTwin && !current });
  // A website whose www twin redirects to its domain is found the same way again, and only there.
  if (
    current &&
    wwwTwin &&
    page.status === null &&
    !page.robots &&
    !page.outOfTime &&
    candidate.final_url &&
    target !== landed
  ) {
    const again = await fetchCandidate(getter, url);
    if (bareHost(cleanLandingUrl(again.finalUrl)) === bareHost(candidate.final_url)) page = again;
    else page = { ...page, ...refusalsMet(again) };
  }
  page = robotsDown(current, page);
  return assessAndStore(candidate, gov, url, page, bucket, at, "worker", getter);
}

/** Judges a fetched page and saves it as evidence (unless an identical copy is stored). */
async function assessAndStore(
  candidate: ClaimedCandidate,
  gov: GovernmentRow,
  url: string,
  fetched: FetchedPage,
  bucket: R2Bucket,
  at: Date,
  via: FetchMethod,
  /** Set to follow a civic link (followCivicLink); pages fetched elsewhere are judged as given. */
  getter: PoliteGetter | null = null,
): Promise<CheckResult> {
  const unread = (page: FetchedPage, verdict: CheckVerdict, reasons: string[]): CheckResult => ({
    candidate,
    page,
    assessment: { verdict, score: 0, reasons: [...reasons, `via:${via}`], title: null },
    evidenceKey: null,
    via,
  });
  if (fetched.outOfTime) return unread(fetched, "inconclusive", [OUT_OF_TIME]);
  if (fetched.robots) {
    const reason = `${ROBOTS_NO}${fetched.robots.reason}`;
    const { blockedUrl } = fetched.robots;
    // The address sends visitors to another site, and it is that one we may not read. Where it
    // sends them is known: judged by its host alone, as any landing on another site is. Unless it
    // is where this candidate was accepted before (a town's new domain): that site closed itself.
    const known =
      candidate.was?.verdict === "accepted" &&
      candidate.final_url !== null &&
      staysOnSite(candidate.final_url, blockedUrl);
    if (!known && !staysOnSite(url, blockedUrl)) {
      const page = { status: 302, finalUrl: blockedUrl, contentType: null, body: null };
      const byHost = assessHomepage(gov, { ...page, status: 403, body: "" });
      if (byHost.verdict === "rejected") return unread(page, "rejected", byHost.reasons);
      // A registered .gov may point where it likes: kept or undecided, like its own refusal.
      if (candidate.source !== CISA_SOURCE)
        return unread(page, "inconclusive", [
          `${OFF_SITE}${bareHost(blockedUrl) ?? "unknown"}`,
          reason,
        ]);
    }
    return unread(fetched, "inconclusive", [reason]);
  }
  let read = { ...fetched, finalUrl: cleanLandingUrl(fetched.finalUrl) };
  let assessed = assessHomepage(gov, read);
  // A parked or foreign twin says nothing about a host that did not connect today.
  if (fetched.twinFor && assessed.verdict === "rejected") {
    read = { ...fetched.twinFor, finalUrl: cleanLandingUrl(fetched.twinFor.finalUrl) };
    assessed = assessHomepage(gov, read);
  }
  // A location block stands in front of the site; it is not where the site lives.
  const page = isGeoBlockPage(read) ? { ...read, finalUrl: url } : read;
  let linked: FetchedPage | null = null;
  if (getter)
    ({ assessment: assessed, linked } = await readErrorHomepage(getter, gov, page, assessed));
  if (linked?.outOfTime) return unread(linked, "inconclusive", [OUT_OF_TIME]);
  // A registered .gov is the government's own: where it redirects is the government's choice.
  if (
    assessed.verdict === "inconclusive" &&
    candidate.source !== CISA_SOURCE &&
    !staysOnSite(url, page.finalUrl)
  ) {
    const host = bareHost(page.finalUrl) ?? "unknown";
    assessed = { ...assessed, reasons: [`${OFF_SITE}${host}`, ...assessed.reasons] };
  }
  if (getter && candidate.source === "directory") {
    const followed = await followCivicLink(getter, gov, page, assessed);
    assessed = followed.assessment;
    linked = followed.linked ?? linked;
    if (linked?.outOfTime) return unread(linked, "inconclusive", [OUT_OF_TIME]);
  }
  // Its source is no reason to publish a site nobody asked for.
  const judged = page.notAsked ? assessed : acceptOnSource(candidate.source, assessed);
  const asked = page.notAsked ? [NOT_ASKED] : [];
  const assessment = { ...judged, reasons: [...judged.reasons, ...asked, `via:${via}`] };
  // The linked section is evidence too: a later reader can see what cleared the doubt.
  if (linked?.body)
    await bucket.put(await evidenceKey(candidate.id, linked.body), linked.body, {
      httpMetadata: { contentType: "text/html; charset=utf-8" },
      customMetadata: {
        candidate_id: String(candidate.id),
        government_id: candidate.government_id,
        url: linked.finalUrl,
        linked_from: page.finalUrl,
        http_status: String(linked.status),
        checked_at: at.toISOString(),
      },
    });
  let key: string | null = null;
  if (page.body) {
    key = await evidenceKey(candidate.id, page.body);
    if (key !== candidate.evidence_r2_key)
      await bucket.put(key, page.body, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: {
          candidate_id: String(candidate.id),
          government_id: candidate.government_id,
          url,
          final_url: page.finalUrl,
          http_status: String(page.status),
          verdict: assessment.verdict,
          checked_at: at.toISOString(),
        },
      });
  }
  return { candidate, page, assessment, evidenceKey: key, via };
}

/** Claims and checks one bounded batch of candidates. */
export async function verifyWebsiteCandidates(
  db: D1Database,
  bucket: R2Bucket,
  opts: VerifyOptions,
): Promise<VerifySummary> {
  const now = opts.now ?? (() => new Date());
  const fetchFn = opts.fetchImpl ?? fetch;
  /** Set once the claimed governments' sites are known, before the first request. */
  let closed: ReturnType<typeof closedTo> = () => null;
  const getter = websiteGetter(fetchFn, {
    ...(opts.polite ??
      (opts.sleep ? { sleep: opts.sleep } : { slots: siteSlots, budgetMs: RUN_BUDGET_MS })),
    ...(opts.serverOf ? { serverOf: opts.serverOf } : {}),
    ...(opts.busyServer ? { busyServer: opts.busyServer } : {}),
    ...(opts.runsOn ? { runsOn: opts.runsOn } : {}),
    closed: (url) => closed(url),
  });
  const started = now();
  const startedIso = started.toISOString();
  const { claimed, reclaimed, rechecked } = await claim(db, opts, startedIso);
  const summary: VerifySummary = {
    checked: 0,
    verdicts: {},
    websitesFound: 0,
    websitesWithdrawn: 0,
    websitesPromoted: 0,
    alternatesRechecked: 0,
    reclaimed,
    rechecked,
    kept: 0,
    held: 0,
    noAnswer: 0,
    blockedByRobots: 0,
    outOfTime: 0,
    notAsked: 0,
  };
  if (claimed.length === 0) return summary;

  const govs = await loadGovernments(
    db,
    claimed.map((c) => c.government_id),
  );
  // A site an audit rejected for this government is not fetched again under another spelling.
  const { audited, hostOnlyGovs } = await auditRejectedSites(db, claimed);
  // One fetch per site per government: duplicates claimed together (another source, http vs
  // https, www.) share the first one's result. Not across www. for a government with a
  // host-only audit (AUDIT_HOST_ONLY): its www. and bare hosts serve different sites, as in
  // writeResults' copy to pending siblings.
  const fetchKey = (c: ClaimedCandidate) =>
    hostOnlyGovs.has(c.government_id)
      ? `${c.government_id} =${exactSiteKey(c.url)}`
      : `${c.government_id} ${siteKey(c.url)}`;
  const firstBySite = new Map<string, ClaimedCandidate>();
  for (const c of claimed) {
    if (audited.has(c.id)) continue;
    const key = fetchKey(c);
    // The government's current website is fetched as itself, never as a copy of a duplicate: a
    // re-check has its own start (check) and an outage gets a second look (deferredWithdrawals).
    const isCurrent = govs.get(c.government_id)?.website_candidate_id === c.id;
    if (isCurrent || !firstBySite.has(key)) firstBySite.set(key, c);
  }
  const unique = [...new Set(firstBySite.values())];
  const answers = await loadSiteAnswers(
    db,
    unique.map((c) => c.government_id),
  );
  closed = closedTo(answers, "worker", started);
  const checked = await pool(unique, opts.concurrency ?? 6, (c) => {
    const gov = govs.get(c.government_id);
    const refusal = refusalOfCandidate(answers, c, gov, started);
    return refusal && gov
      ? onEarlierRefusal(c, gov, refusal, bucket, started)
      : check(c, gov, bucket, getter, started, !hostOnlyGovs.has(c.government_id));
  });
  const byId = new Map(checked.map((r) => [r.candidate.id, r]));
  // A directory candidate whose site was fetched for another source first: that check never
  // followed the civic link (only a listing has the doubt to clear), so follow it here once.
  const linkedFor = new Map<number, Assessment>();
  /** Those whose link the run had no time left for: given back, not judged without it. */
  const lateFor = new Map<number, FetchedPage>();
  for (const c of claimed) {
    if (c.source !== "directory" || audited.has(c.id)) continue;
    const first = firstBySite.get(fetchKey(c))!;
    const r = byId.get(first.id)!;
    const gov = govs.get(c.government_id);
    if (first.id === c.id || first.source === "directory" || !gov) continue;
    const own = stripVia(r.assessment);
    const followed = await followCivicLink(getter, gov, r.page, own);
    if (followed.linked?.outOfTime) lateFor.set(c.id, followed.linked);
    if (followed.assessment !== own) linkedFor.set(c.id, followed.assessment);
  }
  const results: CheckResult[] = claimed.map((c) => {
    const audit = audited.get(c.id);
    if (audit !== undefined) {
      return {
        via: "worker",
        candidate: c,
        page: { status: null, finalUrl: c.url, contentType: null, body: null },
        assessment: {
          verdict: "rejected" as const,
          score: 0,
          // A copy of a host-only audit is host-only too: else it would condemn every spelling.
          reasons: [
            `${AUDIT_PREFIX}same_site_as:${audit.id}`,
            ...(audit.hostOnly ? [AUDIT_HOST_ONLY] : []),
          ],
          title: null,
        },
        evidenceKey: null,
      };
    }
    const first = firstBySite.get(fetchKey(c))!;
    const r = byId.get(first.id)!;
    if (first.id === c.id) return r;
    const late = lateFor.get(c.id);
    if (late)
      return {
        candidate: c,
        page: late,
        assessment: { verdict: "inconclusive", score: 0, reasons: [OUT_OF_TIME], title: null },
        evidenceKey: null,
        via: "worker",
      };
    // Same page, but judged as this candidate: its source's own rule (registry_owner,
    // research_confirmed) applies even when the first copy came from another source.
    const linkedOwn = linkedFor.get(c.id);
    const own = linkedOwn
      ? acceptOnSource(c.source, { ...linkedOwn, reasons: [...linkedOwn.reasons, "via:worker"] })
      : acceptOnSource(c.source, r.assessment);
    return {
      ...r,
      candidate: c,
      assessment: { ...own, reasons: [`same_site_as:${first.id}`, ...own.reasons] },
    };
  });

  await writeResults(
    db,
    await acceptUnloadable(
      db,
      fetchFn,
      await applyLostAddressGuard(
        db,
        bucket,
        govs,
        await applyPeerSiteGuard(
          db,
          await applyCountyGuard(db, await applyParkedGuard(db, results, govs), govs),
          govs,
        ),
      ),
      started,
    ),
    govs,
    now().toISOString(),
    summary,
    opts.scheduled === true || !(opts.candidateIds && opts.candidateIds.length > 0),
  );
  return summary;
}

/**
 * Claimed candidates on a site an audit already rejected for the same government (another
 * source, http vs https, www.; only the exact host for a host-only audit): claimed id → the
 * audit-rejected candidate's id, and whether that audit is host-only. Also the governments
 * that have any host-only audit.
 */
async function auditRejectedSites(
  db: D1Database,
  claimed: readonly ClaimedCandidate[],
): Promise<{
  audited: Map<number, { id: number; hostOnly: boolean }>;
  hostOnlyGovs: Set<string>;
}> {
  const out = new Map<number, { id: number; hostOnly: boolean }>();
  const hostOnlyGovs = new Set<string>();
  const govIds = [...new Set(claimed.map((c) => c.government_id))];
  const bySite = new Map<string, { id: number; hostOnly: boolean }>();
  for (let i = 0; i < govIds.length; i += D1_MAX_PARAMS) {
    const slice = govIds.slice(i, i + D1_MAX_PARAMS);
    const { results } = await db
      .prepare(
        `SELECT id, government_id, url, reasons FROM website_candidates
         WHERE verdict = 'rejected' AND reasons LIKE '%"${AUDIT_PREFIX}%'
           AND government_id IN (${slice.map(() => "?").join(",")})`,
      )
      .bind(...slice)
      .all<{ id?: number; government_id?: string; url?: string; reasons?: string | null }>();
    for (const r of results)
      if (r.id !== undefined && r.government_id && r.url) {
        const hostOnly = isHostOnlyAudit(r.reasons ?? null);
        if (hostOnly) hostOnlyGovs.add(r.government_id);
        bySite.set(auditKey(r.government_id, r.url, hostOnly), { id: r.id, hostOnly });
      }
  }
  for (const c of claimed) {
    for (const key of auditLookupKeys(c.government_id, c.url)) {
      const audit = bySite.get(key);
      if (audit !== undefined && audit.id !== c.id) {
        out.set(c.id, audit);
        break;
      }
    }
  }
  return { audited: out, hostOnlyGovs };
}

/**
 * An acceptance that is another government of the same name becomes inconclusive (a listing or
 * research cannot vouch for it, see PAGE_CONTRADICTS), in three ways:
 * - `state_mismatch:<state>`: another state's (stateMismatch). DeKalb TX was stored with DeKalb
 *   IL's site. Read from the page alone, so it holds for every government.
 * - `county_mismatch:<county>`: another county's government with this exact Census name. Jackson
 *   Township, Pickaway County OH was stored with the site of Jackson Township, Franklin County
 *   (jacksontwpfranklinoh.gov).
 * - `sibling_mismatch:<name>`: a government of another kind with this name in this county, whose
 *   title the page carries (siblingMismatch). The City of Port Washington WI was stored with the
 *   Town of Port Washington's site, matched by the CISA registry (2026-11-27). Also a township
 *   whose page does not name the township itself when the county has a same-named city, village
 *   or borough (placeSiblingFor): Hendricks Township MN on the City of Hendricks' site (2026-12-12).
 * Only accepted pages are checked, and only governments with such a namesake are looked up. A
 * wall accepted on its source's word is never held to the state rule: its page is the wall's.
 */
export async function applyCountyGuard(
  db: D1Database,
  results: readonly CheckResult[],
  govs: ReadonlyMap<string, GovernmentRow>,
): Promise<CheckResult[]> {
  const accepted = results.filter((r) => r.assessment.verdict === "accepted" && r.page.body);
  if (accepted.length === 0) return [...results];
  const ids = [...new Set(accepted.map((r) => r.candidate.government_id))];
  const others = new Map<string, string[]>();
  const siblings = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += D1_MAX_PARAMS) {
    const slice = ids.slice(i, i + D1_MAX_PARAMS);
    const { results: rows } = await db
      .prepare(
        `SELECT g.id AS id, group_concat(DISTINCT o.county_name) AS others
         FROM governments g
         JOIN governments o ON o.state = g.state AND o.name = g.name AND o.id <> g.id
                           AND o.is_active = 1
         WHERE g.id IN (${slice.map(() => "?").join(",")})
           AND o.county_name IS NOT NULL AND o.county_name <> g.county_name
         GROUP BY g.id`,
      )
      .bind(...slice)
      .all<{ id?: string; others?: string | null }>();
    for (const row of rows) if (row.id && row.others) others.set(row.id, row.others.split(","));
    // "CITY OF PORT WASHINGTON" and "TOWN OF PORT WASHINGTON" in Ozaukee: same name after " OF ".
    const { results: sibRows } = await db
      .prepare(
        `SELECT g.id AS id, group_concat(DISTINCT o.name) AS siblings
         FROM governments g
         JOIN governments o ON o.state = g.state AND o.county_name = g.county_name
                           AND o.id <> g.id AND o.name <> g.name AND o.is_active = 1
                           AND instr(o.name, ' OF ') > 0
                           AND substr(o.name, instr(o.name, ' OF ') + 4)
                             = substr(g.name, instr(g.name, ' OF ') + 4)
         WHERE g.id IN (${slice.map(() => "?").join(",")}) AND instr(g.name, ' OF ') > 0
         GROUP BY g.id`,
      )
      .bind(...slice)
      .all<{ id?: string; siblings?: string | null }>();
    for (const row of sibRows)
      if (row.id && row.siblings) siblings.set(row.id, row.siblings.split(","));
  }
  return results.map((r) => {
    if (r.assessment.verdict !== "accepted" || !r.page.body) return r;
    const gid = r.candidate.government_id;
    const gov = govs.get(gid);
    const other = countyMismatch(r.page.body, gov?.county_name, others.get(gid) ?? []);
    const namesakes = siblings.get(gid) ?? [];
    // A block page (403, challenge) accepted on its source's word says nothing of whose site it
    // is: only a page we read is held to the township rule.
    const read = !r.assessment.reasons.some((x) => x.startsWith("blocked:"));
    const state = read && gov ? stateMismatch(r.page.body, gov, r.page.finalUrl) : null;
    const sibling =
      !state && !other && gov
        ? (siblingMismatch(r.assessment.title, gov, namesakes) ??
          (read ? placeSiblingFor(gov, r.page.body ?? "", namesakes, r.page.finalUrl) : null))
        : null;
    if (!state && !other && !sibling) return r;
    const kept = r.assessment.reasons.filter(
      (x) => x !== "directory_listed" && x !== "research_confirmed" && x !== "registry_owner",
    );
    const reason = state
      ? `${STATE_MISMATCH}${state.toLowerCase()}`
      : other
        ? `${COUNTY_MISMATCH}${other.toLowerCase()}`
        : `${SIBLING_MISMATCH}${(sibling ?? "").toLowerCase()}`;
    return {
      ...r,
      assessment: { ...r.assessment, verdict: "inconclusive" as const, reasons: [reason, ...kept] },
    };
  });
}

/** Reason prefix: the page is on another government's own website (`peer_government_site:<id>`). */
export const PEER_GOVERNMENT_SITE = "peer_government_site:";

/** The spellings a website_url may store for a host's root: scheme, www. and slash. */
function rootUrlForms(host: string): string[] {
  const out: string[] = [];
  for (const scheme of ["https://", "http://"])
    for (const www of ["", "www."])
      for (const slash of ["", "/"]) out.push(`${scheme}${www}${host}${slash}`);
  return out;
}

/**
 * An acceptance on another government's site is rejected (`peer_government_site:<id>`): a page
 * for a small city on its neighbour's site (Golva ND on the City of Beach's beachnd.com, the
 * 2026-12-18 check; Desk ruling odw-essentials-standard-strict) is the neighbour's page, whoever
 * listed it. "Another government's site" is a host whose root is another non-county government's
 * found website. Exempt: the host's root itself (a joint site), a host that carries this
 * government's name, a county's host or a county owner (the county-host rules decide: a county
 * page with the government's own business stays), and pages not read (a wall accepted on its
 * source's word). Only accepted pages on such hosts are looked up, so most batches run no query.
 */
export async function applyPeerSiteGuard(
  db: D1Database,
  results: readonly CheckResult[],
  govs: ReadonlyMap<string, GovernmentRow>,
): Promise<CheckResult[]> {
  const suspects = new Map<number, string>();
  for (const [i, r] of results.entries()) {
    if (r.assessment.verdict !== "accepted" || !r.page.body) continue;
    if (r.assessment.reasons.some((x) => x.startsWith("blocked:"))) continue;
    const gov = govs.get(r.candidate.government_id);
    const host = bareHost(r.page.finalUrl);
    if (!gov || !host || gov.gov_type === "county" || isCountyHost(host)) continue;
    if (atSiteRoot(r.page.finalUrl) || hostNamesGovernment(gov, host)) continue;
    suspects.set(i, host);
  }
  if (suspects.size === 0) return [...results];
  const hosts = [...new Set(suspects.values())];
  const perHost = rootUrlForms("x").length;
  const ownerOf = new Map<string, string[]>();
  const step = Math.floor(D1_MAX_PARAMS / perHost);
  for (let i = 0; i < hosts.length; i += step) {
    const forms = hosts.slice(i, i + step).flatMap(rootUrlForms);
    const { results: rows } = await db
      .prepare(
        `SELECT w.government_id AS id, w.website_url AS url
         FROM government_websites w JOIN governments g ON g.id = w.government_id
         WHERE w.status = 'found' AND g.gov_type <> 'county' AND g.is_active = 1
           AND w.website_url IN (${forms.map(() => "?").join(",")})`,
      )
      .bind(...forms)
      .all<{ id?: string; url?: string }>();
    for (const row of rows) {
      const host = row.url ? bareHost(row.url) : null;
      if (!row.id || !host) continue;
      ownerOf.set(host, [...(ownerOf.get(host) ?? []), row.id]);
    }
  }
  return results.map((r, i) => {
    const host = suspects.get(i);
    if (host === undefined) return r;
    const peer = (ownerOf.get(host) ?? []).find((id) => id !== r.candidate.government_id);
    if (peer === undefined) return r;
    const kept = r.assessment.reasons.filter(
      (x) => x !== "directory_listed" && x !== "research_confirmed" && x !== "registry_owner",
    );
    return {
      ...r,
      assessment: {
        ...r.assessment,
        verdict: "rejected" as const,
        score: 0,
        reasons: [`${PEER_GOVERNMENT_SITE}${peer}`, ...kept],
      },
    };
  });
}

/** A site an earlier check of ours read as a parking page, and none has read as anything since. */
export const FORMERLY_PARKED = "formerly_parked";
const PARKED_BEFORE_RE = /"(?:parked_domain|formerly_parked)"/;
/** Reasons that rest on a source's word, not on the page. */
export const VOUCHED: readonly string[] = ["registry_owner", ...Object.values(LISTED_BY)];

/**
 * A wall proves the site is live, not whose it is. Behind one, a registry's or a list's word is
 * enough (acceptOnSource) unless we once read a parking page there: eldoradoil.gov was accepted
 * behind a 503 and was a lander; randalliowa.com, parked, was accepted behind a 403 as the
 * directory's listing and is a content farm. Such a page stays inconclusive (`blocked:` first, so
 * the external checker looks at it) until some check reads it.
 *
 * "Once read" is this candidate's own last check, whose mark every later failure keeps, or, for a
 * candidate no check has settled, another listing on the exact host, whatever its path (www. and
 * bare hosts can differ: chillicotheoh.gov was parked, www.chillicotheoh.gov is the city's). A
 * mark copied from the site's other listing (`same_site_as:`) counts for a registered .gov only.
 * Another listing's parking does not outweigh a researcher, who looked at the site and cited who
 * names it, nor a website the government already has.
 */
export async function applyParkedGuard(
  db: D1Database,
  results: readonly CheckResult[],
  govs: ReadonlyMap<string, GovernmentRow>,
): Promise<CheckResult[]> {
  const onSource = (r: CheckResult) =>
    r.assessment.verdict === "accepted" &&
    r.assessment.reasons.some((x) => VOUCHED.includes(x)) &&
    r.assessment.reasons.some((x) => x.startsWith("blocked:"));
  const own = ({ candidate: c }: CheckResult) =>
    PARKED_BEFORE_RE.test(c.reasons ?? "") &&
    (c.source === CISA_SOURCE || !(c.reasons ?? "").includes('"same_site_as:'));
  // The government's website now or until a requeue, read as naming the government, or vouched
  // for: a sibling's older row does not undo it.
  const settled = (c: ClaimedCandidate) =>
    govs.get(c.government_id)?.website_candidate_id === c.id ||
    /"(?:(?:title|text)_(?:phrase|name)|host_name|requeued:[^"]*)"/.test(c.reasons ?? "") ||
    VOUCHED.some((x) => (c.reasons ?? "").includes(`"${x}"`));
  const asked = results.filter(
    (r) =>
      onSource(r) &&
      !own(r) &&
      !settled(r.candidate) &&
      !RESEARCH_SOURCES.includes(r.candidate.source),
  );
  const hostOf = (gov: string, url: string) =>
    `${gov} ${exactHost(normalizeCandidateUrl(url) ?? url) ?? url}`;
  const parked = new Set<string>();
  const ids = [...new Set(asked.map((r) => r.candidate.government_id))];
  for (let i = 0; i < ids.length; i += D1_MAX_PARAMS) {
    const slice = ids.slice(i, i + D1_MAX_PARAMS);
    const { results: rows } = await db
      .prepare(
        `SELECT government_id, url FROM website_candidates
         WHERE (reasons LIKE '%"parked_domain"%' OR reasons LIKE '%"${FORMERLY_PARKED}"%')
           AND reasons NOT LIKE '%"same_site_as:%'
           AND government_id IN (${slice.map(() => "?").join(",")})`,
      )
      .bind(...slice)
      .all<{ government_id?: string; url?: string }>();
    for (const x of rows) if (x.government_id && x.url) parked.add(hostOf(x.government_id, x.url));
  }
  const held = new Set(
    asked.filter((r) => parked.has(hostOf(r.candidate.government_id, r.candidate.url))),
  );
  return results.map((r) => {
    const a = r.assessment;
    const hold = held.has(r) || (own(r) && onSource(r));
    if (!hold && (!own(r) || a.verdict === "accepted" || a.reasons.includes("parked_domain")))
      return r;
    const reasons = a.reasons.filter((x) => !VOUCHED.includes(x));
    const via = reasons.findIndex((x) => x.startsWith("via:"));
    reasons.splice(via < 0 ? reasons.length : via, 0, FORMERLY_PARKED);
    return {
      ...r,
      assessment: {
        ...a,
        ...(hold ? { verdict: "inconclusive" as const, score: 0 } : {}),
        reasons,
      },
    };
  });
}

/**
 * The rule for a site research vouched for but no path can load (user decision 2026-10-14).
 * A research candidate marked unloadable (UNLOADABLE_REF; the evidence was validated when it was
 * proposed and is stored in the research snapshot) is accepted when the Worker's check ended in a
 * connection-level failure, the host's public DNS resolves today, and the external checker also
 * tried within UNLOADABLE_EXTERNAL_DAYS and got no answer. A 404, a parked or spam page, a
 * redirect elsewhere or a host with no DNS record keep the ordinary rules. Re-checked every
 * UNLOADABLE_RECHECK_DAYS by both paths; a page that loads is judged normally.
 */
export async function acceptUnloadable(
  db: D1Database,
  fetchFn: typeof fetch,
  results: readonly CheckResult[],
  now: Date,
): Promise<CheckResult[]> {
  const since = new Date(now.getTime() - UNLOADABLE_EXTERNAL_DAYS * 24 * 60 * 60 * 1000);
  const accepted = new Set<number>();
  for (const r of results) {
    const c = r.candidate;
    if (
      r.via !== "worker" ||
      !RESEARCH_SOURCES.includes(c.source) ||
      !(c.source_ref ?? "").endsWith(UNLOADABLE_REF) ||
      r.assessment.verdict !== "unreachable" ||
      // Parked when we last read it: the evidence may be older than the parking.
      r.assessment.reasons.includes(FORMERLY_PARKED) ||
      !isConnectionLevel(r.assessment.reasons[0])
    )
      continue;
    const host = bareHost(c.url);
    if (!host || (await publicDns(fetchFn, host)) !== "resolves") continue;
    const tried = await db
      .prepare(
        `SELECT 1 AS tried FROM flow_runs
         WHERE flow = ? AND subject_id = ? AND status = 'no_answer' AND note = ? AND ran_at > ?
         LIMIT 1`,
      )
      .bind(WEBSITE_VERIFY_FLOW, c.government_id, c.url, since.toISOString())
      .first<{ tried: number }>();
    if (tried) accepted.add(c.id);
  }
  if (accepted.size === 0) return [...results];
  return results.map((r) =>
    accepted.has(r.candidate.id)
      ? {
          ...r,
          assessment: {
            ...r.assessment,
            verdict: "accepted" as const,
            score: Math.max(r.assessment.score, ACCEPT_SCORE),
            reasons: [UNLOADABLE_REASON, ...r.assessment.reasons],
          },
        }
      : r,
  );
}

/** An extra SQL condition (` AND ...`) on a write, with what it binds. */
interface Condition {
  sql: string;
  binds: readonly (string | number | null)[];
}
const ALWAYS: Condition = { sql: "", binds: [] };

/** One flow_runs row for a check: method = how it was fetched, source in the detail. */
function flowRun(
  db: D1Database,
  r: CheckResult,
  doneIso: string,
  failureReason?: string | null,
  only: Condition = ALWAYS,
): D1PreparedStatement {
  const { candidate: c, page, assessment: a } = r;
  return db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
       ${only.sql ? `SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE 1 = 1${only.sql}` : "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"}`,
    )
    .bind(
      WEBSITE_VERIFY_FLOW,
      c.government_id,
      a.verdict,
      r.via,
      failureReason ?? (a.verdict === "accepted" ? null : (a.reasons[0] ?? null)),
      c.url,
      JSON.stringify({
        candidate_id: c.id,
        source: c.source,
        score: a.score,
        http_status: page.status,
        final_url: page.finalUrl,
        reasons: a.reasons,
        // No request made: the site's earlier refusal, judged again (site-refusals.ts).
        ...(page.notAsked ? { asked: false, refused_at: page.notAsked.at } : {}),
      }),
      doneIso,
      ...only.binds,
    );
}

/**
 * Inconclusive reasons that mean the page was not read (a wall, an empty shell, a file): they
 * say nothing about whose site it is, so a website re-checked into one of them is kept.
 */
export const UNREAD_PREFIXES = [
  "blocked:",
  "empty_page",
  "not_html:",
  ROBOTS_NO,
  OUT_OF_TIME,
] as const;

/**
 * Whether this verdict, on a government's current website, withdraws it. A dead or rejected
 * page, a landing on another site (a town's old domain bounced to the chamber of commerce), or a
 * page that was read and no longer shows it is this government's (inconclusive with
 * `name_not_found`, `title_names_other_government`, ...). Only an unread page keeps it: a
 * website must point at a candidate whose last verdict, through the path that verified it, is
 * `accepted`.
 */
export function withdrawsWebsite(a: Pick<Assessment, "verdict" | "reasons">): boolean {
  if (a.verdict === "rejected" || a.verdict === "unreachable") return true;
  if (a.reasons[0]?.startsWith(OFF_SITE) === true) return true;
  if (a.verdict !== "inconclusive") return false;
  return !a.reasons.some((r) => UNREAD_PREFIXES.some((p) => r.startsWith(p)));
}

/**
 * Ranks (websiteRank: host, then homepage over a deeper page) of an accepted result and of the
 * current website, both by where the page lives: chi.gov redirecting to chicago.gov ranks as
 * chicago.gov, lehifibernetwork.gov as lehi-ut.gov/departments/lehi-fiber/.
 */
function acceptedRank(r: CheckResult, gov: GovernmentRow): number {
  return websiteRank(websiteUrlFor(r.page, { url: r.candidate.url, gov }), gov);
}

/** The current website's rank (the top rank when unknown: nothing replaces what we cannot rank). */
function currentRank(gov: GovernmentRow): number {
  return gov.website_url ? websiteRank(gov.website_url, gov) : 5;
}

/**
 * A homepage accepted despite its error status needs a second page each time (readErrorHomepage).
 * When that look fails, the status is what it always was: as little proof of a dead site as a
 * timeout.
 */
const secondLookFailed = (r: CheckResult): boolean =>
  (r.candidate.reasons ?? "").includes(`"${ERROR_HOMEPAGE}${r.page.status}"`) &&
  r.assessment.reasons[0] === `http_${r.page.status}`;

/**
 * Candidates (ids) whose government's website stays through this check: it failed for a transient
 * reason (isTransientFailure, secondLookFailed), through the path that verified it, and no earlier
 * such failure was logged between RETRY_WINDOW_MS and RETRY_GAP_MS ago. The first failure is logged (flowRun with
 * DEFERRED_FAILURE); a later one, hours on, withdraws the website.
 */
async function deferredWithdrawals(
  db: D1Database,
  results: readonly CheckResult[],
  govs: ReadonlyMap<string, GovernmentRow>,
  doneIso: string,
): Promise<Set<number>> {
  const first = results.filter(
    (r) =>
      govs.get(r.candidate.government_id)?.website_candidate_id === r.candidate.id &&
      r.assessment.verdict === "unreachable" &&
      (isTransientFailure(r.assessment.reasons[0]) || secondLookFailed(r)) &&
      checkMethod(r.candidate.reasons) === r.via,
  );
  if (first.length === 0) return new Set();
  const done = Date.parse(doneIso);
  const upTo = new Date(done - RETRY_GAP_MS).toISOString();
  const since = new Date(done - RETRY_WINDOW_MS).toISOString();
  const repeated = new Set<string>();
  const ids = [...new Set(first.map((r) => r.candidate.government_id))];
  for (let i = 0; i < ids.length; i += D1_MAX_PARAMS - 5) {
    const slice = ids.slice(i, i + D1_MAX_PARAMS - 5);
    const { results: rows } = await db
      .prepare(
        `SELECT DISTINCT subject_id, note FROM flow_runs
         WHERE flow = ? AND failure_reason = ? AND ran_at <= ? AND ran_at > ?
           AND subject_id IN (${slice.map(() => "?").join(", ")})`,
      )
      .bind(WEBSITE_VERIFY_FLOW, DEFERRED_FAILURE, upTo, since, ...slice)
      .all<{ subject_id: string; note: string | null }>();
    // Per URL: a failure of another candidate of the government says nothing about this one.
    for (const row of rows) repeated.add(`${row.subject_id} ${row.note ?? ""}`);
  }
  return new Set(
    first
      .filter((r) => !repeated.has(`${r.candidate.government_id} ${r.candidate.url}`))
      .map((r) => r.candidate.id),
  );
}

/** The ledger of websites a scheduled check withdrew, or held back past the day's cap. */
export const WITHDRAWAL_FLOW = "website_withdrawal";
export const WITHDRAWAL_STATUSES = ["withdrawn", "held"] as const;
/** On a website held back by the cap: the check's failure_reason, and a mark in its candidate's reasons. */
export const HELD_BY_CAP = "held:withdrawal_cap";
/**
 * Websites a UTC day's scheduled checks may withdraw on what a page says. The re-check reads every
 * accepted website again, 23,000 within days, so one wrong rule could drop hundreds before anyone
 * looked. A replay of 1,173 ordinary accepted pages (2026-12-22) withdrew 3: about 60 in 23,000,
 * so this leaves room for the real ones.
 */
export const WITHDRAWALS_PER_DAY = 25;

/** Withdrawn for what the page says, by a rule; not for a site that is down or gone. */
const judgedByRule = (r: CheckResult): boolean =>
  r.page.status !== null && r.page.status >= 200 && r.page.status < 400;

/**
 * Candidates (ids) whose website stays because the day's cap on withdrawals is spent
 * (WITHDRAWALS_PER_DAY). They wait for a person: the check that a person asks for by candidate id
 * is not capped, and the schedule comes back to them only at their next re-check age. Runs that
 * overlap may each take what was left, so a day can pass the cap by about a batch, never by
 * hundreds.
 */
async function heldWithdrawals(
  db: D1Database,
  withdrawing: readonly CheckResult[],
  doneIso: string,
): Promise<Set<number>> {
  const judged = withdrawing.filter(judgedByRule);
  if (judged.length === 0) return new Set();
  // idx_flow_runs_subject: one day's rows of this flow only.
  const { results } = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND status = 'withdrawn'`,
    )
    .bind(WITHDRAWAL_FLOW, doneIso.slice(0, 10))
    .all<{ n?: number }>();
  const left = Math.max(0, WITHDRAWALS_PER_DAY - (results[0]?.n ?? 0));
  return new Set(judged.slice(left).map((r) => r.candidate.id));
}

/**
 * A scheduled check never moves a website onto a host whose root is already another government's
 * website: an old address can forward to a township of the same name in another county, whose page
 * names no county, and this government would take the other's website and links. Turned down here
 * (`peer_government_site:<id>`) and held for a person by writeResults: a joint site is moved to by
 * the check a person asks for by candidate id. First-time checks keep applyPeerSiteGuard's rules.
 */
async function turnDownPeerMoves(
  db: D1Database,
  results: readonly CheckResult[],
  govs: ReadonlyMap<string, GovernmentRow>,
): Promise<CheckResult[]> {
  const movedTo = (r: CheckResult): string | null => {
    const gov = govs.get(r.candidate.government_id);
    if (r.assessment.verdict !== "accepted" || r.page.notAsked || r.page.robots) return null;
    if (gov?.website_candidate_id !== r.candidate.id) return null;
    const to = websiteUrlFor(r.page, { url: r.candidate.url, gov });
    return movedHosts(gov.website_url, to)?.to ?? null;
  };
  const hosts = new Set(results.map(movedTo).filter((h) => h !== null));
  if (hosts.size === 0) return [...results];
  const { results: owners } = await db
    .prepare(
      `SELECT government_id AS id, website_url AS url, ${hostSql("website_url")} AS host
       FROM government_websites
       WHERE status = 'found' AND ${hostSql("website_url")} IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify([...hosts]))
    .all<{ id: string; url: string; host: string }>();
  return results.map((r) => {
    const to = movedTo(r);
    const peer = owners.find(
      (o) => o.host === to && o.id !== r.candidate.government_id && atSiteRoot(o.url),
    );
    if (!peer) return r;
    const reasons = [`${PEER_GOVERNMENT_SITE}${peer.id}`, ...r.assessment.reasons];
    return { ...r, assessment: { ...r.assessment, verdict: "rejected", score: 0, reasons } };
  });
}

/** One ledger row; the subject is the day, so a day's count is an index seek. */
function withdrawalRow(
  db: D1Database,
  r: CheckResult,
  status: (typeof WITHDRAWAL_STATUSES)[number],
  doneIso: string,
  only: Condition = ALWAYS,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
       ${only.sql ? `SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE 1 = 1${only.sql}` : "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"}`,
    )
    .bind(
      WITHDRAWAL_FLOW,
      doneIso.slice(0, 10),
      status,
      r.via,
      r.assessment.reasons[0] ?? null,
      r.candidate.url,
      JSON.stringify({
        government_id: r.candidate.government_id,
        candidate_id: r.candidate.id,
        final_url: r.page.finalUrl,
        reasons: r.assessment.reasons,
      }),
      doneIso,
      ...only.binds,
    );
}

/** The log row of a page robots.txt kept us from reading, by the Worker or from outside. */
function robotsBlockedRow(
  db: D1Database,
  c: ClaimedCandidate,
  via: FetchMethod,
  refusal: { reason: string; blockedUrl: string | null },
  atIso: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      WEBSITE_VERIFY_FLOW,
      c.government_id,
      ROBOTS_BLOCKED_STATUS,
      via,
      refusal.reason,
      c.url,
      JSON.stringify({ candidate_id: c.id, source: c.source, blocked_url: refusal.blockedUrl }),
      atIso,
    );
}

const unmarked = (reasons: string | null, mark: string): string[] =>
  parseReasons(reasons).filter((x) => x !== mark);
const withoutMark = (reasons: string | null, mark: string): string =>
  JSON.stringify(unmarked(reasons, mark));

/** The reasons with the time of the next try (RETRY_AFTER), in place of an earlier one. */
const withRetry = (reasons: string | null | readonly string[], retryAt: string): string[] => [
  ...(typeof reasons === "string" ? parseReasons(reasons) : (reasons ?? [])).filter(
    (x) => !x.startsWith(RETRY_AFTER),
  ),
  `${RETRY_AFTER}${retryAt}`,
];

const isRefused = (a: Assessment): boolean => a.reasons.some(isRefusalReason);
/** When a row not asked for is looked at again. */
const retryAfterRefusal = (r: Pick<SiteRefusal, "until">, now: string): string =>
  r.until ?? daysFrom(now, REFUSAL_RETRY_DAYS);

const daysFrom = (iso: string, days: number): string =>
  new Date(Date.parse(iso) + days * 86_400_000).toISOString();

/**
 * A website that stays although this check did not confirm it: accepted as before, dated by the
 * check that did confirm it, and tried again after `retryAt`.
 */
function keptRow(
  db: D1Database,
  c: ClaimedCandidate,
  retryAt: string,
  mark?: string,
): D1PreparedStatement {
  const asked = unmarked(c.reasons, NOT_ASKED);
  const said = mark === undefined ? asked : [...asked.filter((x) => x !== mark), mark];
  const reasons = withRetry(said, retryAt);
  return db
    .prepare(
      `UPDATE website_candidates SET verdict = 'accepted', reasons = ?,
         verified_at = ${LAST_CONFIRMED_SQL}
       WHERE id = ? AND verdict IN ('checking', 'accepted')`,
    )
    .bind(JSON.stringify(reasons), c.was?.verified_at ?? null, c.id);
}

/**
 * Accepted results whose website write did nothing because another run gave the government a
 * website after this run read it: ranked again, against the website that stands now. Parker AZ,
 * 2026-11-28: its county's page took the website four seconds before the town's own site was
 * accepted by an overlapping run, whose snapshot still said "no website", so the better-ranked
 * site was never compared and the county's page stayed. Guarded on the website read here, so a
 * third run's newer choice stands. Returns how many took the website.
 */
async function overtakeRacedWebsites(
  db: D1Database,
  unwritten: readonly CheckResult[],
  before: ReadonlyMap<string, GovernmentRow>,
  doneIso: string,
): Promise<number> {
  if (unwritten.length === 0) return 0;
  const ids = [...new Set(unwritten.map((r) => r.candidate.government_id))];
  const now = await loadGovernments(db, ids);
  const best = new Map<string, { r: CheckResult; gov: GovernmentRow; rank: number }>();
  for (const r of unwritten) {
    const id = r.candidate.government_id;
    const gov = now.get(id);
    if (!gov || gov.website_candidate_id === null) continue;
    // Unchanged since the snapshot: the write already compared them. The same candidate at another
    // address is a change: it may have been accepted again on a worse page.
    const was = before.get(id);
    if (
      gov.website_candidate_id === was?.website_candidate_id &&
      gov.website_url === was.website_url
    )
      continue;
    const rank = acceptedRank(r, gov);
    if (rank > Math.max(currentRank(gov), best.get(id)?.rank ?? -1)) best.set(id, { r, gov, rank });
  }
  if (best.size === 0) return 0;
  const written = await db.batch(
    [...best.values()].map(({ r, gov }) =>
      db
        .prepare(
          `UPDATE government_websites SET website_url = ?, candidate_id = ?, checked_at = ?,
             updated_at = ?
           WHERE government_id = ? AND candidate_id = ? AND website_url IS ? AND status = 'found'
             AND EXISTS (SELECT 1 FROM website_candidates c
                         WHERE c.id = ? AND c.verdict = 'accepted')`,
        )
        .bind(
          websiteUrlFor(r.page, { url: r.candidate.url, gov }),
          r.candidate.id,
          doneIso,
          doneIso,
          gov.id,
          gov.website_candidate_id,
          gov.website_url ?? null,
          r.candidate.id,
        ),
    ),
  );
  return written.filter((w) => (w.meta?.changes ?? 0) > 0).length;
}

/**
 * What the last page we stored of an address, before this check's own, shows of a new owner: read
 * for a front page that now serves nothing. The copy the candidate points at, or, when that one is
 * as empty (an earlier check of ours met it so), the newest one that says anything.
 */
async function lastStoredTraces(bucket: R2Bucket, r: CheckResult): Promise<string[]> {
  const read = async (key: string): Promise<string | null> => {
    const body = (await (await bucket.get(key))?.text()) ?? "";
    return visibleText(body).trim().length >= EMPTY_PAGE_TEXT ? body : null;
  };
  const before = r.candidate.evidence_r2_key;
  let page = before && before !== r.evidenceKey ? await read(before) : null;
  if (page === null) {
    const { objects } = await bucket.list({ prefix: evidencePrefix(r.candidate.id), limit: 50 });
    const newest = objects
      .filter((o) => o.key !== r.evidenceKey && o.key !== before)
      .sort((a, b) => b.uploaded.getTime() - a.uploaded.getTime());
    for (const o of newest.slice(0, MAX_STORED_READ)) {
      page = await read(o.key);
      if (page !== null) break;
    }
  }
  return page === null ? [] : lostAddressTraces(page, r.page.finalUrl);
}
/** Visible characters under which a page says nothing (assessHomepage's empty_page). */
const EMPTY_PAGE_TEXT = 200;
const MAX_STORED_READ = 5;

/**
 * The .gov this very batch accepted for a government, when there is one: it takes the website. Only
 * one whose page was asked for: an acceptance carried over without a request is not written as new.
 */
const govAcceptedHere = (results: readonly CheckResult[], governmentId: string): boolean =>
  results.some(
    (r) =>
      r.candidate.government_id === governmentId &&
      r.assessment.verdict === "accepted" &&
      !r.page.notAsked &&
      !r.page.robots &&
      !r.page.outOfTime &&
      isOnGov(r.page.finalUrl),
  );

/**
 * Turns down a page that someone else took over (lost-address.ts), only where a .gov stands in for
 * it: one this batch accepts, the one chooseAlternates promotes in this very write, or the website
 * already shown. A page nobody read (a wall, robots.txt, no answer) passes through, and so does the
 * government with no .gov ready, whose website stays.
 */
export async function applyLostAddressGuard(
  db: D1Database,
  bucket: R2Bucket,
  govs: ReadonlyMap<string, GovernmentRow>,
  results: readonly CheckResult[],
): Promise<CheckResult[]> {
  const out = [...results];
  const isCurrent = (r: CheckResult) =>
    govs.get(r.candidate.government_id)?.website_candidate_id === r.candidate.id;
  const wasRead = (r: CheckResult) =>
    r.page.status !== null &&
    r.page.status < 300 &&
    !r.assessment.reasons.some((x) => x.startsWith("blocked:"));
  const turnedDown = (r: CheckResult, traces: readonly string[]): CheckResult => ({
    ...r,
    assessment: {
      ...r.assessment,
      verdict: "rejected",
      score: 0,
      reasons: [
        LOST_ADDRESS,
        ...traces.map((t) => `${LOST_TRACE}${t}`),
        ...r.assessment.reasons.filter((x) => x !== "empty_page" && !VOUCHED.includes(x)),
      ],
    },
  });

  // The websites shown first: whether one goes decides about its government's other addresses.
  const gone = new Map<string, { host: string | null; traces: string[] }>();
  for (const [i, r] of results.entries()) {
    const { page, assessment: a, candidate: c } = r;
    // Only the path that verified a website can withdraw it (writeResults).
    if (!isCurrent(r) || !wasRead(r) || checkMethod(c.reasons) !== r.via) continue;
    let traces: string[] = [];
    if (a.verdict === "accepted") traces = lostAddressTraces(page.body ?? "", page.finalUrl);
    else if (a.verdict === "inconclusive" && a.reasons[0] === "empty_page") {
      traces = await lastStoredTraces(bucket, r);
      if (traces.length > 0) traces = ["empty_now", ...traces];
    }
    if (traces.length === 0) continue;
    // A third address accepted in this batch could take the website before the .gov does: the next
    // check, without it, decides.
    const third = results.some(
      (x) =>
        x !== r &&
        x.candidate.government_id === c.government_id &&
        x.assessment.verdict === "accepted" &&
        !isOnGov(x.page.finalUrl) &&
        bareHost(x.page.finalUrl) !== bareHost(page.finalUrl) &&
        lostAddressTraces(x.page.body ?? "", x.page.finalUrl).length === 0,
    );
    if (third) continue;
    const down = turnedDown(r, traces);
    if (!govAcceptedHere(results, c.government_id)) {
      const losing = new Map([[c.government_id, c.id]]);
      const batch = results.map((x) => (x === r ? down : x));
      const plan = await chooseAlternates(db, govs, losing, condemnedBy(batch, losing));
      if (!isOnGov(plan.get(c.government_id)?.promote?.url)) continue;
    }
    out[i] = down;
    gone.set(c.government_id, { host: bareHost(page.finalUrl), traces });
  }
  for (const [i, r] of results.entries()) {
    const { page, assessment: a, candidate: c } = r;
    if (isCurrent(r) || !wasRead(r) || a.verdict !== "accepted" || isOnGov(page.finalUrl)) continue;
    const lost = gone.get(c.government_id);
    // The .gov shown now stands in too, unless this batch withdraws it.
    const shown = results.find(
      (x) => isCurrent(x) && x.candidate.government_id === c.government_id,
    );
    const stands =
      isOnGov(govs.get(c.government_id)?.website_url) &&
      !(shown && withdrawsWebsite(shown.assessment));
    if (!lost && !stands) continue;
    // Another listing of the site just turned down is the same site, whatever page it lists.
    const traces =
      lost && lost.host === bareHost(page.finalUrl)
        ? lost.traces
        : lostAddressTraces(page.body ?? "", page.finalUrl);
    if (traces.length > 0) out[i] = turnedDown(r, traces);
  }
  return out;
}

/** What this batch's own verdicts say against the other candidates of governments losing their website. */
function condemnedBy(
  results: readonly CheckResult[],
  losing: ReadonlyMap<string, number>,
): Condemned[] {
  const condemned: Condemned[] = [];
  for (const r of results) {
    const { candidate: c, assessment: a } = r;
    if (a.verdict === "accepted" || !losing.has(c.government_id)) continue;
    // A page this run read and turned down on its own site, or found dead, condemns its copies
    // (www.coeymans.gov dead with coeymans.gov; a content farm on the old domain serves every
    // path). An off-site landing (often the town's new domain) or an unread page says nothing
    // about the site's other pages: only its own URL is kept from being chosen.
    const offSite = a.reasons[0]?.startsWith(OFF_SITE) === true;
    const unread = a.reasons.some((x) => UNREAD_PREFIXES.some((p) => x.startsWith(p)));
    if (!offSite && !(a.verdict === "inconclusive" && unread))
      condemned.push({ ...c, ownHostLanding: true });
    else condemned.push({ ...c, scope: "page" });
  }
  return condemned;
}

/** Records each result: the candidate's verdict, the government's website, siblings, the log. */
async function writeResults(
  db: D1Database,
  checked: readonly CheckResult[],
  govs: ReadonlyMap<string, GovernmentRow>,
  doneIso: string,
  summary: VerifySummary,
  /** False when a person asked for these checks by id: they decide, so no cap (heldWithdrawals). */
  capped = true,
): Promise<void> {
  const results = capped ? await turnDownPeerMoves(db, checked, govs) : checked;
  const peerMoves = new Set(results.filter((r, i) => r !== checked[i]));
  const stmts: D1PreparedStatement[] = [];
  // Indexes of the governments updates whose effect we count from the batch results.
  const foundAt: number[] = [];
  // The accepted result each of those writes is for (overtakeRacedWebsites).
  const foundFor: CheckResult[] = [];
  const withdrawnAt: number[] = [];
  // Other verdicts first (a withdrawal must land before a rival can take over), then the
  // accepted ones best-ranked first: of several accepted candidates of one government in this
  // batch, the best writes first and takes the website (the SQL keeps the first).
  const orderOf = (r: CheckResult): number => {
    if (r.assessment.verdict !== "accepted") return -1;
    const gov = govs.get(r.candidate.government_id);
    return gov ? 5 - acceptedRank(r, gov) : 5;
  };
  const ordered = [...results].sort((a, b) => orderOf(a) - orderOf(b));
  // A website withdrawn below goes to another accepted candidate of the government, if it has
  // one (Coeymans NY kept an accepted coeymans.gov unused after its old .org died). From the
  // snapshot, like the "keep" branch; the writes are guarded in SQL.
  const losing = new Map<string, number>();
  const deferred = await deferredWithdrawals(db, results, govs, doneIso);
  const withdrawing = results.filter((r) => {
    const { candidate: c, assessment: a } = r;
    if (govs.get(c.government_id)?.website_candidate_id !== c.id) return false;
    if (!withdrawsWebsite(a) || deferred.has(c.id)) return false;
    return checkMethod(c.reasons) === r.via; // else kept below
  });
  const byRule = withdrawing.filter((r) => !peerMoves.has(r));
  const held = capped ? await heldWithdrawals(db, byRule, doneIso) : new Set<number>();
  for (const r of withdrawing) if (peerMoves.has(r)) held.add(r.candidate.id);
  for (const { candidate: c } of withdrawing)
    if (!held.has(c.id)) losing.set(c.government_id, c.id);
  const condemned = condemnedBy(results, losing);
  const alternates = await chooseAlternates(db, govs, losing, condemned);
  for (const r of ordered) {
    const { candidate: c, page, assessment: a } = r;
    // A page rejected for its host or title keeps no reason that names the wall.
    const refused =
      isRefused(r.assessment) || (page.status !== null && isRefusalStatus(page.status));
    if (!page.notAsked && !page.robots && page.status !== null && (refused || page.status < 500))
      await noteSiteAnswer(db, {
        url: page.finalUrl,
        reader: r.via === "worker" ? "worker" : "outside",
        refused,
        at: doneIso,
        status: page.status,
      });
    if (page.refusedNow)
      await noteSiteAnswer(db, {
        url: page.refusedNow,
        reader: "worker",
        refused: true,
        at: doneIso,
      });
    if (page.refusedToo)
      await noteSiteAnswer(db, {
        ...page.refusedToo,
        reader: "worker",
        refused: true,
        at: doneIso,
      });
    const gov = govs.get(c.government_id);
    const current = gov?.website_candidate_id === c.id;
    if (page.robots || page.outOfTime || (page.notAsked && (c.was || current))) {
      // Not read, so nothing is known that was not known before: the row says what it said, dated
      // by the check that did read it, and so does the website it may be. A row never decided is
      // undecided when robots.txt closes it, and still waits when the run's time was up. The log
      // row is what keeps the next claims away (ROBOTS_RETRY_DAYS).
      const reasons = parseReasons(c.reasons).filter((x) => !x.startsWith(ROBOTS_NO));
      if (page.robots) {
        summary.blockedByRobots++;
        reasons.push(`${ROBOTS_NO}${page.robots.reason}`);
        stmts.push(robotsBlockedRow(db, c, r.via, page.robots, doneIso));
      } else if (page.notAsked) {
        summary.notAsked++;
        (summary.notAskedIds ??= []).push(c.id);
      } else summary.outOfTime++;
      const undecided = page.robots
        ? { verdict: a.verdict, verified_at: doneIso, reasons: JSON.stringify(a.reasons) }
        : { verdict: "pending", verified_at: null, reasons: c.reasons };
      // The current website, claimed by a run that died: what it said is gone, but it stood.
      const was = c.was ?? (current ? { verdict: "accepted", verified_at: null } : undefined);
      const kept = page.notAsked
        ? JSON.stringify(
            withRetry(
              // Its date is no refusal's, so the row is none (site-refusals.ts).
              page.notAsked.until === null
                ? [...unmarked(c.reasons, NOT_ASKED), NOT_ASKED]
                : c.reasons,
              retryAfterRefusal(page.notAsked, doneIso),
            ),
          )
        : c.reasons;
      const row = was
        ? { ...was, reasons: page.robots ? JSON.stringify(reasons) : kept }
        : undecided;
      stmts.push(
        db
          .prepare(
            `UPDATE website_candidates SET verdict = ?, reasons = ?,
               verified_at = ${current ? LAST_CONFIRMED_SQL : "?"}
             WHERE id = ? AND verdict = 'checking'`,
          )
          .bind(row.verdict, row.reasons, row.verified_at, c.id),
      );
      continue;
    }
    summary.checked++;
    summary.verdicts[a.verdict] = (summary.verdicts[a.verdict] ?? 0) + 1;
    const verifiedVia = checkMethod(c.reasons);
    const retryLater = deferred.has(c.id);
    if (held.has(c.id)) {
      // Past the day's cap, or a move onto another government's website (turnDownPeerMoves): the
      // website and its accepted verdict stay as they were, marked HELD_BY_CAP. The next check that decides it writes its own reasons over the mark; one that
      // decides nothing (`kept`, or a page it could not read) leaves it, so the hold stays on the
      // list (14-websites-held).
      summary.held++;
      stmts.push(
        // Not before its next re-check age: it waits for a person (heldWithdrawals).
        keptRow(db, c, daysFrom(doneIso, RECHECK_AFTER_DAYS.accepted), HELD_BY_CAP),
        flowRun(db, r, doneIso, HELD_BY_CAP),
        withdrawalRow(db, r, "held", doneIso),
      );
      continue;
    }
    if (current && a.verdict !== "accepted" && (verifiedVia !== r.via || retryLater)) {
      // A failure through another path than the one that verified this website says more about
      // that path (a Worker timing out on a site that loads from elsewhere) than about the site:
      // keep the website, log the attempt. Only the verifying path can withdraw it. A first
      // transient failure (a timeout) is kept the same way, until a second one hours later.
      summary.kept++;
      // A transient failure is due again after RETRY_GAP_MS, inside the window in which a second
      // failure counts.
      const retryAt = retryLater
        ? new Date(Date.parse(doneIso) + RETRY_GAP_MS).toISOString()
        : daysFrom(doneIso, isRefused(a) ? REFUSAL_RETRY_DAYS : KEPT_RETRY_DAYS);
      // The outside checker's website, tried by the Worker: refused, it is the Worker's from now
      // on; answered, the refusal is over.
      const worker = r.via === "worker" && verifiedVia !== r.via;
      const answered = page.status !== null && page.status < 500;
      stmts.push(
        worker && isRefused(a)
          ? keptRow(db, c, retryAt, REFUSED_WORKER)
          : keptRow(
              db,
              worker && answered ? { ...c, reasons: withoutMark(c.reasons, REFUSED_WORKER) } : c,
              retryAt,
            ),
        flowRun(db, r, doneIso, retryLater ? DEFERRED_FAILURE : `kept:verified_via_${verifiedVia}`),
      );
      continue;
    }
    // A lost address goes only while the .gov that replaces it is still accepted: another run may
    // have claimed it since the plan was made. Then nothing is written, and the next check decides.
    // One this batch accepts needs no such wait: its own write follows here.
    const waits =
      current && a.reasons[0] === LOST_ADDRESS && !govAcceptedHere(results, c.government_id);
    const only: Condition = waits
      ? {
          sql: ` AND EXISTS (SELECT 1 FROM website_candidates s WHERE s.id = ? AND s.verdict = 'accepted')`,
          binds: [alternates.get(c.government_id)?.promote?.candidate.id ?? null],
        }
      : ALWAYS;
    // The website stays although its page could not be read (a wall): its date stays too.
    const unread = current && a.verdict !== "accepted" && !withdrawsWebsite(a);
    const marks = unread
      ? [
          ...(parseReasons(c.reasons).includes(HELD_BY_CAP) ? [HELD_BY_CAP] : []),
          `${RETRY_AFTER}${daysFrom(doneIso, RECHECK_AFTER_DAYS.retry)}`,
        ]
      : [];
    stmts.push(
      db
        .prepare(
          `UPDATE website_candidates SET verdict = ?,
             verified_at = ${unread ? LAST_CONFIRMED_SQL : "?"}, http_status = ?,
             final_url = ?, page_title = ?, score = ?, reasons = ?, evidence_r2_key = ?
           WHERE id = ?${only.sql}`,
        )
        .bind(
          a.verdict,
          unread ? (c.was?.verified_at ?? null) : doneIso,
          page.status,
          page.status === null ? null : page.finalUrl,
          a.title,
          a.score,
          JSON.stringify([...a.reasons, ...marks]),
          r.evidenceKey,
          c.id,
          ...only.binds,
        ),
    );
    if (a.verdict === "accepted") {
      // First accepted candidate wins; a re-check of the current one refreshes its URL. A rival
      // whose host reads more as the government's own (greenvillecountysc.gov over ggsc.gov,
      // webercountyutah.gov over webercountyem.gov) replaces the current website, so a county's
      // department domain that happened to be verified first does not keep it.
      const rival =
        gov !== undefined &&
        gov.website_candidate_id !== null &&
        gov.website_candidate_id !== c.id &&
        acceptedRank(r, gov) > currentRank(gov);
      if (current && gov?.website_url) {
        const now = websiteUrlFor(page, { url: c.url, gov });
        const moved = movedHosts(gov.website_url, now);
        // Before the write it reports, and only if that write will find the website it replaces.
        if (moved)
          stmts.push(
            db
              .prepare(
                `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
                 SELECT ?, ?, 'moved', ?, ?, ? FROM government_websites
                 WHERE government_id = ? AND candidate_id = ? AND website_url = ?
                   AND status = 'found'`,
              )
              .bind(
                MOVED_FLOW,
                c.government_id,
                r.via,
                JSON.stringify({
                  candidate_id: c.id,
                  ...moved,
                  from_url: gov.website_url,
                  to_url: now,
                }),
                doneIso,
                c.government_id,
                c.id,
                gov.website_url,
              ),
          );
      }
      stmts.push(
        db
          .prepare(
            `INSERT INTO government_websites
               (government_id, website_url, status, candidate_id, checked_at, updated_at)
             VALUES (?1, ?2, 'found', ?3, ?4, ?4)
             ON CONFLICT (government_id) DO UPDATE SET website_url = excluded.website_url,
               status = 'found', candidate_id = excluded.candidate_id,
               checked_at = excluded.checked_at, updated_at = excluded.updated_at
             WHERE government_websites.status <> 'found'
                OR government_websites.candidate_id = excluded.candidate_id
                -- A better-ranked rival of the website this run read (rankings above).
                OR (?5 = 1 AND government_websites.candidate_id = ?6)
                -- The current website's own candidate no longer stands (its re-check failed
                -- earlier in this batch or in a run that saw an older state): this one takes over.
                OR NOT EXISTS (SELECT 1 FROM website_candidates cur
                               WHERE cur.id = government_websites.candidate_id
                                 AND cur.verdict IN ('accepted', 'checking'))`,
          )
          .bind(
            c.government_id,
            websiteUrlFor(page, gov ? { url: c.url, gov } : undefined),
            c.id,
            doneIso,
            rival ? 1 : 0,
            gov?.website_candidate_id ?? null,
          ),
      );
      foundAt.push(stmts.length - 1);
      foundFor.push(r);
    } else if (withdrawsWebsite(a)) {
      // Decided in SQL (`candidate_id = ?`), not from `gov`: that snapshot was read when the run
      // claimed its batch, and another run may have made this candidate the website since. On
      // 2026-10-14 two NY towns kept a county homepage that way: a concurrent run re-accepted
      // it after this run's snapshot, so its later failures took the "keep" branch below.
      stmts.push(
        db
          .prepare(
            `UPDATE government_websites SET website_url = NULL, status = 'unresolved',
               candidate_id = NULL, checked_at = ?, updated_at = ?
             WHERE government_id = ? AND candidate_id = ?${only.sql}`,
          )
          .bind(doneIso, doneIso, c.government_id, c.id, ...only.binds),
      );
      withdrawnAt.push(stmts.length - 1);
      if (capped && losing.get(c.government_id) === c.id && judgedByRule(r))
        stmts.push(withdrawalRow(db, r, "withdrawn", doneIso, only));
    }
    if (!withdrawsWebsite(a) || gov?.website_candidate_id !== c.id) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO government_websites (government_id, checked_at, updated_at)
             VALUES (?1, ?2, ?2)
             ON CONFLICT (government_id) DO UPDATE SET checked_at = excluded.checked_at`,
          )
          .bind(c.government_id, doneIso),
      );
    }
    // The same site listed again for this government (another source, http/https, www.,
    // trailing slash) gets this verdict without another fetch. Not across www. for a government
    // with a host-only audit: its www. and bare hosts serve different sites (AUDIT_HOST_ONLY), so
    // each spelling gets its own check.
    stmts.push(
      db
        .prepare(
          `UPDATE website_candidates SET verdict = ?, verified_at = ?, http_status = ?,
             final_url = ?, page_title = ?, score = ?, reasons = ?, evidence_r2_key = ?
           WHERE government_id = ? AND verdict = 'pending' AND id <> ? AND ${SITE_KEY_SQL} = ?
             AND (${EXACT_SITE_KEY_SQL} = ? OR NOT EXISTS (
               SELECT 1 FROM website_candidates h WHERE h.government_id = ?
                 AND h.verdict = 'rejected' AND h.reasons LIKE '%"${AUDIT_HOST_ONLY}"%'))
             AND source NOT IN (SELECT value FROM json_each(?))${only.sql}`,
        )
        .bind(
          a.verdict,
          doneIso,
          page.status,
          page.status === null ? null : page.finalUrl,
          a.title,
          a.score,
          JSON.stringify([`same_site_as:${c.id}`, ...a.reasons]),
          r.evidenceKey,
          c.government_id,
          c.id,
          siteKey(c.url),
          exactSiteKey(c.url),
          c.government_id,
          // Not carried to a pending sibling whose source's own rule would judge this page
          // differently (a blocked page for a CISA registration, an inconclusive one for
          // research): it gets its own check, where that rule applies.
          // A listing doubt another source's check left standing is the directory's to
          // re-examine (followCivicLink), so a pending directory copy gets its own check too.
          JSON.stringify(
            OWN_RULE_SOURCES.filter(
              (s) =>
                acceptOnSource(s, a).verdict !== a.verdict ||
                (s === "directory" &&
                  r.candidate.source !== "directory" &&
                  a.reasons.some((x) => LISTING_DOUBTS.includes(x))),
            ),
          ),
          ...only.binds,
        ),
    );
    // A page on another body's site named the government's own website: a lead, never an
    // acceptance. The cron checks it like any guess once the government has no website.
    const ownSite = a.reasons.find((x) => x.startsWith(OWN_SITE))?.slice(OWN_SITE.length);
    const lead = ownSite ? normalizeCandidateUrl(ownSite) : null;
    if (lead)
      stmts.push(
        db
          .prepare(
            `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT (government_id, url) DO NOTHING`,
          )
          .bind(c.government_id, lead, PROBE_SOURCE, `${HOSTED_PAGE_REF}${c.id}`, doneIso),
      );
    stmts.push(flowRun(db, r, doneIso, null, only));
  }
  if (stmts.length === 0) return;
  // After the withdrawals and the accepted writes: a candidate accepted in this batch has
  // already taken the website, and the promotion then writes nothing.
  const { promotedAt, recheckAt } = pushPromotions(
    db,
    stmts,
    alternates,
    losing,
    doneIso,
    "verify",
  );
  // Last: a candidate rejected here may let two "no website" publishers confirm it; one that
  // stays inconclusive holds that back; a withdrawn website falls back to what absences say.
  stmts.push(
    refreshNoneStatusStatement(
      db,
      results.map((r) => r.candidate.government_id),
      doneIso,
    ),
  );
  const written = await db.batch(stmts);
  const changed = (i: number) => (written[i]?.meta?.changes ?? 0) > 0;
  summary.websitesFound += foundAt.filter(changed).length;
  summary.websitesFound += await overtakeRacedWebsites(
    db,
    foundFor.filter((_, i) => !changed(foundAt[i]!)),
    govs,
    doneIso,
  );
  summary.websitesWithdrawn += withdrawnAt.filter(changed).length;
  summary.websitesPromoted += promotedAt.filter(changed).length;
  summary.alternatesRechecked += recheckAt.filter(changed).length;
}

/** A page fetched outside Cloudflare for one candidate (scripts/verify-external.mjs). */
export interface ExternalPage {
  candidateId: number;
  page: FetchedPage;
  /** The page is the `www.` twin's: the listed host itself never answered. */
  twin?: boolean;
}

/** Most pages one external report may carry (keeps one request inside a Worker's budget). */
export const MAX_EXTERNAL_PAGES = 25;

/** flow_runs.status of a fetch robots.txt did not allow (this job, scripts/verify-external.mjs). */
export const ROBOTS_BLOCKED_STATUS = "blocked_by_robots";
/**
 * Why robots.txt kept the external checker from fetching a page: a rule disallows it (on the
 * page or on a redirect hop), the file answered 5xx (RFC 9309: unreachable means disallow all),
 * or its Crawl-delay is longer than a run honours (lib/polite.mjs MAX_CRAWL_DELAY_MS).
 */
export const ROBOTS_BLOCK_REASONS = [
  "disallowed",
  "robots_unreachable",
  "crawl_delay",
] as const satisfies readonly RobotsRefusal[];
export type RobotsBlockReason = (typeof ROBOTS_BLOCK_REASONS)[number];

/** A candidate whose page the external checker did not fetch because robots.txt said no. */
export interface RobotsBlocked {
  candidateId: number;
  reason: RobotsBlockReason;
  /** The URL robots.txt disallowed: the candidate's own, or a redirect hop's. */
  blockedUrl: string | null;
}

/**
 * Judges pages fetched somewhere a Worker cannot reach from (sites that block or time out on
 * Cloudflare's network) with the same rules and the same writes as the cron, adding the
 * reason `via:<where>`. Only pages that got an HTTP answer are accepted as input: a network
 * failure on the fetching side says nothing about the site.
 */
export async function recordExternalPages(
  db: D1Database,
  bucket: R2Bucket,
  pages: readonly ExternalPage[],
  via: string,
  now: () => Date = () => new Date(),
  /** Candidates this run tried but got no HTTP answer for: logged, verdicts untouched. */
  noAnswer: readonly number[] = [],
  /** Candidates robots.txt kept this run from fetching: logged, verdicts untouched. */
  robotsBlocked: readonly RobotsBlocked[] = [],
): Promise<VerifySummary> {
  const summary: VerifySummary = {
    checked: 0,
    verdicts: {},
    websitesFound: 0,
    websitesWithdrawn: 0,
    websitesPromoted: 0,
    alternatesRechecked: 0,
    reclaimed: 0,
    rechecked: 0,
    kept: 0,
    held: 0,
    noAnswer: 0,
    blockedByRobots: 0,
    outOfTime: 0,
    notAsked: 0,
  };
  const usable = pages.filter((p) => p.page.status !== null && p.page.body !== null);
  if (usable.length === 0 && noAnswer.length === 0 && robotsBlocked.length === 0) return summary;
  const ids = [
    ...new Set([
      ...usable.map((p) => p.candidateId),
      ...noAnswer,
      ...robotsBlocked.map((b) => b.candidateId),
    ]),
  ];
  const rows = (
    await selectByIds<ClaimedCandidate, number>(db, "website_candidates", RETURNED, ids)
  ).filter((r) => !(r.reasons ?? "").includes(`"${AUDIT_PREFIX}`));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const govs = await loadGovernments(
    db,
    rows.map((r) => r.government_id),
  );
  const at = now();
  const results: CheckResult[] = [];
  const silent = [...noAnswer];
  for (const { candidateId, page, twin } of usable) {
    const c = byId.get(candidateId);
    const gov = c && govs.get(c.government_id);
    const url = c && normalizeCandidateUrl(c.url);
    if (!c || !gov || !url) continue;
    // A twin can answer for the listed address, never against it: a parked or foreign one leaves
    // the listed host at "no answer".
    if (twin && assessHomepage(gov, page).verdict === "rejected") {
      silent.push(candidateId);
      continue;
    }
    results.push(await assessAndStore(c, gov, url, page, bucket, at, via));
  }
  await writeResults(
    db,
    await applyLostAddressGuard(
      db,
      bucket,
      govs,
      await applyPeerSiteGuard(
        db,
        await applyCountyGuard(db, await applyParkedGuard(db, results, govs), govs),
        govs,
      ),
    ),
    govs,
    at.toISOString(),
    summary,
  );
  // The attempt is history worth keeping (a re-run skips it for a while), but a failure on the
  // fetching side says nothing about the site, so no verdict changes.
  const tried = silent.map((id) => byId.get(id)).filter((c) => c !== undefined);
  if (tried.length > 0) {
    await db.batch(
      tried.map((c) =>
        db
          .prepare(
            `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
             VALUES (?, ?, 'no_answer', ?, 'no_answer', ?, ?, ?)`,
          )
          .bind(
            WEBSITE_VERIFY_FLOW,
            c.government_id,
            via,
            c.url,
            JSON.stringify({ candidate_id: c.id, source: c.source }),
            at.toISOString(),
          ),
      ),
    );
    summary.noAnswer = tried.length;
  }
  // Not fetched at all: robots.txt said no. Logged so a re-run skips it for a while, and never
  // read as "no answer" (acceptUnloadable): the site was not asked, so it said nothing.
  const blocked = robotsBlocked
    .map((b) => ({ b, c: byId.get(b.candidateId) }))
    .filter((x): x is { b: RobotsBlocked; c: ClaimedCandidate } => x.c !== undefined);
  if (blocked.length > 0) {
    await db.batch(blocked.map(({ b, c }) => robotsBlockedRow(db, c, via, b, at.toISOString())));
    summary.blockedByRobots = blocked.length;
  }
  return summary;
}

/** What the external checker should fetch next. */
export interface ExternalQueueItem {
  id: number;
  url: string;
  /** The address to fetch: the last landing URL for a government's current website. */
  fetch_url: string;
  /** Whether the `www.` twin may stand in when the host does not connect (fetchCandidate's rule). */
  www_twin: boolean;
  source: string;
  government: string;
  state: string;
}

/** An external attempt (answered or not) is not repeated for this many days. */
export const EXTERNAL_RETRY_DAYS = 7;

/**
 * The external checker's work, paged by candidate id:
 *  - candidates of governments still without a website whose last check failed in a way that
 *    may be Cloudflare's network rather than the site (an empty shell, a timeout, a
 *    connection/TLS failure, any 5xx), unless tried from outside in the last EXTERNAL_RETRY_DAYS
 *    (an answer, a logged `no_answer`, or robots.txt saying no);
 *  - websites verified from outside (`via:container`) that are due their re-check: the Worker
 *    leaves them alone, since it could not reach them in the first place (an outside attempt in
 *    the last EXTERNAL_RETRY_DAYS that got no answer or that robots.txt refused waits too);
 *  - websites accepted as unloadable (UNLOADABLE_REASON) due their shorter re-check: the outside
 *    attempt is half the evidence for keeping them.
 * Never a site that refused the Worker (401, 403, 429, 451, a challenge page): asking from here
 * would be a way around its block. One that refused this checker waits REFUSAL_RETRY_DAYS
 * (site-refusals.ts).
 * The weekly scope (scripts/external-weekly.mjs) is the first kind only, and of it a registered
 * .gov (cisa_dotgov, or another source's listing of the same site: one fetch serves both, and only
 * the first keeps the plain reason) or an address that sent the Worker a 520 or 526.
 */
export async function externalQueue(
  db: D1Database,
  afterId: number,
  limit: number,
  now: Date = new Date(),
  scope?: typeof EXTERNAL_WEEKLY_SCOPE,
): Promise<ExternalQueueItem[]> {
  const day = 24 * 60 * 60 * 1000;
  const retryDays = scope ? EXTERNAL_WEEKLY_RETRY_DAYS : EXTERNAL_RETRY_DAYS;
  const retryAfter = new Date(now.getTime() - retryDays * day).toISOString();
  const staleBefore = new Date(now.getTime() - RECHECK_AFTER_DAYS.accepted * day).toISOString();
  const query = db.prepare(
    `SELECT c.id, c.government_id, c.url, c.source, g.name AS government, g.state,
              w.candidate_id IS NULL AND NOT EXISTS (
                SELECT 1 FROM website_candidates h
                WHERE h.government_id = c.government_id AND h.verdict = 'rejected'
                  AND h.reasons LIKE '%"${AUDIT_HOST_ONLY}"%') AS www_twin,
              CASE WHEN w.candidate_id = c.id AND c.final_url IS NOT NULL
                   THEN c.final_url ELSE c.url END AS fetch_url
       FROM website_candidates c JOIN governments g ON g.id = c.government_id
       LEFT JOIN government_websites w ON w.government_id = g.id
       WHERE c.id > ?1 AND g.is_active = 1${
         scope
           ? `
         AND c.verdict IN ('inconclusive', 'unreachable')
         AND (c.source = '${CISA_SOURCE}' OR c.reasons LIKE '["http_520"%'
              OR c.reasons LIKE '["http_526"%'
              OR EXISTS (SELECT 1 FROM website_candidates r
                         WHERE r.government_id = c.government_id AND r.source = '${CISA_SOURCE}'
                           AND ${SITE_KEY_SQL.replace("url", "r.url")}
                             = ${SITE_KEY_SQL.replace("url", "c.url")}))`
           : ""
       }
         AND ((COALESCE(w.status, 'unresolved') <> 'found'
               AND ((c.verdict = 'inconclusive'
                     AND (c.reasons LIKE '["empty_page"%'
                       OR (c.reasons LIKE '["blocked:%'
                           AND (c.reasons LIKE '%"via:container"%'
                                OR NOT ${refusedReasonsSql("c.reasons")}))))
                 OR (c.verdict = 'unreachable'
                     AND (c.reasons LIKE '["network:timeout"%'
                       OR c.reasons LIKE '["network:connection"%'
                       OR c.reasons LIKE '["network:tls"%'
                       OR c.reasons GLOB '[[]"http_5[0-9][0-9]"*')))
               AND NOT (c.reasons LIKE '%"via:container"%' AND c.verified_at > ?2)
               AND NOT EXISTS (SELECT 1 FROM flow_runs f
                               WHERE f.flow = 'website_verify' AND f.subject_id = c.government_id
                                 AND f.status IN ('no_answer', '${ROBOTS_BLOCKED_STATUS}')
                                 AND f.note = c.url
                                 AND f.ran_at > ?2))
           OR (c.verdict = 'accepted' AND c.reasons LIKE '%"via:container"%'
               AND (c.verified_at < ?3 OR c.reasons LIKE '%"${RETRY_AFTER}%')
               AND ${retryIsDue("c.reasons", "?6")}
               AND NOT EXISTS (SELECT 1 FROM flow_runs f
                               WHERE f.flow = 'website_verify' AND f.subject_id = c.government_id
                                 AND f.status IN ('no_answer', '${ROBOTS_BLOCKED_STATUS}')
                                 AND f.note = c.url
                                 AND f.ran_at > ?2))
           OR (c.verdict = 'accepted' AND c.reasons LIKE '%"${UNLOADABLE_REASON}"%'
               AND c.verified_at < ?5 AND ${retryIsDue("c.reasons", "?6")}
               AND NOT EXISTS (SELECT 1 FROM flow_runs f
                               WHERE f.flow = 'website_verify' AND f.subject_id = c.government_id
                                 AND f.status IN ('no_answer', '${ROBOTS_BLOCKED_STATUS}')
                                 AND f.note = c.url
                                 AND f.ran_at > ?2)))
       ORDER BY c.id LIMIT ?4`,
  );
  const wanted = Math.min(Math.max(limit, 1), 500);
  const out: ExternalQueueItem[] = [];
  const open = refusalFilter(db, now);
  const size = Math.max(wanted, QUEUE_PAGE);
  // Page by page: an answer with nothing in it means nothing is left.
  for (let after = afterId; ; ) {
    const { results } = await query
      .bind(
        after,
        retryAfter,
        staleBefore,
        size,
        new Date(now.getTime() - UNLOADABLE_RECHECK_DAYS * day).toISOString(),
        now.toISOString(),
      )
      .all<ExternalQueueItem & { government_id: string }>();
    const rows = await open(
      results,
      (r) => r.government_id,
      (r) => [r.url, r.fetch_url],
    );
    for (const r of rows) {
      out.push({
        id: r.id,
        url: r.url,
        www_twin: Boolean(r.www_twin),
        fetch_url: cleanLandingUrl(r.fetch_url),
        source: r.source,
        government: r.government,
        state: r.state,
      });
      if (out.length === wanted) return out;
    }
    if (results.length < size) return out;
    after = results[results.length - 1]!.id;
  }
}

export interface DateRepair {
  candidate_id: number;
  government_id: string;
  /** The date shown now: of a check that kept the website without confirming it. */
  verified_at: string;
  /** The last check that confirmed it, from the log. */
  confirmed_at: string;
}

/**
 * Current websites dated by a check that kept them without confirming anything (before RETRY_AFTER,
 * such a check moved `verified_at`): the log has a `kept:` row for the candidate after the last
 * check that accepted it, and the date lies between the two (a later one is some other check's). With `apply`, each gets the
 * log's date, and nothing else changes. Returns the rows as they were, so the old dates can be kept.
 */
export async function repairConfirmedDates(db: D1Database, apply: boolean): Promise<DateRepair[]> {
  const { results } = await db
    .prepare(
      `WITH kept AS (
         SELECT CAST(json_extract(detail, '$.candidate_id') AS INTEGER) AS candidate_id,
                MAX(ran_at) AS kept_at
         FROM flow_runs WHERE flow = '${WEBSITE_VERIFY_FLOW}' AND failure_reason LIKE 'kept:%'
         GROUP BY 1),
       dated AS (
         SELECT website_candidates.id AS candidate_id, website_candidates.government_id,
                website_candidates.verified_at, kept.kept_at,
                ${LOGGED_CONFIRMATION_SQL} AS confirmed_at
         FROM kept CROSS JOIN website_candidates ON website_candidates.id = kept.candidate_id
         JOIN government_websites w ON w.government_id = website_candidates.government_id
           AND w.candidate_id = website_candidates.id AND w.status = 'found'
         WHERE website_candidates.verdict = 'accepted')
       SELECT candidate_id, government_id, verified_at, confirmed_at FROM dated
       WHERE verified_at > confirmed_at AND verified_at <= kept_at ORDER BY candidate_id`,
    )
    .all<DateRepair>();
  if (!apply) return results;
  // Only while the row still says what was read: a check that finished since has its own date.
  const updates = results.map((r) =>
    db
      .prepare(
        `UPDATE website_candidates SET verified_at = ?
         WHERE id = ? AND verified_at = ? AND verdict = 'accepted'`,
      )
      .bind(r.confirmed_at, r.candidate_id, r.verified_at),
  );
  for (let i = 0; i < updates.length; i += 50) await db.batch(updates.slice(i, i + 50));
  return results;
}

export interface RefusalMark {
  candidate_id: number;
  government_id: string;
  /** When the site last refused the Worker. */
  refused_at: string;
}

/**
 * Current websites the outside checker read although the site had refused the Worker (before
 * site-refusals.ts). With `apply`, each gets the REFUSED_WORKER mark and the day the Worker may ask
 * again; its address and date stay. Returns the rows, marked ones left out.
 */
export async function markRefusedWorker(db: D1Database, apply: boolean): Promise<RefusalMark[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.government_id, c.url, c.reasons FROM government_websites w
       JOIN website_candidates c ON c.id = w.candidate_id
       WHERE w.status = 'found' AND c.verdict = 'accepted'
         AND c.reasons LIKE '%"via:container"%' AND NOT ${refusedReasonsSql("c.reasons")}
         AND c.reasons NOT LIKE '%"${REFUSED_WORKER}"%'
       ORDER BY c.id`,
    )
    .all<{ id: number; government_id: string; url: string; reasons: string }>();
  const answers = await loadSiteAnswers(
    db,
    results.map((r) => r.government_id),
  );
  const marks = results.flatMap((r) => {
    const refused_at = answers.standing(r.url, "worker");
    return refused_at === null ? [] : [{ ...r, refused_at }];
  });
  if (apply) {
    const updates = marks.map((r) =>
      db
        .prepare(
          `UPDATE website_candidates SET reasons = ?
           WHERE id = ? AND verdict = 'accepted' AND reasons = ?`,
        )
        .bind(
          JSON.stringify(
            withRetry(
              [...parseReasons(r.reasons), REFUSED_WORKER],
              daysFrom(r.refused_at, REFUSAL_RETRY_DAYS),
            ),
          ),
          r.id,
          r.reasons,
        ),
    );
    for (let i = 0; i < updates.length; i += 50) await db.batch(updates.slice(i, i + 50));
  }
  return marks.map((r) => ({
    candidate_id: r.id,
    government_id: r.government_id,
    refused_at: r.refused_at,
  }));
}

/** Most candidates one requeue request may send back. */
export const MAX_REQUEUE = 200;

/** A requeue reason: a short slug saying why, recorded on the candidate and in the log. */
export const REQUEUE_REASON_RE = /^[a-z0-9][a-z0-9_:.-]{0,79}$/;

export interface RequeueSummary {
  requeued: number;
  websitesWithdrawn: number;
  /** Withdrawn websites taken over by another accepted candidate meanwhile. */
  websitesPromoted: number;
  /** Alternates accepted under older rules, sent back to be checked instead of promoted. */
  alternatesRechecked: number;
  /** Ids sent back unchanged: unknown, or not currently accepted. */
  skipped: { id: number; reason: "unknown_candidate" | "not_accepted" }[];
}

/**
 * Sends accepted candidates back to be checked again: after a rule change, or when their
 * acceptance turns out to rest on bad evidence (2026-10-13: a proxy's 503 read as a site
 * blocking bots). Each candidate goes back to `pending` with reason `requeued:<why>`; a
 * government whose website it was loses that website until a check accepts it again; every
 * step is logged in `flow_runs` (status `requeued`, method `admin`). The golden path for what
 * the ops skill once did with hand-written SQL. Only accepted candidates are touched, so a
 * wrong list cannot undo rejections or claims in flight.
 */
export async function requeueCandidates(
  db: D1Database,
  candidateIds: readonly number[],
  reason: string,
  now: Date = new Date(),
): Promise<RequeueSummary> {
  if (!REQUEUE_REASON_RE.test(reason))
    throw new Error(`requeue reason must match ${REQUEUE_REASON_RE}`);
  const ids = [...new Set(candidateIds)].slice(0, MAX_REQUEUE);
  const rows = await selectByIds<
    { id: number; government_id: string; url: string; source: string; verdict: string },
    number
  >(db, "website_candidates", "id, government_id, url, source, verdict", ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const summary: RequeueSummary = {
    requeued: 0,
    websitesWithdrawn: 0,
    websitesPromoted: 0,
    alternatesRechecked: 0,
    skipped: [],
  };
  const eligible = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) summary.skipped.push({ id, reason: "unknown_candidate" });
    else if (r.verdict !== "accepted") summary.skipped.push({ id, reason: "not_accepted" });
    else eligible.push(r);
  }
  if (eligible.length === 0) return summary;

  const at = now.toISOString();
  const govs = await loadGovernments(db, [...new Set(eligible.map((c) => c.government_id))]);
  // A requeued website waits for its re-check; meanwhile another accepted candidate stands in
  // (never a copy of a requeued page: its acceptance is the one in doubt).
  const losing = new Map<string, number>();
  for (const c of eligible)
    if (govs.get(c.government_id)?.website_candidate_id === c.id) losing.set(c.government_id, c.id);
  const alternates = await chooseAlternates(db, govs, losing, eligible);
  const tag = JSON.stringify([`requeued:${reason}`]);
  const stmts: D1PreparedStatement[] = [];
  for (const c of eligible) {
    stmts.push(
      db
        .prepare(
          `UPDATE website_candidates SET verdict = 'pending', reasons = ?
           WHERE id = ? AND verdict = 'accepted'`,
        )
        .bind(tag, c.id),
    );
    const withdraws = govs.get(c.government_id)?.website_candidate_id === c.id;
    if (withdraws) {
      stmts.push(
        db
          .prepare(
            `UPDATE government_websites SET website_url = NULL, status = 'unresolved',
               candidate_id = NULL, checked_at = ?, updated_at = ?
             WHERE government_id = ? AND candidate_id = ?`,
          )
          .bind(at, at, c.government_id, c.id),
      );
      summary.websitesWithdrawn++;
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
           VALUES (?, ?, 'requeued', 'admin', ?, ?, ?, ?)`,
        )
        .bind(
          WEBSITE_VERIFY_FLOW,
          c.government_id,
          `requeued:${reason}`,
          c.url,
          JSON.stringify({ candidate_id: c.id, source: c.source, withdrew_website: withdraws }),
          at,
        ),
    );
    summary.requeued++;
  }
  const { promotedAt, recheckAt } = pushPromotions(db, stmts, alternates, losing, at);
  stmts.push(refreshNoneStatusStatement(db, [...govs.keys()], at));
  const written: D1Result[] = [];
  for (let i = 0; i < stmts.length; i += 90)
    written.push(...(await db.batch(stmts.slice(i, i + 90))));
  const landed = (i: number) => (written[i]?.meta?.changes ?? 0) > 0;
  summary.websitesPromoted = promotedAt.filter(landed).length;
  summary.alternatesRechecked = recheckAt.filter(landed).length;
  return summary;
}

export interface RejectSummary {
  rejected: number;
  websitesWithdrawn: number;
  /** Withdrawn websites taken over by another accepted candidate of the same government. */
  websitesPromoted: number;
  /** Alternates accepted under older rules, sent back to be checked instead of promoted. */
  alternatesRechecked: number;
  skipped: { id: number; reason: string }[];
}

interface Alternate {
  id: number;
  government_id: string;
  url: string;
  final_url: string | null;
  verdict: string;
  reasons: string | null;
  verified_at: string | null;
}

/**
 * When verification's rules last changed in a way that can turn an accepted candidate down
 * (#179 same-name sibling guard, #188 parked/placeholder/content-farm pages, #189 dead-host and
 * new-domain pages; PRs #14 and #31's county-host rules; the 2026-12-18 county card, generated
 * look-alike and peer-site rules; the 2026-12-19 check's county roster card, other-operator
 * listing doubt and venue-title rules; titles read past the first 300,000 characters, which can
 * name a chamber or another government; the 2026-12-22 sweep's other-state and town-for-township
 * rules; set to the day after they were written so nothing checked
 * before their deploy passes as current). An alternate accepted before it is not promoted on that old verdict: it goes
 * back to `pending` (reason `requeued:promotion_recheck`) and the next run, which claims pending
 * candidates of governments without a website, checks it under the current rules. Move this
 * forward whenever such a rule ships.
 */
export const ALTERNATE_RULES_SINCE = "2026-12-23T00:00:00Z";

/** The requeue reason of an alternate sent to be re-checked instead of promoted. */
export const PROMOTION_RECHECK = "requeued:promotion_recheck";

/** Most old-rule alternates of one government sent back at once (best-ranked first). */
const MAX_RECHECK_ALTERNATES = 5;

/**
 * What takes over a withdrawn website: the best alternate accepted under the current rules
 * (ALTERNATE_RULES_SINCE), promoted at once; with none, up to MAX_RECHECK_ALTERNATES accepted
 * under older rules go back to `pending` for the next run to check. A re-check runs from the
 * Worker: one that fails there in a way Cloudflare's network may cause (a block, a timeout, a
 * 5xx) joins the external checker's queue, since the government has no website.
 */
interface AlternatePlan {
  promote: { candidate: Alternate; url: string } | null;
  recheck: Alternate[];
}

/** A candidate losing its standing in this call (rejected, requeued, failed a re-check). */
interface Condemned {
  id: number;
  government_id: string;
  url: string;
  /**
   * What its verdict says about other candidates. `copies` (the default: an audit reject, a
   * requeue, a dead or rejected page): every copy of its page, and of the page it last landed
   * on, is as bad (see addBad). `page`: only its own URL under another spelling (an unread or
   * inconclusive re-check, an off-site landing: the site it now lands on, often the town's new
   * domain, says nothing against the government's other candidates). For `copies` from a
   * re-check, the last landing counts only on the candidate's own host. `host`: as `copies`,
   * but only on its exact host (a host-only audit, AUDIT_HOST_ONLY): www. and the bare host apart.
   */
  scope?: "copies" | "page" | "host";
  ownHostLanding?: boolean;
}

/**
 * For governments about to lose their website (an audit reject, a requeue, a failed re-check),
 * the accepted candidate that takes over: the best websiteRank (the same ranking verification
 * uses between rivals), the oldest on a tie. Never one of the condemned or excluded candidates,
 * nor a copy of a condemned page or of one an audit rejected for that government, now or before
 * (see addBad): a hijacked .gov's other copies (http, www., a deeper path) carry the same bad
 * page, and a dead host's copies are as dead. Returns government id → [candidate, URL to store].
 */
async function chooseAlternates(
  db: D1Database,
  govs: ReadonlyMap<string, GovernmentRow>,
  losing: ReadonlyMap<string, number>,
  condemned: readonly Condemned[],
  /** Also never chosen, without condemning their copies (other non-accepted verdicts). */
  excluded: ReadonlySet<number> = new Set(),
): Promise<Map<string, AlternatePlan>> {
  const out = new Map<string, AlternatePlan>();
  if (losing.size === 0) return out;
  const rows = await selectByIds<Alternate, string>(
    db,
    "website_candidates",
    "id, government_id, url, final_url, verdict, reasons, verified_at",
    [...losing.keys()],
    "government_id",
  );
  const rejectingIds = new Set([...condemned.map((c) => c.id), ...excluded]);
  const condemnedById = new Map(condemned.map((c) => [c.id, c]));
  // A rejected homepage condemns its whole host (a hijacked or parked domain serves the same
  // page at every spelling and path); a rejected deeper page only itself, so a contact card on
  // the government's own host does not block that host's homepage.
  // A host-only audit (AUDIT_HOST_ONLY) condemns only its exact host: those keys carry `=` and
  // keep `www.`, so they never match the other spelling.
  const badHosts = new Set<string>();
  const badSites = new Set<string>();
  const addBad = (govId: string, url: string | null, exact = false) => {
    const u = url === null ? null : normalizeCandidateUrl(url);
    const h = u === null ? null : exact ? exactHost(u) : bareHost(u);
    if (u === null || h === null) return;
    if (/^\/*$/.test(new URL(u).pathname)) badHosts.add(`${govId} ${exact ? "=" : ""}${h}`);
    else badSites.add(auditKey(govId, u, exact));
  };
  const storedBareHost = (url: string) => {
    const u = normalizeCandidateUrl(url);
    return u === null ? null : bareHost(u);
  };
  const isBad = (govId: string, url: string | null) => {
    const u = url === null ? null : normalizeCandidateUrl(url);
    const h = u === null ? null : bareHost(u);
    if (u === null || h === null) return false;
    return (
      badHosts.has(`${govId} ${h}`) ||
      badHosts.has(`${govId} =${exactHost(u)}`) ||
      auditLookupKeys(govId, u).some((k) => badSites.has(k))
    );
  };
  const finalOf = new Map(rows.map((r) => [r.id, r.final_url]));
  for (const c of condemned) {
    if (c.scope === "page") {
      const u = normalizeCandidateUrl(c.url);
      if (u !== null) badSites.add(`${c.government_id} ${siteKey(u)}`);
      continue;
    }
    const exact = c.scope === "host";
    addBad(c.government_id, c.url, exact);
    const landing = finalOf.get(c.id) ?? null;
    const own = landing !== null && storedBareHost(landing) === storedBareHost(c.url);
    if (!c.ownHostLanding || own) addBad(c.government_id, landing, exact);
  }
  for (const r of rows) {
    if (!condemnedById.has(r.id) && (r.reasons ?? "").includes(`"${AUDIT_PREFIX}`)) {
      const exact = isHostOnlyAudit(r.reasons);
      addBad(r.government_id, r.url, exact);
      addBad(r.government_id, r.final_url, exact);
    }
  }
  const ranked = new Map<string, { candidate: Alternate; url: string; rank: number }[]>();
  for (const r of rows) {
    const gov = govs.get(r.government_id);
    if (!gov || r.verdict !== "accepted" || rejectingIds.has(r.id)) continue;
    if ((r.reasons ?? "").includes(`"${AUDIT_PREFIX}`)) continue;
    if (isBad(r.government_id, r.url) || isBad(r.government_id, r.final_url)) continue;
    const url = websiteUrlFor(
      {
        status: null,
        finalUrl: r.final_url ?? normalizeCandidateUrl(r.url) ?? r.url,
        contentType: null,
        body: null,
      },
      { url: r.url, gov },
    );
    const list = ranked.get(r.government_id) ?? [];
    list.push({ candidate: r, url, rank: websiteRank(url, gov) });
    ranked.set(r.government_id, list);
  }
  for (const [g, list] of ranked) {
    list.sort((a, b) => b.rank - a.rank || a.candidate.id - b.candidate.id);
    const current = list.find((x) => (x.candidate.verified_at ?? "") >= ALTERNATE_RULES_SINCE);
    out.set(
      g,
      current
        ? { promote: { candidate: current.candidate, url: current.url }, recheck: [] }
        : { promote: null, recheck: list.slice(0, MAX_RECHECK_ALTERNATES).map((x) => x.candidate) },
    );
  }
  return out;
}

/**
 * Appends, for each government's AlternatePlan, the write that makes the chosen alternate its
 * website and its log row (flow_runs status `promoted`, written only when the promotion landed),
 * or the writes that send old-rule alternates back to be checked (status `requeued`). Guarded in SQL: only while the website is still not found and the candidate
 * still accepted, since a verify run in between may have settled either. Must come after the
 * withdrawals it follows. Returns the indexes of both kinds of write, to count from the batch
 * results.
 */
function pushPromotions(
  db: D1Database,
  stmts: D1PreparedStatement[],
  alternates: ReadonlyMap<string, AlternatePlan>,
  losing: ReadonlyMap<string, number>,
  at: string,
  /** flow_runs method: `admin` for the admin routes, `verify` for a verify run. */
  method = "admin",
): { promotedAt: number[]; recheckAt: number[] } {
  const promotedAt: number[] = [];
  const recheckAt: number[] = [];
  for (const [govId, { promote, recheck }] of alternates) {
    for (const alt of recheck) {
      let before: string[] = [];
      try {
        const parsed: unknown = JSON.parse(alt.reasons ?? "[]");
        if (Array.isArray(parsed))
          before = parsed.filter((x): x is string => typeof x === "string");
      } catch {
        before = [];
      }
      stmts.push(
        db
          .prepare(
            `UPDATE website_candidates SET verdict = 'pending', reasons = ?1
             WHERE id = ?2 AND verdict = 'accepted'
               AND NOT EXISTS (SELECT 1 FROM government_websites
                               WHERE government_id = ?3 AND status = 'found')`,
          )
          .bind(JSON.stringify([PROMOTION_RECHECK, ...before].slice(0, 12)), alt.id, govId),
        db
          .prepare(
            `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
             SELECT ?1, ?2, 'requeued', ?3, ?4, ?5, ?6, ?7
             WHERE EXISTS (SELECT 1 FROM website_candidates WHERE id = ?8 AND verdict = 'pending'
                             AND reasons LIKE ?9)`,
          )
          .bind(
            WEBSITE_VERIFY_FLOW,
            govId,
            method,
            PROMOTION_RECHECK,
            alt.url,
            JSON.stringify({ candidate_id: alt.id, replaces: losing.get(govId) ?? null }),
            at,
            alt.id,
            `["${PROMOTION_RECHECK}"%`,
          ),
      );
      recheckAt.push(stmts.length - 2);
    }
    if (promote === null) continue;
    const { candidate: alt, url } = promote;
    stmts.push(
      db
        .prepare(
          `INSERT INTO government_websites
             (government_id, website_url, status, candidate_id, checked_at, updated_at)
           SELECT ?1, ?2, 'found', ?3, ?4, ?4
           WHERE EXISTS (SELECT 1 FROM website_candidates WHERE id = ?3 AND verdict = 'accepted')
           ON CONFLICT (government_id) DO UPDATE SET website_url = excluded.website_url,
             status = 'found', candidate_id = excluded.candidate_id,
             checked_at = excluded.checked_at, updated_at = excluded.updated_at
           WHERE government_websites.status <> 'found'`,
        )
        .bind(govId, url, alt.id, at),
      // Logged only when the promotion landed.
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
           SELECT ?1, ?2, 'promoted', ?7, NULL, ?3, ?4, ?5
           WHERE EXISTS (SELECT 1 FROM government_websites
                         WHERE government_id = ?2 AND candidate_id = ?6 AND updated_at = ?5)`,
        )
        .bind(
          WEBSITE_VERIFY_FLOW,
          govId,
          url,
          JSON.stringify({ candidate_id: alt.id, replaces: losing.get(govId) ?? null }),
          at,
          alt.id,
          method,
        ),
    );
    promotedAt.push(stmts.length - 2);
  }
  return { promotedAt, recheckAt };
}

/**
 * An audit verdict (a person or a stronger model read the page): these candidates are not their
 * governments' websites. Each goes to `rejected` with the reason `audit:<slug>` (its earlier
 * reasons kept after it), the website it gave is withdrawn, and the step is logged
 * (flow_runs status `audit_rejected`). Unlike requeueCandidates, any verdict can be rejected, and
 * no later check overturns it (AUDIT_PREFIX). Other candidates of the government are untouched,
 * except that the best remaining accepted one (chooseAlternates) takes over a withdrawn website
 * (flow_runs status `promoted`): it already passed verification, and without this the government
 * sat unresolved until someone re-verified it by hand (4 of the 125 hijacked sites, Nov 2026).
 */
export async function rejectCandidates(
  db: D1Database,
  candidateIds: readonly number[],
  reason: string,
  now: Date = new Date(),
  /**
   * hostOnly: the audit condemns only each candidate's exact host (AUDIT_HOST_ONLY), for a
   * www. host that serves another site than the bare one. Default: every spelling.
   */
  opts: { hostOnly?: boolean } = {},
): Promise<RejectSummary> {
  if (!REQUEUE_REASON_RE.test(reason))
    throw new Error(`reject reason must match ${REQUEUE_REASON_RE}`);
  const ids = [...new Set(candidateIds)].slice(0, MAX_REQUEUE);
  const rows = await selectByIds<
    {
      id: number;
      government_id: string;
      url: string;
      source: string;
      verdict: string;
      reasons: string | null;
    },
    number
  >(db, "website_candidates", "id, government_id, url, source, verdict, reasons", ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const summary: RejectSummary = {
    rejected: 0,
    websitesWithdrawn: 0,
    websitesPromoted: 0,
    alternatesRechecked: 0,
    skipped: [],
  };
  const eligible = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) summary.skipped.push({ id, reason: "unknown_candidate" });
    else if ((r.reasons ?? "").includes(`"${AUDIT_PREFIX}`))
      summary.skipped.push({ id, reason: "already_audit_rejected" });
    else eligible.push(r);
  }
  if (eligible.length === 0) return summary;

  const at = now.toISOString();
  const govs = await loadGovernments(db, [...new Set(eligible.map((c) => c.government_id))]);
  // Government → the candidate whose website this call withdraws.
  const losing = new Map<string, number>();
  for (const c of eligible)
    if (govs.get(c.government_id)?.website_candidate_id === c.id) losing.set(c.government_id, c.id);
  const alternates = await chooseAlternates(
    db,
    govs,
    losing,
    opts.hostOnly ? eligible.map((c) => ({ ...c, scope: "host" as const })) : eligible,
  );
  const auditReasons = [`${AUDIT_PREFIX}${reason}`, ...(opts.hostOnly ? [AUDIT_HOST_ONLY] : [])];
  const stmts: D1PreparedStatement[] = [];
  for (const c of eligible) {
    let before: string[] = [];
    try {
      const parsed: unknown = JSON.parse(c.reasons ?? "[]");
      if (Array.isArray(parsed)) before = parsed.filter((x): x is string => typeof x === "string");
    } catch {
      before = [];
    }
    stmts.push(
      db
        .prepare(
          `UPDATE website_candidates SET verdict = 'rejected', verified_at = ?, reasons = ?
           WHERE id = ?`,
        )
        .bind(at, JSON.stringify([...auditReasons, ...before].slice(0, 12)), c.id),
    );
    const withdraws = govs.get(c.government_id)?.website_candidate_id === c.id;
    if (withdraws) {
      stmts.push(
        db
          .prepare(
            `UPDATE government_websites SET website_url = NULL, status = 'unresolved',
               candidate_id = NULL, checked_at = ?, updated_at = ?
             WHERE government_id = ? AND candidate_id = ?`,
          )
          .bind(at, at, c.government_id, c.id),
      );
      summary.websitesWithdrawn++;
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
           VALUES (?, ?, 'audit_rejected', 'admin', ?, ?, ?, ?)`,
        )
        .bind(
          WEBSITE_VERIFY_FLOW,
          c.government_id,
          `${AUDIT_PREFIX}${reason}`,
          c.url,
          JSON.stringify({
            candidate_id: c.id,
            source: c.source,
            was: c.verdict,
            withdrew_website: withdraws,
          }),
          at,
        ),
    );
    summary.rejected++;
  }
  // After every withdrawal (batches run in order).
  const { promotedAt, recheckAt } = pushPromotions(db, stmts, alternates, losing, at);
  stmts.push(refreshNoneStatusStatement(db, [...govs.keys()], at));
  const written: D1Result[] = [];
  for (let i = 0; i < stmts.length; i += 90)
    written.push(...(await db.batch(stmts.slice(i, i + 90))));
  const landed = (i: number) => (written[i]?.meta?.changes ?? 0) > 0;
  summary.websitesPromoted = promotedAt.filter(landed).length;
  summary.alternatesRechecked = recheckAt.filter(landed).length;
  return summary;
}

export interface LiftSummary {
  /** Candidates whose audit rejection was cleared and that went back to `pending`. */
  lifted: number;
  /**
   * Of those, candidates not on the list that were rejected only as a copy of a lifted one
   * (`audit:same_site_as:<id>`): left condemned, they would condemn the lifted site again.
   */
  copiesLifted: number;
  /** Ids of every candidate sent back to `pending`, listed ones and copies: verify these next. */
  liftedIds: number[];
  skipped: { id: number; reason: string }[];
}

/** The candidate a copy's audit points at (`audit:same_site_as:<id>`), or null. */
function auditCopyOf(reasons: string | null): number | null {
  const m = new RegExp(`"${AUDIT_PREFIX}same_site_as:(\\d+)"`).exec(reasons ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Undoes audit verdicts that were wrong (2026-11-30: eight candidates for real domains were
 * audit-rejected because their pages had landed on a vendor origin, and six governments lost
 * their website). Each listed candidate that carries an `audit:` reason goes back to `pending`
 * with the reason `lifted:<slug>`, so verification judges it again by the rules; every step is
 * logged (flow_runs status `audit_lifted`). Candidates the audit rejected only as copies of a
 * lifted one (`audit:same_site_as:<id>`, at any depth) are lifted with it: left in place, they
 * would reject the lifted site again on its next check (auditRejectedSites). A listed candidate
 * whose site still has another, independent audit for the same government is skipped
 * (`same_site_audit:<id>`): lift that one too, or leave both. Websites are not touched here: an
 * audit-rejected candidate is never a website, and verification decides what is.
 */
export async function liftAuditRejections(
  db: D1Database,
  candidateIds: readonly number[],
  reason: string,
  now: Date = new Date(),
): Promise<LiftSummary> {
  if (!REQUEUE_REASON_RE.test(reason))
    throw new Error(`lift reason must match ${REQUEUE_REASON_RE}`);
  const ids = [...new Set(candidateIds)].slice(0, MAX_REQUEUE);
  type Row = {
    id: number;
    government_id: string;
    url: string;
    source: string;
    verdict: string;
    reasons: string | null;
  };
  const listed = await selectByIds<Row, number>(
    db,
    "website_candidates",
    "id, government_id, url, source, verdict, reasons",
    ids,
  );
  const byId = new Map(listed.map((r) => [r.id, r]));
  const summary: LiftSummary = { lifted: 0, copiesLifted: 0, liftedIds: [], skipped: [] };
  const audited = (r: Row) => (r.reasons ?? "").includes(`"${AUDIT_PREFIX}`);
  const asked: Row[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) summary.skipped.push({ id, reason: "unknown_candidate" });
    else if (!audited(r)) summary.skipped.push({ id, reason: "not_audit_rejected" });
    else asked.push(r);
  }
  if (asked.length === 0) return summary;

  // Every audit-rejected candidate of these governments: the copies to lift with the listed
  // ones, and the independent audits that would condemn a lifted site again.
  const govIds = [...new Set(asked.map((r) => r.government_id))];
  const others: Row[] = [];
  for (let i = 0; i < govIds.length; i += D1_MAX_PARAMS) {
    const slice = govIds.slice(i, i + D1_MAX_PARAMS);
    const { results } = await db
      .prepare(
        `SELECT id, government_id, url, source, verdict, reasons FROM website_candidates
         WHERE verdict = 'rejected' AND reasons LIKE '%"${AUDIT_PREFIX}%'
           AND government_id IN (${slice.map(() => "?").join(",")})`,
      )
      .bind(...slice)
      .all<Row>();
    others.push(...results);
  }
  const lifting = new Map(asked.map((r) => [r.id, r]));
  // Copies of copies: repeat until nothing new joins.
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of others) {
      if (lifting.has(r.id)) continue;
      const of = auditCopyOf(r.reasons);
      const origin = of === null ? undefined : lifting.get(of);
      if (origin && origin.government_id === r.government_id) {
        lifting.set(r.id, r);
        grew = true;
      }
    }
  }
  // A site still condemned by an audit this call does not lift: lifting it would not hold.
  const condemnedBy = new Map<string, number>();
  for (const r of others)
    if (!lifting.has(r.id))
      condemnedBy.set(auditKey(r.government_id, r.url, isHostOnlyAudit(r.reasons)), r.id);
  for (const r of [...lifting.values()]) {
    const by = auditLookupKeys(r.government_id, r.url)
      .map((k) => condemnedBy.get(k))
      .find((x) => x !== undefined);
    if (by === undefined) continue;
    lifting.delete(r.id);
    if (byId.has(r.id)) summary.skipped.push({ id: r.id, reason: `same_site_audit:${by}` });
  }

  const at = now.toISOString();
  const tag = JSON.stringify([`lifted:${reason}`]);
  const stmts: D1PreparedStatement[] = [];
  for (const c of lifting.values()) {
    stmts.push(
      db
        .prepare(
          `UPDATE website_candidates SET verdict = 'pending', verified_at = ?, reasons = ?
           WHERE id = ? AND verdict = 'rejected' AND reasons LIKE '%"${AUDIT_PREFIX}%'`,
        )
        .bind(at, tag, c.id),
      db
        .prepare(
          // Logged only when the update above landed (changes() is the previous statement's).
          `INSERT INTO flow_runs (flow, subject_id, status, method, failure_reason, note, detail, ran_at)
           SELECT ?, ?, 'audit_lifted', 'admin', ?, ?, ?, ? WHERE changes() > 0`,
        )
        .bind(
          WEBSITE_VERIFY_FLOW,
          c.government_id,
          `lifted:${reason}`,
          c.url,
          JSON.stringify({
            candidate_id: c.id,
            source: c.source,
            was: c.reasons,
            copy: !byId.has(c.id),
          }),
          at,
        ),
    );
  }
  const written: D1Result[] = [];
  for (let i = 0; i < stmts.length; i += 90)
    written.push(...(await db.batch(stmts.slice(i, i + 90))));
  [...lifting.values()].forEach((c, k) => {
    if ((written[k * 2]?.meta?.changes ?? 0) === 0) {
      if (byId.has(c.id)) summary.skipped.push({ id: c.id, reason: "changed_meanwhile" });
      return;
    }
    summary.liftedIds.push(c.id);
    summary.lifted++;
    if (!byId.has(c.id)) summary.copiesLifted++;
  });
  return summary;
}
