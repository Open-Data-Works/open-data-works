/**
 * A refusal is the site's answer to all of us. A site that turned one of our readers away (HTTP
 * 401, 403, 429 or 451, any other 4xx a firewall gives a homepage, or a challenge page) is not
 * asked again by another reader, which would be a way around the block (the principal's rule; the
 * chief's decision, 2026-12-23: for months the outside checker asked for pages the Worker had been
 * refused). The reader that was refused may ask again after REFUSAL_RETRY_DAYS. A reader the site
 * had answered before it first refused the other is no way around anything: it waits those days too,
 * then goes on as before. A site that did not answer, or answered with a server error, refused
 * nobody: another reader may try it.
 *
 * Every queue that hands out addresses to fetch asks `loadSiteAnswers`, so a script never holds an
 * address it may not ask for: the outside checker's (externalQueue), the page checks' (verifyQueue),
 * the crawls' (essentialsQueue, standardCheckQueue), re-discovery's (withoutRefusing), and the
 * Worker's own claims. A script whose addresses come from no queue asks the api first
 * (scripts/lib/refusing-sites.mjs). `site-refusals.test.ts` and `scripts-refusals.test.ts` hold both.
 *
 * What a site last said comes from our own log: website checks, page checks, crawls and meeting
 * loads of the same government, and `everywhere` also the other governments' websites on that host.
 * @module
 */
import {
  ESSENTIALS_STANDARD_FLOW,
  ESSENTIALS_VERIFY_FLOW,
  WEBSITE_VERIFY_FLOW,
} from "./flow-names.js";

/** The api Worker, on Cloudflare's network, or anything a session runs outside it. */
export type SiteReader = "worker" | "outside";

/** Days before the reader a site refused asks it again. */
export const REFUSAL_RETRY_DAYS = 30;

/** A stored check's reasons say the site refused it. 503 and cf_routing (no way there) are not one. */
export const refusedReasonsSql = (column: string): string =>
  `(${column} LIKE '%"blocked:http_4%' OR ${column} LIKE '%"blocked:challenge_page"%'
    OR ${column} LIKE '%"blocked:location"%' OR ${column} LIKE '%"http_451"%')`;
const REFUSED_REASON_RE = /^(?:blocked:(?:http_4\d\d|challenge_page|location)|http_451)$/;
export const isRefusalReason = (reason: string): boolean => REFUSED_REASON_RE.test(reason);

/** An HTTP status that is a refusal. */
export const isRefusalStatus = (status: number): boolean => [401, 403, 429, 451].includes(status);

/** Whose check it was, from the log row: the Worker's unless it says otherwise. */
const outsideSql = (f: string): string =>
  `(${f}.method = 'container'
    OR (${f}.detail LIKE '%"via:%' AND ${f}.detail NOT LIKE '%"via:worker"%'))`;

/** www. and the bare name are one site. Null when the address names no host. */
export function siteHostOf(url: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `http://${url.trim()}`);
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** Why a reader may not ask a site now. */
export interface SiteRefusal {
  /** The reader it turned away. */
  reader: SiteReader;
  /** When it last did. */
  at: string;
  /** When this reader may ask; null when only the one refused may. */
  until: string | null;
}

interface Answer {
  url: string;
  landed: string | null;
  outside: number;
  refused: number;
  /** The first and the last time it gave this answer. */
  since: string;
  at: string;
}
interface Span {
  first: string;
  last: string;
}
interface Last {
  refused?: Span;
  answered?: Span;
}

/** What each site last answered to each reader. */
export class SiteAnswers {
  private readonly last = new Map<string, Map<SiteReader, Last>>();

  add(a: Answer): void {
    const reader: SiteReader = a.outside ? "outside" : "worker";
    const sites = new Set([a.url, a.landed].map((u) => (u ? siteHostOf(u) : null)));
    for (const site of sites) {
      if (site === null) continue;
      let readers = this.last.get(site);
      if (!readers) this.last.set(site, (readers = new Map<SiteReader, Last>()));
      const last = readers.get(reader) ?? {};
      readers.set(reader, last);
      const key = a.refused ? "refused" : "answered";
      const span = last[key];
      last[key] = {
        first: span && span.first < a.since ? span.first : a.since,
        last: span && span.last > a.at ? span.last : a.at,
      };
    }
  }

  /** When the site last refused this reader, if that was its last answer to it. */
  standing(url: string, reader: SiteReader): string | null {
    const last = this.last.get(siteHostOf(url) ?? "")?.get(reader);
    if (!last?.refused) return null;
    return last.answered && last.answered.last > last.refused.last ? null : last.refused.last;
  }

  /**
   * The refusal that keeps `reader` from asking for this address now, or null when it may ask. An
   * answer another reader got does not lift a refusal: that is what asking elsewhere was.
   */
  refusal(url: string, reader: SiteReader, now: Date): SiteRefusal | null {
    const other: SiteReader = reader === "worker" ? "outside" : "worker";
    const own = this.standing(url, reader);
    const others = this.standing(url, other);
    if (others !== null && own === null) {
      const readers = this.last.get(siteHostOf(url) ?? "");
      const answered = readers?.get(reader)?.answered?.first;
      const refused = readers?.get(other)?.refused?.first;
      if (answered === undefined || refused === undefined || answered >= refused)
        return { reader: other, at: others, until: null };
    }
    const at = [own, others].reduce((a, b) => ((a ?? "") > (b ?? "") ? a : b));
    if (at === null) return null;
    const until = new Date(Date.parse(at) + REFUSAL_RETRY_DAYS * 86_400_000).toISOString();
    return now.toISOString() >= until ? null : { reader: at === own ? reader : other, at, until };
  }

  /** Every site this reader may not ask now. */
  refusing(reader: SiteReader, now: Date): string[] {
    return [...this.last.keys()].filter((s) => this.refusal(s, reader, now) !== null).sort();
  }
}

/**
 * Vendors that turned the Worker away wherever it asked (24 of 24 portals, 2026-12-15 to 23): one
 * service whichever client's address it is, so nobody asks for their pages. Their data hosts
 * (VENDOR_API_HOST_RE) are other hosts, read by the meeting loads by their own rules
 * (platform-refusal.ts).
 */
export const VENDOR_API_HOST_RE = /(^|\.)(api\.civicclerk\.com|webapi\.legistar\.com)$/i;
export const WORKER_BLOCKED_HOST_RE = /(^|\.)(civicclerk\.com|legistar\.com|legistar1\.com)$/i;
export const isWorkerBlocked = (url: string): boolean => {
  const site = siteHostOf(url) ?? "";
  return WORKER_BLOCKED_HOST_RE.test(site) && !VENDOR_API_HOST_RE.test(site);
};

/** Governments per look-up: the log rows of a page of a queue, never the whole log. */
const LOAD_CHUNK = 200;
/** Governments one POST /admin/sites/refusing answers for. */
export const MAX_REFUSING_GOVERNMENTS = 1_000;

/**
 * What the sites of these governments last answered. `everywhere` adds the refusals on record for
 * any government's website, for a host several share (a county's site with its towns' pages): one
 * scan of the candidates, so not for the cron.
 */
export async function loadSiteAnswers(
  db: D1Database,
  governmentIds: readonly string[],
  opts: { everywhere?: boolean } = {},
): Promise<SiteAnswers> {
  const answers = new SiteAnswers();
  const ids = [...new Set(governmentIds)];
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += LOAD_CHUNK) {
    const chunk = JSON.stringify(ids.slice(i, i + LOAD_CHUNK));
    const among = "IN (SELECT value FROM json_each(?1))";
    statements.push(
      // `asked: false`: judged on an earlier refusal, no request made.
      db
        .prepare(
          `SELECT f.note AS url, json_extract(f.detail, '$.final_url') AS landed,
                  ${outsideSql("f")} AS outside, ${refusedReasonsSql("f.detail")} AS refused,
                  MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
           FROM flow_runs f
           WHERE f.flow = '${WEBSITE_VERIFY_FLOW}' AND f.subject_id ${among}
             AND f.status IN ('accepted', 'rejected', 'inconclusive', 'unreachable')
             AND json_extract(f.detail, '$.http_status') BETWEEN 200 AND 499
             AND json_extract(f.detail, '$.asked') IS NULL
           GROUP BY 1, 2, 3, 4`,
        )
        .bind(chunk),
      db
        .prepare(
          `SELECT l.url AS url, NULL AS landed, f.method <> 'cron' AS outside,
                  (json_extract(f.detail, '$.reason') IN ('blocked', 'vendor_page_blocked')
                   OR json_extract(f.detail, '$.http_status') IN (401, 403, 429, 451)) AS refused,
                  MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
           FROM flow_runs f
           JOIN essential_locations l ON l.id = json_extract(f.detail, '$.location_id')
           WHERE f.flow = '${ESSENTIALS_VERIFY_FLOW}' AND f.subject_id ${among}
             AND json_extract(f.detail, '$.reason') IS NOT NULL
             AND json_extract(f.detail, '$.asked') IS NULL
             AND (json_extract(f.detail, '$.http_status') BETWEEN 200 AND 499
                  -- robots.txt itself answered with a wall: no page status.
                  OR (json_extract(f.detail, '$.http_status') = 0
                      AND json_extract(f.detail, '$.reason') = 'blocked'))
           GROUP BY 1, 3, 4`,
        )
        .bind(chunk),
      db
        .prepare(
          `SELECT c.url AS url, NULL AS landed, 1 AS outside,
                  e.site_access = 'blocked_waf' AS refused, MIN(e.crawled_at) AS since,
                  MAX(e.crawled_at) AS at
           FROM essential_crawls e JOIN website_candidates c ON c.id = e.website_candidate_id
           WHERE e.government_id ${among} AND e.site_access IN ('ok', 'partial', 'blocked_waf')
           GROUP BY 1, 4`,
        )
        .bind(chunk),
      db
        .prepare(
          `SELECT c.url AS url, NULL AS landed, 1 AS outside, 1 AS refused, MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
           FROM flow_runs f JOIN website_candidates c
             ON c.id = json_extract(f.detail, '$.website_candidate_id')
           WHERE f.flow = '${ESSENTIALS_STANDARD_FLOW}' AND f.subject_id ${among}
             AND f.status = 'blocked_waf'
           GROUP BY 1`,
        )
        .bind(chunk),
      // A loader's refusal is logged with its address; what it read since is on the source.
      db
        .prepare(
          `SELECT json_extract(f.detail, '$.url') AS url, NULL AS landed, 1 AS outside,
                  1 AS refused, MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
           FROM meeting_sources m JOIN flow_runs f
             ON f.flow = 'meetings_load' AND f.subject_id = 'meeting_source:' || m.id
           WHERE m.government_id ${among} AND f.failure_reason LIKE 'wall_4%'
             AND json_extract(f.detail, '$.url') IS NOT NULL
           GROUP BY 1
           UNION ALL
           SELECT m.portal_url, NULL, 1, 0, m.last_fetched_at, m.last_fetched_at FROM meeting_sources m
           WHERE m.government_id ${among} AND m.last_fetched_at IS NOT NULL
             AND m.last_outcome <> 'fetch_failed'`,
        )
        .bind(chunk),
    );
  }
  if (opts.everywhere)
    statements.push(
      db
        .prepare(
          `SELECT c.url AS url, c.final_url AS landed,
                (c.reasons LIKE '%"via:%' AND c.reasons NOT LIKE '%"via:worker"%') AS outside,
                1 AS refused, c.verified_at AS since, c.verified_at AS at
         FROM website_candidates c
         WHERE c.verified_at IS NOT NULL AND ${refusedReasonsSql("c.reasons")}`,
        )
        .bind(),
    );
  for (const { results } of await Promise.all(statements.map((q) => q.all<Answer>())))
    for (const a of results) if (a.url && a.at) answers.add(a);
  return answers;
}

/** The rows a session may ask for: those whose site has not refused us (`urls` of each row). */
export async function withoutRefusing<T>(
  db: D1Database,
  rows: readonly T[],
  governmentOf: (row: T) => string,
  urls: (row: T) => readonly (string | null)[],
  now: Date = new Date(),
): Promise<T[]> {
  const answers = await loadSiteAnswers(db, rows.map(governmentOf), { everywhere: true });
  return rows.filter((r) =>
    urls(r).every((u) => u === null || answers.refusal(u, "outside", now) === null),
  );
}
