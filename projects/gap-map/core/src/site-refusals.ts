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
 * loads of the same government, the refusals by host (SITE_REFUSAL_FLOW: one vendor's host has pages
 * of many governments), and `everywhere` also the other governments' websites on that host.
 * @module
 */
import {
  ESSENTIALS_STANDARD_FLOW,
  ESSENTIALS_VERIFY_FLOW,
  SITE_REFUSAL_FLOW,
  WEBSITE_VERIFY_FLOW,
} from "./flow-names.js";
import { challengePage, isWall } from "./bot-wall.js";
import { isPrivateUrl } from "./refused-urls.js";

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

/** The mark on a website the outside checker read although the site had refused the Worker. */
export const REFUSED_WORKER = "refused:worker";
/** The mark in a candidate's reasons that nobody asked: judged on the site's earlier refusal. */
export const NOT_ASKED = "not_asked";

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
    // "x.gov." is x.gov, with the dot a name may end in.
    return u.hostname.toLowerCase().replace(/^www\.|\.+$/g, "") || null;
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
    // The site a redirect led to is the one that refused; the first one answered with the redirect.
    const from =
      a.refused && a.landed && siteHostOf(a.landed) !== null ? [a.landed] : [a.url, a.landed];
    const sites = new Set(from.map((u) => (u ? siteHostOf(u) : null)));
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

/**
 * The check a fetch makes before each address, redirect targets included (PoliteGetter `closed`).
 */
export const closedTo =
  (answers: SiteAnswers, reader: SiteReader, now: Date) =>
  (url: string): SiteRefusal | null =>
    answers.refusal(url, reader, now) ??
    (isWorkerBlocked(url) ? { reader: "worker", at: now.toISOString(), until: null } : null);

/** Every value `flow_runs.status` takes for SITE_REFUSAL_FLOW; `method` is the reader. */
export const SITE_REFUSAL_STATUSES = ["refused", "answered"] as const;

/** One host for all of a vendor's clients: a refusal there is one client's, not the host's. */
export const SHARED_API_HOST = "webapi.legistar.com";
/** A refusal met twice at once (by a script, and in what it then posts) is noted once. */
const SAME_REFUSAL_MS = 60 * 60 * 1000;
/** A script writes a refusal down right after the page it read. */
const MISREAD_PAGE_MS = 5 * 60 * 1000;
/** Refusals written down later have their status, all but a crawl's. */
const STATUS_KEPT_SINCE = "2026-12-25";
/** Refusals of one reader and host that one correction answers for. */
const MAX_STANDING = 10;

/** Whether a check of ours logged a refusal by this host around then (a batch's rows come later). */
async function refusedInLog(db: D1Database, host: string, at: string): Promise<boolean> {
  const near = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
  const row = await db
    .prepare(
      `SELECT 1 AS x FROM flow_runs f
       LEFT JOIN essential_locations l ON l.id = json_extract(f.detail, '$.location_id')
       WHERE f.ran_at BETWEEN ?1 AND ?2 AND f.flow <> ?3
         AND (f.failure_reason LIKE '%wall_4%'
           OR f.detail LIKE '%"blocked:http_4%'
           OR (json_extract(f.detail, '$.http_status') BETWEEN 400 AND 499
             AND json_extract(f.detail, '$.http_status') NOT IN (404, 410)))
         AND (instr(f.subject_id, ?4) > 0 OR instr(f.note, ?4) > 0 OR instr(f.detail, ?4) > 0
           OR instr(l.url, ?4) > 0)
       LIMIT 1`,
    )
    .bind(near(-MISREAD_PAGE_MS), near(SAME_REFUSAL_MS), SITE_REFUSAL_FLOW, host)
    .first();
  return row !== null;
}

/**
 * Notes what a host said to a reader, for every government with pages there: each refusal, and the
 * first answer after one.
 */
export async function noteSiteAnswer(
  db: D1Database,
  a: {
    url: string;
    reader: SiteReader;
    refused: boolean;
    at: string;
    /** Of the page called a refusal, when known: what correctMisreadRefusal has to go by. */
    status?: number | undefined;
    /** That page, kept in R2 (keepRefusalPage, or a page check's own). */
    wallKey?: string | null | undefined;
    /** A firewall's header said it was a challenge: the site's own no, whatever the page shows. */
    byHeader?: boolean | undefined;
  },
): Promise<void> {
  const host = siteHostOf(a.url);
  if (host === null || host === SHARED_API_HOST) return;
  const last = await db
    .prepare(
      `SELECT status, ran_at, json_extract(detail, '$.http_status') AS http,
              json_extract(detail, '$.wall_r2_key') AS key FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND method = ? ORDER BY ran_at DESC, id DESC LIMIT 1`,
    )
    .bind(SITE_REFUSAL_FLOW, host, a.reader)
    .first<{ status: string; ran_at: string; http: number | null; key: string | null }>();
  const stands = last?.status === "refused";
  // A page read before the refusal may be reported after it.
  if (!a.refused && (!stands || a.at <= last.ran_at)) return;
  // After a page we only took for a refusal, anything but that page again is news: the correction of
  // the first (correctMisreadRefusal) must not lift the second.
  const again =
    isRefusalStatus(last?.http ?? 0) ||
    (last?.http == null && last?.key == null && a.status === undefined) ||
    (last?.key != null &&
      a.wallKey != null &&
      a.status === last.http &&
      pageHash(last.key) === pageHash(a.wallKey));
  if (a.refused && stands && again && Date.parse(a.at) - Date.parse(last.ran_at) < SAME_REFUSAL_MS)
    return;
  const detail = {
    ...(a.status === undefined ? {} : { http_status: a.status }),
    ...(a.wallKey ? { wall_r2_key: a.wallKey } : {}),
    ...(a.byHeader ? { challenge_header: true } : {}),
    ...(isPrivateUrl(a.url) ? {} : { url: a.url }),
  };
  await db
    .prepare(
      "INSERT INTO flow_runs (flow, subject_id, status, method, ran_at, detail) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      SITE_REFUSAL_FLOW,
      host,
      a.refused ? "refused" : "answered",
      a.reader,
      a.at,
      a.refused ? JSON.stringify(detail) : null,
    )
    .run();
}

/** The page's own hash, which ends every key a refused page is kept under. */
const pageHash = (key: string): string => /-([0-9a-f]{24})(?:\.wall)?\.html$/.exec(key)?.[1] ?? key;

/** Longest page kept as proof of a refusal, or of its misreading. */
export const MAX_REFUSAL_PAGE_CHARS = 64_000;

/** Keeps a page that was called a refusal; its key, or null when it may not be kept. */
export async function keepRefusalPage(
  bucket: R2Bucket,
  p: { url: string; status: number; at: string; body: string },
): Promise<string | null> {
  const host = siteHostOf(p.url);
  if (host === null || p.body === "" || isPrivateUrl(p.url)) return null;
  const body = p.body.slice(0, MAX_REFUSAL_PAGE_CHARS);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const stamp = new Date(p.at)
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "");
  const key = `site-refusals/${host}/${stamp}-${hex}.html`;
  await bucket.put(key, body, {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
    customMetadata: { url: p.url, http_status: String(p.status), fetched_at: p.at },
  });
  return key;
}

/** One refusal on record that was our own misreading of a page the site did serve. */
export interface MisreadRefusal {
  host: string;
  reader: SiteReader;
  /** A short slug: what was misread. */
  reason: string;
  /** The page read then, for a refusal recorded without it. */
  page?: { url: string; status: number; at: string; body: string };
  /** Governments whose own logs may keep the host closed: the answer says whether they do. */
  governmentIds?: readonly string[];
  /** False: say what would be written. */
  apply: boolean;
}
export type MisreadOutcome =
  | {
      ok: true;
      applied: boolean;
      refusal_ids: number[];
      answered_at: string;
      proof: string | null;
      /** Whether another log (a page check, a crawl) of `governmentIds` still closes the host to this
       * reader; null when none were named, so not looked up. */
      still_closed: boolean | null;
    }
  | { ok: false; error: string };

/**
 * Notes that a site answered where we wrote down a refusal, and never deletes the refusal. Only our
 * own reading can be undone: the page must have come with status 200 and be no wall by today's rule,
 * and it must be the page of the reader's standing refusal. Where several stand, each needs its page or
 * must be the same reading noted again. A site that said no (401, 403, 429, 451) stays closed. The note
 * carries the moment of the refusal, so a later one still stands: also the same misreading in a
 * government's own page checks or crawls (`still_closed`).
 */
export async function correctMisreadRefusal(
  db: D1Database,
  bucket: R2Bucket,
  m: MisreadRefusal,
): Promise<MisreadOutcome> {
  const no = (error: string): MisreadOutcome => ({ ok: false, error });
  interface Standing {
    id: number;
    ran_at: string;
    note: string | null;
    status: number | null;
    key: string | null;
    url: string | null;
    by_header: number | null;
  }
  const { results: rows } = await db
    .prepare(
      `SELECT id, ran_at, note, json_extract(detail, '$.http_status') AS status,
              json_extract(detail, '$.wall_r2_key') AS key, json_extract(detail, '$.url') AS url,
              json_extract(detail, '$.challenge_header') AS by_header
       FROM flow_runs f WHERE flow = ?1 AND subject_id = ?2 AND method = ?3 AND status = 'refused'
         AND NOT EXISTS (SELECT 1 FROM flow_runs a WHERE a.flow = ?1 AND a.subject_id = ?2
           AND a.method = ?3 AND a.status = 'answered' AND a.ran_at > f.ran_at)
       ORDER BY ran_at LIMIT ${MAX_STANDING + 1}`,
    )
    .bind(SITE_REFUSAL_FLOW, m.host, m.reader)
    .all<Standing>();
  const newest = rows.at(-1);
  if (newest === undefined) return no("no refusal of this reader stands for this host");
  if (rows.length > MAX_STANDING) return no("too many refusals stand for this host");
  if (rows.some((r) => r.by_header))
    return no("a firewall's header named it a challenge: it is the site's own, not a misreading");
  const own = rows.find((r) => r.status !== null && r.status !== 200);
  if (own)
    return no(`a refusal came with HTTP ${own.status}: it is the site's own, not a misreading`);

  const misread = (body: string): string | null =>
    body.trim() === ""
      ? "an empty page proves nothing"
      : isWall({ status: 200, body }) || challengePage(body) !== null
        ? "today's rule still reads this page as a wall"
        : null;
  // Each refusal kept with its page is proved by that page.
  const proved: { url: string | null; ran_at: string }[] = [];
  for (const r of rows) {
    if (r.key === null || r.status !== 200) continue;
    const object = await bucket.get(r.key);
    const wrong = object ? misread(await object.text()) : "the page kept of it cannot be read";
    if (wrong) return no(wrong);
    proved.push(r);
  }
  let page: MisreadRefusal["page"];
  if (proved.length > 0) {
    if (m.page) return no("the page of this refusal is kept: it is the proof, send no other");
  } else {
    const first = rows[0]!;
    page = m.page;
    if (!page) return no("no page of this refusal is kept: send the page that was read");
    if (siteHostOf(page.url) !== m.host || isPrivateUrl(page.url))
      return no("the page is not one of this host's that may be kept");
    if (Math.abs(Date.parse(page.at) - Date.parse(first.ran_at)) > MISREAD_PAGE_MS)
      return no("the page was not read when the refusal was written down");
    if (first.url !== null && first.url !== page.url)
      return no(`the page is not the one that was read as a refusal: ${first.url}`);
    if (page.status !== 200) return no("the page must have come with status 200");
    if (page.body.length > MAX_REFUSAL_PAGE_CHARS) return no("the page is too long to keep whole");
    const wrong = misread(page.body);
    if (wrong) return no(wrong);
    if (first.status === null && (first.note !== null || first.ran_at >= STATUS_KEPT_SINCE))
      return no("this refusal was written down without its status: it may be the site's own");
    proved.push(first);
  }
  for (const r of rows) {
    // A run's own report notes the reading again without its page: a crawl's, which has no status
    // either, or a batch sent twice. Any other status 200 may be a real challenge at that address.
    const same = proved.some(
      (p) =>
        p === r ||
        (r.key === null &&
          r.url !== null &&
          r.url === p.url &&
          (r.status === null || r.ran_at === p.ran_at) &&
          Math.abs(Date.parse(r.ran_at) - Date.parse(p.ran_at)) <= MISREAD_PAGE_MS),
    );
    if (!same) return no("another refusal stands that the page says nothing about");
    if (r.status === null && (await refusedInLog(db, m.host, r.ran_at)))
      return no("a check of this host was refused at that time: it may be the site's own");
  }

  const answeredAt = new Date(Date.parse(newest.ran_at) + 1).toISOString();
  let stillClosed: boolean | null = null;
  if (m.governmentIds && m.governmentIds.length > 0) {
    const seen = await loadSiteAnswers(db, m.governmentIds, { everywhere: true });
    seen.add({
      ...{ url: m.host, landed: null, outside: m.reader === "outside" ? 1 : 0, refused: 0 },
      ...{ since: answeredAt, at: answeredAt },
    });
    stillClosed = seen.refusal(m.host, m.reader, new Date()) !== null;
  }
  const answer = {
    refusal_ids: rows.map((r) => r.id),
    answered_at: answeredAt,
    still_closed: stillClosed,
  };
  const kept = rows.find((r) => r.key !== null)?.key ?? null;
  if (!m.apply) return { ok: true, applied: false, proof: kept, ...answer };
  const proof = kept ?? (page ? await keepRefusalPage(bucket, page) : null);
  if (proof === null) return no("the page could not be kept");
  await db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, ran_at, note, detail)
       VALUES (?, ?, 'answered', ?, ?, ?, ?)`,
    )
    .bind(
      SITE_REFUSAL_FLOW,
      m.host,
      m.reader,
      answeredAt,
      `misread: ${m.reason}`,
      JSON.stringify({
        corrects: answer.refusal_ids,
        r2_key: proof,
        noted_at: new Date().toISOString(),
      }),
    )
    .run();
  return { ok: true, applied: true, proof, ...answer };
}

/**
 * SQL: every website on record that refused us when last asked. One kept after a refusal keeps the
 * date of the check that confirmed it; when it refused is REFUSAL_RETRY_DAYS before its retry_after.
 */
const REFUSED_WEBSITES_SQL = `SELECT c.url AS url, c.final_url AS landed,
    (c.reasons LIKE '%"via:%' AND c.reasons NOT LIKE '%"via:worker"%'
      AND c.reasons NOT LIKE '%"${REFUSED_WORKER}"%') AS outside,
    COALESCE(CASE WHEN c.reasons LIKE '%"retry_after:%'
      THEN strftime('%Y-%m-%dT%H:%M:%fZ', substr(c.reasons, instr(c.reasons, 'retry_after:') + 12, 24),
                    '-${REFUSAL_RETRY_DAYS} days') END, c.verified_at) AS at
  FROM website_candidates c
  WHERE (${refusedReasonsSql("c.reasons")} OR c.reasons LIKE '%"${REFUSED_WORKER}"%')
    AND c.reasons NOT LIKE '%"${NOT_ASKED}"%'`;

/** SQL: a website check `f` that was refused. A page rejected for its host or title keeps no wall. */
const REFUSED_WEBSITE_CHECK_SQL = `(${refusedReasonsSql("f.detail")}
  OR COALESCE(json_extract(f.detail, '$.http_status') IN (401, 403, 429, 451), 0))`;

/** SQL: the host of an address, as siteHostOf gives it. */
export const hostSql = (url: string): string => {
  // Some listed addresses have no scheme.
  const at = `CASE instr(${url}, '//') WHEN 0 THEN 1 ELSE instr(${url}, '//') + 2 END`;
  const rest = `lower(substr(${url}, ${at}))`;
  // A port, or a query right after the host, is not part of it.
  const cut = `replace(replace(replace(${rest}, ':', '/'), '?', '/'), '#', '/')`;
  const host = `substr(${rest}, 1, instr(${cut} || '/', '/') - 1)`;
  return `CASE WHEN ${host} LIKE 'www.%' THEN substr(${host}, 5) ELSE ${host} END`;
};

/**
 * SQL: a crawl `e` counts for its candidate's own host. One of a website that has moved read the new
 * host, whose answer lifts no refusal of the old one; recordCrawls notes that by the host it read.
 */
const CRAWL_OF_ITS_HOST_SQL = `(e.site_access = 'blocked_waf' OR c.final_url IS NULL
  OR ${hostSql("c.final_url")} = ${hostSql("c.url")})`;

/** What a host said to a reader, by the log: the first time it answered it, or a refusal. */
export interface SiteNote {
  reader: SiteReader;
  status: (typeof SITE_REFUSAL_STATUSES)[number];
  at: string;
}
/** A host whose last answer to one of our readers was a refusal, and what is not noted of it yet. */
export interface UnnotedHost {
  host: string;
  notes: SiteNote[];
}

/**
 * For what was read before noteSiteAnswer: the hosts whose last answer to a reader was a refusal,
 * from the page checks away from governments' own sites, the crawls and the websites on record, with
 * what noteUnnotedHosts has to add. Writes nothing. It reads the whole page-check and website-check
 * log (some 5 seconds), in steps, so the database can answer others in between: never in one request
 * with a write (2026-12-24: together they overloaded it).
 */
export async function unnotedRefusingHosts(db: D1Database): Promise<UnnotedHost[]> {
  type Row = { host: string; outside: number; refused: number; since: string; at: string };
  const rows = async (sql: string, ...binds: string[]) =>
    (
      await db
        .prepare(sql)
        .bind(...binds)
        .all<Row>()
    ).results.filter((r) => r.at && r.host && r.host !== SHARED_API_HOST);
  const read = [
    ...(await rows(
      `SELECT ${hostSql("l.url")} AS host, f.method <> 'cron' AS outside,
              (json_extract(f.detail, '$.reason') IN ('blocked', 'vendor_page_blocked')) AS refused,
              MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
       FROM flow_runs f
       JOIN essential_locations l ON l.id = json_extract(f.detail, '$.location_id')
       WHERE f.flow = '${ESSENTIALS_VERIFY_FLOW}' AND l.host_kind <> 'own_site'
         AND json_extract(f.detail, '$.reason') IS NOT NULL
         AND json_extract(f.detail, '$.asked') IS NULL
         AND (json_extract(f.detail, '$.http_status') BETWEEN 200 AND 499
              OR json_extract(f.detail, '$.reason') IN ('blocked', 'vendor_page_blocked'))
       GROUP BY 1, 2, 3`,
    )),
    ...(await rows(
      `SELECT ${hostSql("c.url")} AS host, 1 AS outside, e.site_access = 'blocked_waf' AS refused,
              MIN(e.crawled_at) AS since, MAX(e.crawled_at) AS at
       FROM essential_crawls e JOIN website_candidates c ON c.id = e.website_candidate_id
       WHERE e.site_access IN ('ok', 'blocked_waf') AND ${CRAWL_OF_ITS_HOST_SQL}
       GROUP BY 1, 3`,
    )),
    ...(await rows(
      `SELECT ${hostSql("COALESCE(k.landed, k.url)")} AS host, k.outside AS outside, 1 AS refused,
              MIN(k.at) AS since, MAX(k.at) AS at
       FROM (${REFUSED_WEBSITES_SQL}) k
       GROUP BY 1, 2`,
    )),
  ];
  const refusedHosts = [...new Set(read.filter((r) => r.refused).map((r) => r.host))];
  if (refusedHosts.length === 0) return [];
  // Read since at another address of the host: each answer counts where it landed.
  const landed = hostSql("COALESCE(json_extract(f.detail, '$.final_url'), f.note)");
  read.push(
    ...(await rows(
      `SELECT ${landed} AS host, ${outsideSql("f")} AS outside, 0 AS refused,
              MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
       FROM flow_runs f
       WHERE f.flow = '${WEBSITE_VERIFY_FLOW}'
         AND f.status IN ('accepted', 'rejected', 'inconclusive', 'unreachable')
         AND json_extract(f.detail, '$.http_status') BETWEEN 200 AND 499
         AND ${landed} IN (SELECT value FROM json_each(?1))
         AND NOT ${REFUSED_WEBSITE_CHECK_SQL} AND json_extract(f.detail, '$.asked') IS NULL
       GROUP BY 1, 2`,
      JSON.stringify(refusedHosts),
    )),
  );
  const noted = new Map(
    (
      await db
        .prepare(
          `SELECT subject_id AS host, method, status, MIN(ran_at) AS first, MAX(ran_at) AS last
           FROM flow_runs WHERE flow = '${SITE_REFUSAL_FLOW}' GROUP BY 1, 2, 3`,
        )
        .all<{ host: string; method: string; status: string } & Span>()
    ).results.map((r) => [`${r.host} ${r.method} ${r.status}`, r]),
  );
  /** Only the first and last count (SiteAnswers), so a time between two noted ones adds nothing. */
  const adds = (host: string, n: SiteNote) => {
    const span = noted.get(`${host} ${n.reader} ${n.status}`);
    const at = Date.parse(n.at);
    return (
      span === undefined ||
      at < Date.parse(span.first) - SAME_REFUSAL_MS ||
      at > Date.parse(span.last) + SAME_REFUSAL_MS
    );
  };
  const answers = new SiteAnswers();
  const notes = new Map<string, SiteNote[]>();
  for (const r of read) {
    answers.add({ ...r, url: r.host, landed: null });
    const reader: SiteReader = r.outside ? "outside" : "worker";
    const of = notes.get(r.host) ?? [];
    notes.set(r.host, of);
    // When each reader was first answered decides who may ask after the wait.
    if (!r.refused) of.push({ reader, status: "answered", at: r.since });
    else for (const at of new Set([r.since, r.at])) of.push({ reader, status: "refused", at });
  }
  return refusedHosts.sort().flatMap((host) => {
    const stands = (["worker", "outside"] as const).filter((r) => answers.standing(host, r));
    // A refusal that a later answer lifted is no news; nor is what is noted.
    const missing = (notes.get(host) ?? []).filter(
      (n) => (n.status === "answered" || stands.includes(n.reader)) && adds(host, n),
    );
    return stands.length > 0 && missing.length > 0 ? [{ host, notes: missing }] : [];
  });
}

/** Hosts one POST /admin/sites/note-refusing writes. */
export const MAX_NOTED_HOSTS = 250;
/** Notes of one host: each reader's answers and refusals from each of the four logs. */
export const MAX_NOTES_PER_HOST = 16;

/**
 * Writes what unnotedRefusingHosts found, for at most MAX_NOTED_HOSTS hosts. One statement: a host's
 * notes all go in or none does. A note already there is not written again.
 */
export async function noteUnnotedHosts(
  db: D1Database,
  hosts: readonly UnnotedHost[],
): Promise<number> {
  const rows = hosts.flatMap(({ host, notes }) =>
    notes.map((n) => [host, n.reader, n.status, n.at]),
  );
  const { meta } = await db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, method, status, note, ran_at)
       SELECT DISTINCT '${SITE_REFUSAL_FLOW}', json_extract(j.value, '$[0]'),
              json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), 'from the log',
              json_extract(j.value, '$[3]')
       FROM json_each(?1) j
       WHERE NOT EXISTS (
         SELECT 1 FROM flow_runs f
         WHERE f.flow = '${SITE_REFUSAL_FLOW}' AND f.subject_id = json_extract(j.value, '$[0]')
           AND f.method = json_extract(j.value, '$[1]') AND f.status = json_extract(j.value, '$[2]')
           AND f.ran_at = json_extract(j.value, '$[3]'))`,
    )
    .bind(JSON.stringify(rows))
    .run();
  return meta.changes;
}

/** Governments per look-up: the log rows of a page of a queue, never the whole log. */
const LOAD_CHUNK = 200;
/** Governments one POST /admin/sites/refusing answers for. */
export const MAX_REFUSING_GOVERNMENTS = 1_000;

/**
 * What the sites of these governments last answered. `everywhere` adds the refusals on record for
 * any government's website, for a host several share (a county's site with its towns' pages): one
 * scan of the candidates, so not for the cron. `meetingLoads` adds what the meeting loaders were
 * refused, for any government, by sources not loaded since: one scan of the sources, and the log of
 * the failing ones by its index. `into`: more governments for answers already loaded.
 */
export async function loadSiteAnswers(
  db: D1Database,
  governmentIds: readonly string[],
  opts: { everywhere?: boolean; meetingLoads?: boolean; into?: SiteAnswers } = {},
): Promise<SiteAnswers> {
  const answers = opts.into ?? new SiteAnswers();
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
                  ${outsideSql("f")} AS outside, ${REFUSED_WEBSITE_CHECK_SQL} AS refused,
                  MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
           FROM flow_runs f
           WHERE f.flow = '${WEBSITE_VERIFY_FLOW}' AND f.subject_id ${among}
             AND f.status IN ('accepted', 'rejected', 'inconclusive', 'unreachable')
             -- A challenge page can come as a 503.
             AND (json_extract(f.detail, '$.http_status') BETWEEN 200 AND 499
                  OR ${REFUSED_WEBSITE_CHECK_SQL})
             AND json_extract(f.detail, '$.asked') IS NULL
           GROUP BY 1, 2, 3, 4`,
        )
        .bind(chunk),
      db
        .prepare(
          `SELECT l.url AS url, json_extract(f.detail, '$.final_url') AS landed, f.method <> 'cron' AS outside,
                  (json_extract(f.detail, '$.reason') IN ('blocked', 'vendor_page_blocked')
                   OR json_extract(f.detail, '$.http_status') IN (401, 403, 429, 451)) AS refused,
                  MIN(f.ran_at) AS since, MAX(f.ran_at) AS at
           FROM flow_runs f
           JOIN essential_locations l ON l.id = json_extract(f.detail, '$.location_id')
           WHERE f.flow = '${ESSENTIALS_VERIFY_FLOW}' AND f.subject_id ${among}
             AND json_extract(f.detail, '$.reason') IS NOT NULL
             AND json_extract(f.detail, '$.asked') IS NULL
             AND (json_extract(f.detail, '$.http_status') BETWEEN 200 AND 499
                  -- robots.txt itself answered with a wall (no page status), or a 503 challenge.
                  OR json_extract(f.detail, '$.reason') IN ('blocked', 'vendor_page_blocked'))
           GROUP BY 1, 2, 3, 4`,
        )
        .bind(chunk),
      db
        .prepare(
          `SELECT c.url AS url, NULL AS landed, 1 AS outside,
                  e.site_access = 'blocked_waf' AS refused, MIN(e.crawled_at) AS since,
                  MAX(e.crawled_at) AS at
           FROM essential_crawls e JOIN website_candidates c ON c.id = e.website_candidate_id
           -- partial says nothing: a wall came down halfway (noted by host), or a server error.
           WHERE e.government_id ${among} AND e.site_access IN ('ok', 'blocked_waf')
             AND ${CRAWL_OF_ITS_HOST_SQL}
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
           FROM meeting_sources m CROSS JOIN flow_runs f -- m first: by its id, not the whole log
             ON f.flow = 'meetings_load' AND f.subject_id = 'meeting_source:' || m.id
           WHERE m.government_id ${among} AND f.failure_reason LIKE 'wall_%'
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
  if (!opts.into)
    statements.push(
      db
        .prepare(
          `SELECT subject_id AS url, NULL AS landed, method = 'outside' AS outside,
                status = 'refused' AS refused, MIN(ran_at) AS since, MAX(ran_at) AS at
         FROM flow_runs WHERE flow = '${SITE_REFUSAL_FLOW}' GROUP BY 1, 3, 4`,
        )
        .bind(),
    );
  if (opts.everywhere)
    statements.push(
      db
        .prepare(
          `SELECT url, landed, outside, 1 AS refused, at AS since, at FROM (${REFUSED_WEBSITES_SQL})
           WHERE at IS NOT NULL`,
        )
        .bind(),
    );
  if (opts.meetingLoads)
    statements.push(
      db
        .prepare(
          `WITH met AS (
             SELECT json_extract(f.detail, '$.url') AS url, f.ran_at AS at,
                    ${hostSql("json_extract(f.detail, '$.url')")} AS host
             FROM meeting_sources m CROSS JOIN flow_runs f -- m first, as above
               ON f.flow = 'meetings_load' AND f.subject_id = 'meeting_source:' || m.id
             WHERE m.last_outcome = 'fetch_failed' AND f.failure_reason LIKE 'wall_%'
               AND json_extract(f.detail, '$.url') IS NOT NULL),
           -- Another client of the same host may have been read since.
           loaded AS (
             SELECT ${hostSql("m.portal_url")} AS host, MAX(m.last_fetched_at) AS at
             FROM meeting_sources m WHERE m.last_outcome <> 'fetch_failed' GROUP BY 1)
           SELECT met.url AS url, NULL AS landed, 1 AS outside, 1 AS refused,
                  MIN(met.at) AS since, MAX(met.at) AS at
           FROM met LEFT JOIN loaded ON loaded.host = met.host
           WHERE met.at > COALESCE(loaded.at, '') GROUP BY 1`,
        )
        .bind(),
    );
  for (const { results } of await Promise.all(statements.map((q) => q.all<Answer>())))
    for (const a of results) if (a.url && a.at) answers.add(a);
  return answers;
}

/**
 * Rows a queue looks at per query. Not the caller's `limit`: sites that refused us never leave some
 * queues, and stepping over them one by one runs into D1's queries per request.
 */
export const QUEUE_PAGE = 200;

/** Keeps the rows a session may ask for, page after page: those whose site has not refused us. */
export function refusalFilter(
  db: D1Database,
  now: Date = new Date(),
): <T>(
  rows: readonly T[],
  governmentOf: (row: T) => string,
  urls: (row: T) => readonly (string | null)[],
) => Promise<T[]> {
  let into: SiteAnswers | undefined;
  return async (rows, governmentOf, urls) => {
    // What is known everywhere is read with the first page only.
    const answers = await loadSiteAnswers(
      db,
      rows.map(governmentOf),
      into ? { into } : { everywhere: true },
    );
    into = answers;
    return rows.filter((r) =>
      urls(r).every((u) => u === null || answers.refusal(u, "outside", now) === null),
    );
  };
}
