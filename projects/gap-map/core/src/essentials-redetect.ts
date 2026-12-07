/**
 * Lane B, layer 2: the next-best page when verification rejected the crawl's pick.
 *
 * A crawl stores every page it read in R2 but records only the best guess per category. When
 * verification rejects that guess (a treasurer's staff page for the budget, a BS&A tax lookup the
 * detector no longer proposes), the same pages often link a better one. This re-reads the crawl's
 * stored pages (no fetch: nothing touches the government's site), runs the current detector, and
 * proposes the best hit not yet proposed as a `pending` location, for a category whose every
 * proposal on the current website was rejected. Verification then judges it like any guess.
 *
 * At most MAX_CRAWL_PROPOSALS crawl guesses per category and website, so a category whose pages
 * hold nothing good ends; a hit below MIN_REDETECT_SCORE (an item link, a PDF download) is not
 * proposed. The crawl's sitemap is not stored, so sitemap-only paths are not re-proposed.
 *
 * Layer rule: writes only essential_locations and government_essentials (plus flow_runs); reads
 * layer 1's current website and never writes it.
 * @module
 */
import {
  crawlHitLists,
  crawlPagesScope,
  crawlScope,
  hostKind,
  refreshEssentials,
} from "./essentials-crawl.js";
import type { CrawledPage, FoundHit } from "./essentials-crawl.js";
import { DETECT_METHODS, ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import { recordFlowRun } from "./flow-runs.js";
import type { VendorCategory } from "./vendors.js";

export const ESSENTIALS_REDETECT_FLOW = "essentials_redetect";

/** What one (government, category) redetect ended as (flow_runs.status). */
export const REDETECT_STATUSES = [
  "proposed", // a new pending location
  "exhausted", // the stored pages hold no other hit worth proposing
  "no_pages", // the crawl's pages are not in R2
] as const;
export type RedetectStatus = (typeof REDETECT_STATUSES)[number];

/** Crawl guesses (any DETECT_METHODS method) per category and website, the first one included. */
export const MAX_CRAWL_PROPOSALS = 3;
/**
 * Below this a hit is an item link or a bare path word (url_path 0.55 less an item penalty): the
 * page that lists it is the category's, not the item. A strong label to a PDF (0.85 - 0.35) stays.
 */
export const MIN_REDETECT_SCORE = 0.45;
/**
 * Governments per call. Each reads up to MAX_CRAWLS_READ crawls of one listing and MAX_CRAWL_PAGES
 * + MAX_PROBE_PAGES objects each from R2 (≤ 24 operations, ≤ 22 pages of ≤ 300 KB to parse) plus a
 * few D1 queries: 10
 * stays well under a Worker's subrequest limit (1,000) and leaves CPU headroom.
 */
export const MAX_REDETECT_GOVERNMENTS = 10;
/** Crawls of one website read per government (a site crawled again after a partial read). */
const MAX_CRAWLS_READ = 2;

interface QueueRow {
  government_id: string;
  candidate_id: number;
  website_url: string;
  categories: string;
}

interface LocationRow {
  category: string;
  url: string;
}

interface CrawlRow {
  id: number;
  evidence_r2_prefix: string;
}

export interface RedetectProposal {
  government_id: string;
  category: VendorCategory;
  url: string;
  method: string;
  score: number;
  label: string | null;
}

export interface RedetectResult {
  checked: number;
  proposed: number;
  exhausted: number;
  no_pages: number;
  /** In a dry run, what would be proposed (nothing is written). */
  proposals?: RedetectProposal[];
  next: string | null;
}

/** Same page for our purpose: host without www, path without a trailing slash, query. */
export function samePageKey(url: string): string {
  try {
    const u = new URL(url);
    return (
      u.hostname.toLowerCase().replace(/^www\./, "") +
      decodeURIComponentSafe(u.pathname).replace(/\/+$/, "").toLowerCase() +
      u.search
    );
  } catch {
    return url.toLowerCase();
  }
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * The best hit for the category whose page was not proposed before, or null. Ranking is the
 * crawl's own (score, then the shorter URL; ties keep the order the crawl met them), so with
 * nothing proposed yet this is exactly the crawl's pick.
 */
export function nextBestHit<T extends FoundHit>(
  lists: readonly T[][],
  category: VendorCategory,
  proposed: ReadonlySet<string>,
): T | null {
  const hits = lists
    .flat()
    .filter((h) => h.category === category)
    .sort((a, b) => b.score - a.score || a.url.length - b.url.length);
  for (const h of hits) {
    if (h.score < MIN_REDETECT_SCORE) return null;
    if (!proposed.has(samePageKey(h.url))) return h;
  }
  return null;
}

/** The pages a crawl stored in R2 (`recordCrawls`), with the URL each was fetched from. */
async function storedPages(bucket: R2Bucket, prefix: string): Promise<CrawledPage[]> {
  const pages: CrawledPage[] = [];
  const listed = await bucket.list({ prefix });
  for (const obj of listed.objects) {
    // The listing leaves custom metadata out; the object itself carries it.
    const body = await bucket.get(obj.key);
    const meta = body?.customMetadata ?? {};
    const url = meta["url"];
    if (!body || !url) continue;
    pages.push({
      url,
      finalUrl: meta["final_url"] ?? url,
      status: Number(meta["http_status"] ?? 200),
      body: await body.text(),
    });
  }
  return pages;
}

/**
 * Proposes the next-best crawl hit for every category of a government whose every proposal on its
 * current website was rejected, paged by government id (repeat with `next` until null). With
 * `dryRun`, returns what it would propose and writes nothing.
 */
export async function redetectRejected(
  db: D1Database,
  bucket: R2Bucket,
  opts: { afterId?: string; limit?: number; reason: string; dryRun?: boolean },
  now: () => Date = () => new Date(),
): Promise<RedetectResult> {
  const limit = Math.min(
    Math.max(opts.limit ?? MAX_REDETECT_GOVERNMENTS, 1),
    MAX_REDETECT_GOVERNMENTS,
  );
  const methods = DETECT_METHODS.map((m) => `'${m}'`).join(", ");
  const { results } = await db
    .prepare(
      `WITH pairs AS (
         SELECT l.government_id, w.candidate_id, w.website_url, l.category
         FROM essential_locations l
         JOIN government_websites w ON w.government_id = l.government_id AND w.status = 'found'
           AND w.candidate_id = l.website_candidate_id
         JOIN governments g ON g.id = l.government_id AND g.is_active = 1
         WHERE l.government_id > ?1
         GROUP BY l.government_id, l.category
         HAVING SUM(l.verdict <> 'rejected') = 0
            AND SUM(l.method IN (${methods})) < ?3)
       SELECT government_id, candidate_id, website_url, group_concat(category) AS categories
       FROM pairs p
       -- A pair this reason already found nothing more for is not read again until the website is
       -- crawled again; a new reason (after a detector change) reads it afresh.
       WHERE NOT EXISTS (SELECT 1 FROM flow_runs f
                         WHERE f.flow = '${ESSENTIALS_REDETECT_FLOW}' AND f.subject_id = p.government_id
                           AND f.method = ?4 AND f.status IN ('exhausted', 'no_pages')
                           AND json_extract(f.detail, '$.category') = p.category
                           AND json_extract(f.detail, '$.website_candidate_id') = p.candidate_id
                           AND COALESCE(json_extract(f.detail, '$.latest_crawl_id'), 0) >=
                               (SELECT COALESCE(MAX(c.id), 0) FROM essential_crawls c
                                WHERE c.government_id = p.government_id
                                  AND c.website_candidate_id = p.candidate_id))
       GROUP BY government_id ORDER BY government_id LIMIT ?2`,
    )
    .bind(opts.afterId ?? "", limit, MAX_CRAWL_PROPOSALS, opts.reason)
    .all<QueueRow>();

  const out: RedetectResult = { checked: 0, proposed: 0, exhausted: 0, no_pages: 0, next: null };
  if (opts.dryRun) out.proposals = [];
  for (const g of results) {
    const categories = g.categories
      .split(",")
      .filter((c): c is VendorCategory => (ESSENTIAL_CATEGORIES as string[]).includes(c));
    out.checked += categories.length;
    let scope = crawlScope(g.website_url);
    const { results: crawls } = await db
      .prepare(
        `SELECT id, evidence_r2_prefix FROM essential_crawls
         WHERE government_id = ? AND website_candidate_id = ? AND pages_fetched > 0
           AND evidence_r2_prefix IS NOT NULL
         ORDER BY crawled_at DESC LIMIT ?`,
      )
      .bind(g.government_id, g.candidate_id, MAX_CRAWLS_READ)
      .all<CrawlRow>();
    // Each hit keeps the crawl whose stored page named it: the location traces to that page.
    const lists: (FoundHit & { crawlId: number })[][] = [];
    for (const [i, crawl] of crawls.entries()) {
      const pages = await storedPages(bucket, crawl.evidence_r2_prefix);
      // The latest crawl's homepage says where the site lives (landedScope).
      if (i === 0) scope = crawlPagesScope(g.website_url, pages);
      for (const list of crawlHitLists(g.website_url, pages, null))
        lists.push(list.map((h) => ({ ...h, crawlId: crawl.id })));
    }
    const latestCrawlId = crawls.reduce((m, c) => Math.max(m, c.id), 0);
    const { results: locations } = await db
      .prepare(
        `SELECT category, url FROM essential_locations
         WHERE government_id = ? AND website_candidate_id = ?`,
      )
      .bind(g.government_id, g.candidate_id)
      .all<LocationRow>();
    const at = now().toISOString();
    for (const category of categories) {
      const proposed = new Set(
        locations.filter((l) => l.category === category).map((l) => samePageKey(l.url)),
      );
      const hit = scope && lists.length > 0 ? nextBestHit(lists, category, proposed) : null;
      if (!hit || !scope) {
        const status: RedetectStatus = lists.length === 0 ? "no_pages" : "exhausted";
        out[status]++;
        if (!opts.dryRun)
          await recordFlowRun(db, {
            flow: ESSENTIALS_REDETECT_FLOW,
            subjectId: g.government_id,
            status,
            method: opts.reason,
            detail: {
              website_candidate_id: g.candidate_id,
              category,
              latest_crawl_id: latestCrawlId,
            },
          });
        continue;
      }
      const score = Math.round(hit.score * 1000) / 1000;
      if (opts.dryRun) {
        out.proposals?.push({
          government_id: g.government_id,
          category,
          url: hit.url,
          method: hit.method,
          score,
          label: hit.label,
        });
        out.proposed++;
        continue;
      }
      const crawlId = hit.crawlId;
      const inserted = await db
        .prepare(
          `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
             host_kind, vendor, method, score, label, found_on_url, crawl_id, source_ref, verdict,
             found_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
           ON CONFLICT (government_id, website_candidate_id, category, url) DO NOTHING
           RETURNING id`,
        )
        .bind(
          g.government_id,
          g.candidate_id,
          category,
          hit.url,
          hostKind(scope, hit),
          hit.vendor,
          hit.method,
          score,
          hit.label,
          hit.foundOn,
          crawlId,
          `redetect:${opts.reason}`,
          at,
        )
        .first<{ id: number }>();
      if (!inserted) {
        out.exhausted++;
        continue;
      }
      out.proposed++;
      await recordFlowRun(db, {
        flow: ESSENTIALS_REDETECT_FLOW,
        subjectId: g.government_id,
        status: "proposed",
        method: opts.reason,
        detail: {
          website_candidate_id: g.candidate_id,
          category,
          location_id: inserted.id,
          crawl_id: crawlId,
          score,
        },
      });
      // A pending guess keeps the category out of confirmed_none until verify has judged it.
      await refreshEssentials(db, g.government_id, g.candidate_id, at);
    }
  }
  const last = results[results.length - 1];
  out.next = results.length === limit && last ? last.government_id : null;
  return out;
}
