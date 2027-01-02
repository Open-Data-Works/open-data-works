/**
 * Dead-link sweep for self-hosted meeting rows (ADR 0026 Trial B, tasks/odw-meetings-page-v4).
 * The extractor reads a stored copy of a meetings page, so a row's agenda, minutes or video link
 * may have been removed from the site since (4 of 100 page-v3 hand checks). Before any row is
 * published, every link it carries is fetched again and its answer recorded here; the publish
 * gate (`publishableMeeting`) keeps only rows whose links were all checked recently, drops links
 * found dead, and holds a row while any link is unchecked or could not be judged.
 *
 * The fetch runs in the container (scripts/meetings-link-sweep.mjs: our User-Agent, robots.txt,
 * crawl delay). Each answer is one `flow_runs` row (flow MEETINGS_LINK_CHECK_FLOW, subject = the
 * URL, status = LINK_CHECK_STATUSES, failure_reason = LINK_CHECK_REASONS): the generic run ledger,
 * so no migration; its (flow, subject_id, id) index serves "the latest check of these URLs".
 * @module
 */
import { challengePage, wallMarker } from "./bot-wall.js";
import { isRefusalStatus, siteHostOf } from "./site-refusals.js";
import {
  classifyDocText,
  LOOKUP_CHUNK,
  MEETINGS_DOC_TEXT_FLOW,
  latestDocTexts,
  type DocTextGovernment,
  type DocTextRow,
  type DocTextVerdict,
} from "./meetings-doc-text.js";
import type { PageExtractionRow } from "./meetings-page.js";

export const MEETINGS_LINK_CHECK_FLOW = "meetings_link_check";
/** live: the document answered. dead: the site says it is gone. unknown: no judgement (retry). */
export const LINK_CHECK_STATUSES = ["live", "dead", "unknown"] as const;
export type LinkCheckStatus = (typeof LINK_CHECK_STATUSES)[number];
/** Why a link got its status (`flow_runs.failure_reason`). */
export const LINK_CHECK_REASONS = [
  "ok",
  "not_found",
  "gone",
  "soft_404",
  "home_redirect",
  "home_page",
  "html_for_document",
  "video_host",
  "blocked_robots",
  "blocked_waf",
  "server_error",
  "no_answer",
  "other_status",
] as const;
export type LinkCheckReason = (typeof LINK_CHECK_REASONS)[number];

/** The status each reason goes with (classifyLinkCheck's pairs; a post must keep them). */
export const LINK_CHECK_REASON_STATUS: Record<LinkCheckReason, LinkCheckStatus> = {
  ok: "live",
  not_found: "dead",
  gone: "dead",
  soft_404: "dead",
  home_redirect: "dead",
  home_page: "dead",
  html_for_document: "unknown",
  video_host: "unknown",
  blocked_robots: "unknown",
  blocked_waf: "unknown",
  server_error: "unknown",
  no_answer: "unknown",
  other_status: "unknown",
};

/**
 * In a recheck, no answer, a server error and a wall say nothing new about a link that was live:
 * recorded, they would withhold its row at once. Unrecorded, the last check stands until too old.
 */
export const nothingNew = (reason: string): boolean =>
  ["no_answer", "server_error", "blocked_waf"].includes(reason);

/** The links with one of each site first, then a second of each, and so on; else in their order. */
export function oneOfEachSiteFirst(urls: readonly string[]): string[] {
  const perSite = new Map<string | null, number>();
  const turns: string[][] = [];
  for (const url of urls) {
    const site = siteHostOf(url);
    const n = perSite.get(site) ?? 0;
    perSite.set(site, n + 1);
    (turns[n] ??= []).push(url);
  }
  return turns.flat();
}

/**
 * The next round of a long first check (scripts/meetings-link-rounds.mjs): one link of each site
 * first, at most `perSite` of one, none of a site in `leaveOut`. Of the sites not in `asked` (never
 * asked before) only `newSites` get into a round, with one link each, spread over it: on 2026-12-24
 * 18 of 181 new sites asked at once met us with a bot check. All sites are in siteHostOf's
 * spelling. `rest` keeps the order of those that wait.
 */
export function nextLinkRound(
  pending: readonly string[],
  o: {
    size: number;
    perSite: number;
    newSites: number;
    asked: ReadonlySet<string | null>;
    leaveOut?: ReadonlySet<string | null>;
  },
): { take: string[]; rest: string[] } {
  const known: string[] = [];
  const fresh = new Map<string | null, string>();
  const perSite = new Map<string | null, number>();
  for (const url of new Set(pending)) {
    const site = siteHostOf(url);
    if (o.leaveOut?.has(site)) continue;
    if (!o.asked.has(site)) {
      if (fresh.size < o.newSites && !fresh.has(site)) fresh.set(site, url);
      continue;
    }
    const n = perSite.get(site) ?? 0;
    perSite.set(site, n + 1);
    if (n < o.perSite) known.push(url);
  }
  const first = [...fresh.values()].slice(0, o.size);
  const take = oneOfEachSiteFirst(known).slice(0, o.size - first.length);
  const step = take.length / first.length;
  for (let i = first.length - 1; i >= 0; i--) take.splice(Math.floor(i * step), 0, first[i]!);
  const taken = new Set(take);
  return { take, rest: [...new Set(pending)].filter((url) => !taken.has(url)) };
}

/** A check older than this no longer clears a link for publishing. */
export const LINK_CHECK_MAX_AGE_DAYS = 30;
/**
 * How a row of the public meeting pages file was checked, best first (Desk ruling
 * odw-show-and-label-2026-12-23: show what we hold, with a plain label).
 *
 * - `document_read`: publishableMeeting, a document's first page was read and names the date.
 * - `document_not_opened`: every kept link works, nobody opened a document. Blind check of
 *   2026-12-23: MEETING_READING_CHECK.
 */
export const MEETING_READINGS = ["document_read", "document_not_opened"] as const;
export type MeetingReading = (typeof MEETING_READINGS)[number];
/** The blind hand check behind `document_not_opened`: one row per government, 23 states. */
export const MEETING_READING_CHECK = {
  checkedOn: "2026-12-23",
  correct: 126,
  judged: 132,
  unsettled: 6,
} as const;
/** The same for rows read one step below the meetings page (meetings-subpages.ts), 80 governments. */
export const MEETING_SUBPAGE_CHECK = { correct: 75, judged: 76, unsettled: 4 } as const;
/**
 * A labelled row's link checks may be this old. It carries the date of its oldest check, and there
 * are some 250,000 such links: too many to ask every site for again within LINK_CHECK_MAX_AGE_DAYS.
 */
export const LABELLED_LINK_MAX_AGE_DAYS = 90;
/** Most checks one POST /admin/meetings/link-checks may carry. */
export const MAX_LINK_CHECKS_POST = 100;
const MAX_URL = 2000;

/** What the sweep saw for one link. `httpStatus` null: no answer (timeout, connection refused). */
export interface LinkResponse {
  url: string;
  httpStatus: number | null;
  finalUrl: string | null;
  contentType: string | null;
  /** The start of the body when the answer was HTML (a few KB), else "". */
  bodyStart: string;
  /** A bot wall or challenge answered (the script's isWall). */
  wall?: boolean;
  /** robots.txt disallows the URL for our User-Agent: not fetched. */
  robotsBlocked?: boolean;
  /** A WAF's own verdict header (`cf-mitigated`, `x-amzn-waf-action`): "challenge", "captcha" ... */
  wafAction?: string | null;
}

const WAF_ACTION_RE = /challenge|captcha|block/i;

/** What makes an answer a bot challenge: the WAF's header or the page's own words. Null: none. */
function challengeMarker(r: Pick<LinkResponse, "wafAction" | "bodyStart">): string | null {
  if (r.wafAction && WAF_ACTION_RE.test(r.wafAction)) return `waf ${r.wafAction}`;
  return challengePage(r.bodyStart);
}

/** For the record of a refusal: the first thing in the answer that made it one. */
export function refusalMarker(r: {
  status: number | null;
  body: string;
  wafAction?: string | null;
}): string {
  return (
    challengeMarker({ bodyStart: r.body, wafAction: r.wafAction ?? null }) ??
    wallMarker({ status: r.status ?? 0, body: r.body }) ??
    `status ${r.status}`
  );
}

/**
 * Video platforms answer 200 with a normal page for a removed or private video ("<title> -
 * YouTube</title>"): an answer proves nothing, so their links are held (only a 404/410 counts).
 */
const VIDEO_PLATFORM_RE =
  /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|facebook\.com|fb\.watch)$/i;
/** An error page's name: "/error-file-not-found.htm", "/404.html", "/error.aspx" (never a bare id). */
const ERROR_PAGE_PATH_RE =
  /(?:^|\/)(?:[\w-]*not[-_]?found[\w-]*(?:\.\w{2,5})?|(?:404|error|error[-_]?404)\.\w{2,5})$/i;
const DOCUMENT_PATH_RE = /\.(?:pdf|docx?|xlsx?|pptx?|mp4|mp3|m4a|wav)$/i;
const NOT_FOUND_RE =
  /<title>[^<]{0,200}(?:\b404\b[^<]{0,40}\b(?:error|not\s+found|page)\b|\berror\s{0,3}404\b|\bnot\s+found\b|\bpage\s+(?:cannot|can't|could\s+not)\s+be\s+found\b|\bno\s+longer\s+available\b|\bdoes\s+not\s+exist\b)/i;

/** A home page's path: the root, or /index, /default, /home with any extension. */
const HOME_PATH_RE = /^(?:|\/(?:index|default|home)(?:\.\w{2,5})?)$/;
const CANONICAL_TAG_RE = /<link\b[^>]*\brel\s*=\s*["']?canonical\b[^>]*>/i;

/** The value of one attribute in a tag ("href", "content"), quoted or not. */
function attrOf(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

/**
 * The URL a page names as its own (rel=canonical), resolved against where it was served; null
 * when it names none. og:url is not read: themes copy the site root into it on every page.
 */
function canonicalOf(html: string, base: string): URL | null {
  const canonical = CANONICAL_TAG_RE.exec(html);
  const href = canonical ? attrOf(canonical[0], "href") : null;
  if (!href) return null;
  try {
    return new URL(href.trim(), base);
  } catch {
    return null;
  }
}

const bareHost = (u: URL): string => u.hostname.toLowerCase().replace(/^www\./, "");
const isHomePath = (u: URL): boolean =>
  HOME_PATH_RE.test(u.pathname.replace(/\/+$/, "").toLowerCase());

/**
 * Whether an HTML answer is the site's home page standing in for the document asked for: the
 * page names its site's root as its own URL while the link (as asked, before any redirect) named
 * something else (a path, or a query on the root). Asking for the root itself proves nothing; a
 * canonical URL on another host than the page's says nothing about it.
 */
function servesHomePage(r: LinkResponse): boolean {
  let asked: URL;
  let served: URL;
  try {
    asked = new URL(r.url);
    served = new URL(r.finalUrl ?? r.url);
  } catch {
    return false;
  }
  // Asking for the root itself proves nothing, wherever it redirects ("/en/", "?lang=en").
  if (isHomePath(asked) && asked.search === "") return false;
  const canonical = canonicalOf(r.bodyStart.slice(0, 20_000), served.href);
  if (!canonical || bareHost(canonical) !== bareHost(served)) return false;
  return isHomePath(canonical) && canonical.search === "";
}

/** The path a URL names, without a trailing slash ("" for the site root). */
function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname.replace(/\/+$/, "").toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Pure: whether a fetched link is live, dead or could not be judged. Dead needs the site to say so:
 * a 404/410, a "not found" page served with 200 (soft 404), or a document link redirected to the
 * site's home page. A wall or bot challenge (whatever its status), robots.txt, a 5xx, no answer or
 * an odd status is `unknown`: the row is held, never published on a guess and never condemned on
 * one.
 */
export function classifyLinkCheck(r: LinkResponse): {
  status: LinkCheckStatus;
  reason: LinkCheckReason;
} {
  if (r.robotsBlocked) return { status: "unknown", reason: "blocked_robots" };
  if (r.httpStatus === null) return { status: "unknown", reason: "no_answer" };
  if (r.wall || isRefusalStatus(r.httpStatus) || challengeMarker(r) !== null) {
    return { status: "unknown", reason: "blocked_waf" };
  }
  if (r.httpStatus === 404) return { status: "dead", reason: "not_found" };
  if (r.httpStatus === 410) return { status: "dead", reason: "gone" };
  if (r.httpStatus >= 500) return { status: "unknown", reason: "server_error" };
  // 202 Accepted (AWS WAF's challenge) and 204 No Content deliver no document.
  if (r.httpStatus < 200 || r.httpStatus >= 300 || r.httpStatus === 202 || r.httpStatus === 204) {
    return { status: "unknown", reason: "other_status" };
  }
  const hostOf = (u: string | null): string => {
    try {
      return u ? new URL(u).hostname : "";
    } catch {
      return "";
    }
  };
  if (VIDEO_PLATFORM_RE.test(hostOf(r.url)) || VIDEO_PLATFORM_RE.test(hostOf(r.finalUrl))) {
    return { status: "unknown", reason: "video_host" };
  }
  const html = /html/i.test(r.contentType ?? "");
  if (html && NOT_FOUND_RE.test(r.bodyStart.slice(0, 20_000))) {
    return { status: "dead", reason: "soft_404" };
  }
  const asked = pathOf(r.url);
  const ended = r.finalUrl ? pathOf(r.finalUrl) : asked;
  // Redirected to an error page ("/error-file-not-found.htm", "/404.html": Dunbar).
  if (html && ended !== null && ended !== asked && ERROR_PAGE_PATH_RE.test(ended)) {
    return { status: "dead", reason: "soft_404" };
  }
  if (asked && ended !== null && ended !== asked && HOME_PATH_RE.test(ended)) {
    return { status: "dead", reason: "home_redirect" };
  }
  // Served the home page in place, no redirect (Rogers: "/?dlp_document=sep-29th-2026-...-agenda"
  // answered 200 with its home page).
  if (html && servesHomePage(r)) return { status: "dead", reason: "home_page" };
  // A .pdf answered by a web page: a viewer wrapper or an error page we cannot tell apart.
  if (html && asked !== null && DOCUMENT_PATH_RE.test(asked)) {
    return { status: "unknown", reason: "html_for_document" };
  }
  return { status: "live", reason: "ok" };
}

export interface LinkCheckInput {
  url: string;
  status: LinkCheckStatus;
  reason: LinkCheckReason;
  httpStatus: number | null;
  finalUrl: string | null;
  contentType: string | null;
  checkedAt: string;
}

export class LinkCheckError extends Error {}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

function httpUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_URL) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? v : null;
  } catch {
    return null;
  }
}

/** POST /admin/meetings/link-checks {checks: [{url, status, reason, http_status?, final_url?, content_type?, checked_at?}]}. */
export function parseLinkChecks(
  body: unknown,
  now: Date = new Date(),
): { ok: true; checks: LinkCheckInput[] } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const list = (body as Record<string, unknown>).checks;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: "checks must be a non-empty array" };
  }
  if (list.length > MAX_LINK_CHECKS_POST) {
    return { ok: false, error: `at most ${MAX_LINK_CHECKS_POST} checks per post` };
  }
  const checks: LinkCheckInput[] = [];
  for (const [i, raw] of list.entries()) {
    if (typeof raw !== "object" || raw === null) {
      return { ok: false, error: `checks[${i}] must be an object` };
    }
    const c = raw as Record<string, unknown>;
    const url = httpUrl(c.url);
    if (!url) return { ok: false, error: `checks[${i}].url must be an http(s) URL` };
    if (!isOneOf(LINK_CHECK_STATUSES, c.status)) {
      return {
        ok: false,
        error: `checks[${i}].status must be one of ${LINK_CHECK_STATUSES.join(", ")}`,
      };
    }
    if (!isOneOf(LINK_CHECK_REASONS, c.reason)) {
      return {
        ok: false,
        error: `checks[${i}].reason must be one of ${LINK_CHECK_REASONS.join(", ")}`,
      };
    }
    if (LINK_CHECK_REASON_STATUS[c.reason] !== c.status) {
      return {
        ok: false,
        error: `checks[${i}]: reason ${c.reason} goes with status ${LINK_CHECK_REASON_STATUS[c.reason]}`,
      };
    }
    const httpStatus = c.http_status ?? null;
    if (
      httpStatus !== null &&
      !(
        Number.isInteger(httpStatus) &&
        (httpStatus as number) >= 100 &&
        (httpStatus as number) < 600
      )
    ) {
      return { ok: false, error: `checks[${i}].http_status must be an HTTP status or null` };
    }
    // A redirect chain may end on a login URL longer than we store: keep the check, not the URL.
    const tooLong = typeof c.final_url === "string" && c.final_url.length > MAX_URL;
    const finalUrl =
      c.final_url === undefined || c.final_url === null || tooLong ? null : httpUrl(c.final_url);
    if (finalUrl === null && c.final_url !== undefined && c.final_url !== null && !tooLong) {
      return { ok: false, error: `checks[${i}].final_url must be an http(s) URL` };
    }
    const contentType = typeof c.content_type === "string" ? c.content_type.slice(0, 200) : null;
    let checkedAt = now.toISOString();
    if (c.checked_at !== undefined) {
      const t = typeof c.checked_at === "string" ? Date.parse(c.checked_at) : NaN;
      if (!Number.isFinite(t) || t > now.getTime() + 5 * 60_000) {
        return {
          ok: false,
          error: `checks[${i}].checked_at must be an ISO time, not in the future`,
        };
      }
      checkedAt = new Date(t).toISOString();
    }
    checks.push({
      url,
      status: c.status,
      reason: c.reason,
      httpStatus: httpStatus as number | null,
      finalUrl,
      contentType,
      checkedAt,
    });
  }
  return { ok: true, checks };
}

/** Columns bound per flow_runs row; multi-row inserts stay under D1's 100 bound parameters. */
const RUN_PARAMS = 6;
const RUNS_PER_STATEMENT = Math.floor(96 / RUN_PARAMS);

/** One flow_runs row per check (append-only: the latest row per URL is its status). */
export async function recordLinkChecks(
  db: D1Database,
  checks: LinkCheckInput[],
): Promise<{ inserted: number; byStatus: Record<LinkCheckStatus, number> }> {
  const byStatus: Record<LinkCheckStatus, number> = { live: 0, dead: 0, unknown: 0 };
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < checks.length; i += RUNS_PER_STATEMENT) {
    const chunk = checks.slice(i, i + RUNS_PER_STATEMENT);
    statements.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, failure_reason, detail, ran_at)
           VALUES ${chunk.map(() => `(${Array(RUN_PARAMS).fill("?").join(", ")})`).join(", ")}`,
        )
        .bind(
          ...chunk.flatMap((c) => [
            MEETINGS_LINK_CHECK_FLOW,
            c.url,
            c.status,
            c.reason,
            JSON.stringify({
              http_status: c.httpStatus,
              final_url: c.finalUrl,
              content_type: c.contentType,
            }),
            c.checkedAt,
          ]),
        ),
    );
  }
  let inserted = 0;
  if (statements.length > 0) {
    for (const r of await db.batch(statements)) inserted += r.meta?.changes ?? 0;
  }
  for (const c of checks) byStatus[c.status]++;
  return { inserted, byStatus };
}

export interface LatestLinkCheck {
  status: LinkCheckStatus;
  reason: string | null;
  checkedAt: string;
}

/**
 * Query tags a site adds so that browsers fetch a file again, with the values they take. Some are
 * new each time the page is built (Download Monitor's tmstv, GoDaddy's ver), others with each upload
 * (DNN's ver, Revize's t): the path alone names the file either way.
 */
const CACHE_TAGS: Readonly<Record<string, RegExp>> = {
  tmstv: /^\d{10}$/,
  fixcache: /^\d{10,17}$/,
  t: /^\d{10,17}$/,
  v: /^\d{10,17}$/,
  ver: /^.+$/,
};

/**
 * The address without its cache tag, when that tag is all its query holds: two links with the same
 * answer lead to one file. Null for every other address. Only a document file's own path counts
 * ("agenda.php?t=..." may be another page for every t), and Download Monitor's /download/<id>.
 */
export function withoutCacheTag(url: string): string | null {
  const m = /^(https?:\/\/[^/?#]+(\/[^?#]*))\?([a-z]+)=([^&#]*)$/.exec(url);
  if (!m) return null;
  const [, base, path, tag, value] = m as unknown as [string, string, string, string, string];
  if (!Object.hasOwn(CACHE_TAGS, tag) || !CACHE_TAGS[tag]!.test(value)) return null;
  const names = tag === "tmstv" ? /\/download\/\d+\/?$/.test(path) : DOCUMENT_FILE_RE.test(path);
  return names ? base : null;
}

/**
 * For links never asked under their present cache tag: the newest check that found the same file
 * working under another tag. A dead or unclear answer does not pass on, because a new tag can mean
 * the file is back: that link is asked itself. So is one whose document was opened under another
 * tag: what was read there is stored by full address, and a row it contradicts would show without it.
 */
async function liveUnderOtherTag(
  db: D1Database,
  unchecked: readonly string[],
): Promise<Map<string, LatestLinkCheck>> {
  const tagged = unchecked.flatMap((url) => {
    const base = withoutCacheTag(url);
    return base === null ? [] : [{ url, base }];
  });
  const newest = new Map<string, LatestLinkCheck & { id: number }>();
  const opened = new Set<string>();
  const bases = [...new Set(tagged.map((t) => t.base))];
  for (let i = 0; i < bases.length; i += LOOKUP_CHUNK) {
    // "@" follows "?": the range is every address of this path with a query. CROSS JOIN keeps the
    // order, so each path is a search of idx_flow_runs_subject and never a scan of the flow.
    const { results } = await db
      .prepare(
        `SELECT r.id, r.flow, r.subject_id, r.status, r.failure_reason, r.ran_at
         FROM json_each(?) b CROSS JOIN flow_runs r
         WHERE r.flow IN (?, ?) AND r.subject_id > b.value || '?' AND r.subject_id < b.value || '@'`,
      )
      .bind(
        JSON.stringify(bases.slice(i, i + LOOKUP_CHUNK)),
        MEETINGS_LINK_CHECK_FLOW,
        MEETINGS_DOC_TEXT_FLOW,
      )
      .all<{
        id: number;
        flow: string;
        subject_id: string;
        status: string;
        failure_reason: string | null;
        ran_at: string;
      }>();
    for (const r of results) {
      const base = withoutCacheTag(r.subject_id);
      if (base === null) continue;
      if (r.flow === MEETINGS_DOC_TEXT_FLOW) opened.add(base);
      if (r.flow !== MEETINGS_LINK_CHECK_FLOW || !isOneOf(LINK_CHECK_STATUSES, r.status)) continue;
      const prev = newest.get(base);
      if (prev && (prev.checkedAt > r.ran_at || (prev.checkedAt === r.ran_at && prev.id > r.id)))
        continue;
      newest.set(base, {
        id: r.id,
        status: r.status,
        reason: r.failure_reason,
        checkedAt: r.ran_at,
      });
    }
  }
  const out = new Map<string, LatestLinkCheck>();
  for (const { url, base } of tagged) {
    const c = newest.get(base);
    if (c?.status === "live" && !opened.has(base))
      out.set(url, { status: c.status, reason: c.reason, checkedAt: c.checkedAt });
  }
  return out;
}

/**
 * The latest recorded check of each URL. A link asked only under another cache tag has that check
 * when it found the file working (liveUnderOtherTag); URLs with neither are absent.
 */
export async function latestLinkChecks(
  db: D1Database,
  urls: Iterable<string>,
): Promise<Map<string, LatestLinkCheck>> {
  const unique = [...new Set(urls)];
  const out = new Map<string, LatestLinkCheck & { id: number }>();
  for (let i = 0; i < unique.length; i += LOOKUP_CHUNK) {
    const chunk = unique.slice(i, i + LOOKUP_CHUNK);
    const { results } = await db
      .prepare(
        `SELECT id, subject_id, status, failure_reason, ran_at FROM flow_runs
         WHERE flow = ? AND subject_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(MEETINGS_LINK_CHECK_FLOW, JSON.stringify(chunk))
      .all<{
        id: number;
        subject_id: string;
        status: string;
        failure_reason: string | null;
        ran_at: string;
      }>();
    for (const r of results) {
      if (!isOneOf(LINK_CHECK_STATUSES, r.status)) continue;
      const prev = out.get(r.subject_id);
      // Latest by check time; the row id breaks ties (a re-post of the same answer).
      if (prev && (prev.checkedAt > r.ran_at || (prev.checkedAt === r.ran_at && prev.id > r.id))) {
        continue;
      }
      out.set(r.subject_id, {
        id: r.id,
        status: r.status,
        reason: r.failure_reason,
        checkedAt: r.ran_at,
      });
    }
  }
  const others = await liveUnderOtherTag(
    db,
    unique.filter((url) => !out.has(url)),
  );
  return new Map([
    ...[...out].map(
      ([url, { status, reason, checkedAt }]) => [url, { status, reason, checkedAt }] as const,
    ),
    ...others,
  ]);
}

/**
 * How a row's link stands at the gate: its latest check's status, or unchecked / stale, or `page`
 * (page-v8): an agenda or minutes link that is a page and no document (isPageNotDocument), or
 * `contradicts`: a document whose page-1 text contradicts the row (meetings-doc-text.ts: another
 * government, date or meeting type). Both are dropped from the record like a dead link. Videos are
 * exempt from both: a player is a page, and it has no text.
 */
export type LinkStanding = LinkCheckStatus | "unchecked" | "stale" | "page" | "contradicts";
export const LINK_KINDS = ["agenda", "minutes", "video"] as const;
export type MeetingLinkKind = (typeof LINK_KINDS)[number];

/** Meetings dated more than this many days ahead are source errors (Contra Costa 2199-09-09). */
export const MEETING_FUTURE_DAYS = 366;
/**
 * Whether a row's date is certainly wrong (chief's ruling, 2026-12-24): too far ahead, or still to
 * come although the row holds minutes and no agenda (a file named "2027.08.03 Minutes approved"). An
 * upcoming meeting's own agenda may stand beside the last meeting's minutes, so that row stays.
 */
export function isWrongMeetingDate(
  row: { meeting_date?: string; agenda_url: string | null; minutes_url: string | null },
  now: Date,
): boolean {
  if (!row.meeting_date) return false;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  if (row.meeting_date > day(now.getTime() + MEETING_FUTURE_DAYS * 86_400_000)) return true;
  return row.meeting_date > day(now.getTime()) && row.minutes_url !== null && !row.agenda_url;
}

/**
 * Why a row is not published (tasks/odw-meetings-pages-date-gate, the chief's ruling B):
 *   - wrong_date: the date cannot be right (isWrongMeetingDate), whatever the links say.
 *   - links: a link is unchecked, unknown or stale, or none is live (the link gate).
 *   - document_contradicts: an agenda or minutes document's page-1 text contradicts the row
 *     (another government, date or meeting type, or a moved / cancelled / no-meeting notice).
 *   - same_document: the agenda and minutes links serve the same stored file (Stephens City VA:
 *     the "agenda" is the minutes), so one of them is the wrong document.
 *   - no_document_fits: no kept agenda or minutes document's text was read and names the row's
 *     date (never read, a scan, not a PDF, or no date found). A site's own label is not enough:
 *     the 400-row check found 10 of 16 errors were the site's labels (posting dates, another
 *     meeting's file), which only the document shows.
 */
export const WITHHELD_REASONS = [
  "wrong_date",
  "links",
  "document_contradicts",
  "same_document",
  "no_document_fits",
] as const;
export type WithheldReason = (typeof WITHHELD_REASONS)[number];

export interface PublishDecision {
  /**
   * The link gate passed (linksOk) and a kept agenda or minutes document was read and fits the
   * row, none contradicts it, and agenda and minutes are not the same file. Withheld rows stay in
   * D1, unpublished.
   */
  publishable: boolean;
  /** Every link was checked within the window, none is unknown, and at least one is live. */
  linksOk: boolean;
  /** The label the row is public under; absent when it stays unpublished. */
  reading?: MeetingReading;
  /** With `reading`: the day (UTC) of the oldest check among the links it is published with. */
  linksCheckedOn?: string;
  /** Why the row is not published; absent when it is. */
  withheld?: WithheldReason;
  /** Each link the row carries, by kind. */
  links: Partial<Record<MeetingLinkKind, LinkStanding>>;
  /** The row's links as they would be published: dead ones dropped. */
  agendaUrl: string | null;
  minutesUrl: string | null;
  videoUrl: string | null;
  /** The page-1 text verdict of each document link that was read (absent when none was). */
  docText?: Partial<Record<MeetingLinkKind, DocTextVerdict>>;
}

/**
 * Index pages that list documents rather than being one: WordPress categories and tags, and a
 * theme's document taxonomies (Phoenix OR and Ainsworth WI tag every row "Agenda, Minutes" with
 * links to /document-type/agenda/ and /document-type/minutes/, the same two listings for every date).
 */
const LISTING_PATH_RE =
  /\/(?:document-category|document-type|document-year|category|tag)\/[^/]+\/?$/i;
/** A document file's own path ("/document-year/2026-04-28-agenda.pdf"): never a listing. */
const DOCUMENT_FILE_RE = /\.(?:pdf|docx?|xlsx?|pptx?|rtf|txt)$/i;
/** CivicPlus AgendaCenter's "Previous Versions" page of an agenda: a list of versions. */
const PREVIOUS_VERSIONS_RE = /\/agendacenter\/previousversions\//i;

/** A URL with its scheme, "www.", fragment and trailing slashes dropped, for comparing pages. */
function samePage(a: string, b: string): boolean {
  const key = (u: string): string | null => {
    try {
      const x = new URL(u);
      return `${x.hostname.toLowerCase().replace(/^www\./, "")}${x.pathname.replace(/\/+$/, "")}${x.search}`;
    } catch {
      return null;
    }
  };
  const ka = key(a);
  return ka !== null && ka === key(b);
}

/**
 * Whether a row's agenda or minutes link is a page and no document (page-v8): the meetings page
 * the row was read from (Monroe County's "05-04-26 County Board Meeting Minutes", Perry Township's
 * "Copy agenda link" anchor), a category or tag index (Addison's /document-category/agendas/),
 * AgendaCenter's "Previous Versions" (DeKalb), or a .pdf that answered with HTML. A link that
 * answers with an HTML page is otherwise kept: many sites publish an agenda as its own page
 * (andersontx.gov/agendas/agenda-051512/).
 */
function isPageNotDocument(
  url: string,
  pageUrl: string | null,
  c: LatestLinkCheck | undefined,
): boolean {
  if (pageUrl && samePage(url, pageUrl)) return true;
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  if (
    (LISTING_PATH_RE.test(path) && !DOCUMENT_FILE_RE.test(path)) ||
    PREVIOUS_VERSIONS_RE.test(path)
  )
    return true;
  return c?.status === "unknown" && c.reason === "html_for_document";
}

/**
 * The publish gate for one extraction row. Body is not part of it (body stays unpublished): this
 * decides the date + links record only. `docText` holds the verdict of each agenda or minutes
 * document whose text was read (withPublishDecisions); `sameDocument` says the agenda and minutes
 * links serve one stored file. A row publishes only when its links pass and a kept document fits
 * (WITHHELD_REASONS, ruling B, 2026-12-05).
 */
export function publishableMeeting(
  row: Pick<PageExtractionRow, "agenda_url" | "minutes_url" | "video_url"> & {
    page_url?: string | null;
    meeting_date?: string;
  },
  checks: Map<string, LatestLinkCheck>,
  now: Date = new Date(),
  maxAgeDays: number = LINK_CHECK_MAX_AGE_DAYS,
  docText: Partial<Record<MeetingLinkKind, DocTextVerdict>> = {},
  sameDocument = false,
): PublishDecision {
  const oldest = new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString();
  const urls: Record<MeetingLinkKind, string | null> = {
    agenda: row.agenda_url,
    minutes: row.minutes_url,
    video: row.video_url,
  };
  const links: Partial<Record<MeetingLinkKind, LinkStanding>> = {};
  const kept: Record<MeetingLinkKind, string | null> = { agenda: null, minutes: null, video: null };
  for (const kind of LINK_KINDS) {
    const url = urls[kind];
    if (!url) continue;
    const c = checks.get(url);
    // A page is no document whatever its check says; otherwise the check decides.
    const standing: LinkStanding =
      kind !== "video" && isPageNotDocument(url, row.page_url ?? null, c)
        ? "page"
        : kind !== "video" && docText[kind]?.verdict === "contradicts"
          ? "contradicts"
          : !c
            ? "unchecked"
            : c.checkedAt < oldest
              ? "stale"
              : c.status;
    links[kind] = standing;
    if (standing !== "dead" && standing !== "page" && standing !== "contradicts") kept[kind] = url;
  }
  const standings = Object.values(links);
  const dropped = (s: LinkStanding) => s === "dead" || s === "page" || s === "contradicts";
  const verdicts = Object.fromEntries(
    (["agenda", "minutes"] as const).flatMap((k) =>
      urls[k] && docText[k] ? [[k, docText[k]]] : [],
    ),
  ) as Partial<Record<MeetingLinkKind, DocTextVerdict>>;
  const linksOk = standings.includes("live") && standings.every((s) => s === "live" || dropped(s));
  const fits = (["agenda", "minutes"] as const).some(
    (k) => kept[k] !== null && docText[k]?.verdict === "fits",
  );
  const withheld: WithheldReason | null = isWrongMeetingDate(row, now)
    ? "wrong_date"
    : !linksOk
      ? "links"
      : standings.includes("contradicts")
        ? "document_contradicts"
        : sameDocument
          ? "same_document"
          : !fits
            ? "no_document_fits"
            : null;
  return {
    publishable: withheld === null,
    linksOk,
    ...(withheld ? { withheld } : {}),
    links,
    agendaUrl: kept.agenda,
    minutesUrl: kept.minutes,
    videoUrl: kept.video,
    ...(Object.keys(verdicts).length > 0 ? { docText: verdicts } : {}),
  };
}

/**
 * The decision with the label the row is public under. `publishable`, `linksOk` and `links` keep
 * the strict rule's answer, so the sweep still sees a link past LINK_CHECK_MAX_AGE_DAYS as due. A
 * row with working links whose documents nobody opened (`opened`: any answer ever had one of them,
 * even if a later try failed) is public as `document_not_opened`, and its links may be older. A
 * document that did not settle the row, or an agenda and minutes that are one file, leave it out.
 */
function withReading(
  strict: PublishDecision,
  labelled: () => PublishDecision,
  opened: boolean,
  checks: Map<string, LatestLinkCheck>,
): PublishDecision {
  let kept = strict;
  let reading: MeetingReading = "document_read";
  if (!strict.publishable) {
    if (opened) return strict;
    if (strict.withheld === "links") kept = labelled();
    if (kept.withheld !== "no_document_fits" || !(kept.agendaUrl ?? kept.minutesUrl)) return strict;
    reading = "document_not_opened";
  }
  const { agendaUrl, minutesUrl, videoUrl } = kept;
  const days = [agendaUrl, minutesUrl, videoUrl]
    .flatMap((u) => (u ? [checks.get(u)?.checkedAt.slice(0, 10) ?? ""] : []))
    .sort();
  return { ...strict, agendaUrl, minutesUrl, videoUrl, reading, linksCheckedOn: days[0] ?? "" };
}

/** The row fields the document-text verdict needs; rows without them are judged by links only. */
type DocTextFields = Partial<DocTextRow> & { government_id?: string };

/**
 * Extraction rows with their publish decision (GET /admin/meetings/extractions?with_links=1): each
 * link's latest check, and the page-1 text verdict of each agenda or minutes document that was
 * read (meetings-doc-text.ts), judged against the row and its government.
 */
export async function withPublishDecisions<
  T extends Pick<PageExtractionRow, "agenda_url" | "minutes_url" | "video_url"> & {
    page_url?: string | null;
  } & DocTextFields,
>(
  db: D1Database,
  rows: T[],
  now: Date = new Date(),
): Promise<(T & { publish: PublishDecision })[]> {
  const urls = rows.flatMap((r) =>
    [r.agenda_url, r.minutes_url, r.video_url].filter((u): u is string => u !== null),
  );
  const checks = await latestLinkChecks(db, urls);
  const docUrls = rows.flatMap((r) =>
    [r.agenda_url, r.minutes_url].filter((u): u is string => u !== null),
  );
  const texts = await latestDocTexts(db, docUrls);
  const govIds = new Set<string>();
  for (const r of rows) {
    if (!r.government_id || !r.meeting_date) continue;
    for (const u of [r.agenda_url, r.minutes_url]) {
      if (u && texts.get(u)?.status === "read") govIds.add(r.government_id);
    }
  }
  const govs = await governmentsById(db, govIds);
  return rows.map((r) => {
    const docText: Partial<Record<MeetingLinkKind, DocTextVerdict>> = {};
    for (const kind of ["agenda", "minutes"] as const) {
      const url = kind === "agenda" ? r.agenda_url : r.minutes_url;
      const t = url ? texts.get(url) : undefined;
      if (!t || t.status === "not_read") continue;
      if (t.status === "unreadable") {
        docText[kind] = { verdict: "unreadable" };
        continue;
      }
      const gov = r.government_id ? govs.get(r.government_id) : undefined;
      if (!gov || !r.meeting_date) continue;
      docText[kind] = classifyDocText(
        { meeting_date: r.meeting_date, title: r.title ?? null, body: r.body ?? null },
        gov,
        t.text,
        kind,
      );
    }
    // The same stored file under both links: two URLs, one sha256, one snapshot (or one URL).
    // Read even when one of the two is now dead: the page served one file as both, so its labels
    // are not to be trusted for this row (deliberately strict; review 2026-12-05).
    const a = r.agenda_url ? texts.get(r.agenda_url) : undefined;
    const m = r.minutes_url ? texts.get(r.minutes_url) : undefined;
    const sameDocument =
      (r.agenda_url !== null && r.agenda_url === r.minutes_url) ||
      (a?.snapshotId != null && a.snapshotId === m?.snapshotId);
    const decide = (maxAgeDays: number) =>
      publishableMeeting(r, checks, now, maxAgeDays, docText, sameDocument);
    return {
      ...r,
      publish: withReading(
        decide(LINK_CHECK_MAX_AGE_DAYS),
        () => decide(LABELLED_LINK_MAX_AGE_DAYS),
        [r.agenda_url, r.minutes_url].some((u) => u !== null && texts.get(u)?.opened === true),
        checks,
      ),
    };
  });
}

async function governmentsById(
  db: D1Database,
  ids: Set<string>,
): Promise<Map<string, DocTextGovernment>> {
  const out = new Map<string, DocTextGovernment>();
  const list = [...ids];
  for (let i = 0; i < list.length; i += LOOKUP_CHUNK) {
    const chunk = list.slice(i, i + LOOKUP_CHUNK);
    const { results } = await db
      .prepare(
        `SELECT id, name, gov_type, state FROM governments WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(chunk))
      .all<{ id: string; name: string; gov_type: string; state: string }>();
    for (const g of results) out.set(g.id, { name: g.name, gov_type: g.gov_type, state: g.state });
  }
  return out;
}

/**
 * The weekly recheck checks a link again once its last check is this old. Runs are 7 days apart, so
 * a link is checked at 14 to 20 days, once more before 28 when that run could not reach it, and
 * still before LINK_CHECK_MAX_AGE_DAYS when a week is missed.
 */
export const LINK_RECHECK_AGE_DAYS = 14;
/**
 * The labelled rows (LABELLED_LINK_MAX_AGE_DAYS) are checked again a slice a day, each row once in
 * this many days. The slice goes by government and date, which stay the same when a page is read
 * again and its rows get new ids, and which spread a site's links over the cycle. A link that never
 * answers cannot take another's place.
 */
export const LABELLED_RECHECK_CYCLE_DAYS = 60;

/** Whether a labelled row's links are checked on `day` (YYYY-MM-DD). */
export function inRecheckSlice(governmentId: string, date: string, day: string): boolean {
  const n = Date.parse(`${day}T00:00:00Z`) / 86_400_000;
  if (!Number.isInteger(n)) throw new Error(`not a day: ${day}`);
  let hash = 0;
  for (const c of `${governmentId} ${date}`) hash = (hash * 31 + c.charCodeAt(0)) % 1_000_003;
  return hash % LABELLED_RECHECK_CYCLE_DAYS === n % LABELLED_RECHECK_CYCLE_DAYS;
}
/** Most rows one GET /admin/meetings/extraction-links answers (D1 binds at most 100). */
export const MAX_EXTRACTION_LINK_IDS = 90;

export interface ExtractionLinks {
  id: number;
  /** Every link of the row, with the time of its latest check; null: never checked. */
  links: { url: string; checkedAt: string | null }[];
}

/**
 * Every link of these extraction rows, by primary key. The public file leaves out the links the
 * gate dropped, but a row with one that was not checked again is withheld all the same.
 */
export async function extractionLinks(
  db: D1Database,
  ids: readonly number[],
): Promise<ExtractionLinks[]> {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT id, agenda_url, minutes_url, video_url FROM page_meeting_extractions
       WHERE id IN (${ids.map((_, i) => `?${i + 1}`).join(",")}) ORDER BY id`,
    )
    .bind(...ids)
    .all<Pick<PageExtractionRow, "id" | "agenda_url" | "minutes_url" | "video_url">>();
  const urls = (r: (typeof results)[number]): string[] => [
    ...new Set([r.agenda_url, r.minutes_url, r.video_url].filter((u): u is string => !!u)),
  ];
  const checks = await latestLinkChecks(db, results.flatMap(urls));
  return results.map((r) => ({
    id: r.id,
    links: urls(r).map((url) => ({ url, checkedAt: checks.get(url)?.checkedAt ?? null })),
  }));
}

/** The links due for a recheck, longest unchecked first, so what one run misses leads the next. */
export function linksDue(rows: readonly ExtractionLinks[], now: Date): string[] {
  const limit = new Date(now.getTime() - LINK_RECHECK_AGE_DAYS * 86_400_000).toISOString();
  const due = new Map<string, string>();
  for (const { links } of rows)
    for (const { url, checkedAt } of links)
      if (checkedAt === null || checkedAt <= limit) due.set(url, checkedAt ?? "");
  return [...due]
    .sort(([a, x], [b, y]) => x.localeCompare(y) || a.localeCompare(b))
    .map(([url]) => url);
}
