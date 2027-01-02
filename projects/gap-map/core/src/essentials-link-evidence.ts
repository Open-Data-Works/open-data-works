/**
 * The proof behind a vendor's page we did not open: the page of the government's own website, as our
 * crawl stored it, that links to the vendor's page (Desk ruling odw-robots-vendor-portals, amended
 * 2026-11-30). Reads the stored copy only; nothing is asked of the vendor or the government.
 * @module
 */
import { crawlPagesScope, landedScope } from "./essentials-crawl.js";
import { ESSENTIALS_VERIFY_FLOW } from "./flow-names.js";
import { extractOutboundLinksWithText } from "./html.js";
import { siteHostOf } from "./site-refusals.js";

/** What the public pages say beside such a location. */
export const UNOPENED_NOTE = "linked from the government's own website; we did not open it";

/**
 * SQL: a confirmed location `l` whose page we never read. `evidence_r2_key` holds the location's own
 * page, so it is empty for these; the page with the link is in the verification's log entry.
 */
export const unopenedSql = (l: string): string =>
  `(${l}.verdict = 'confirmed' AND ${l}.method = 'vendor_link' AND ${l}.evidence_r2_key IS NULL)`;

/**
 * SQL: when we last did open such a page, before its vendor refused us (132 locations, 2026-12-24;
 * the later wall took their stored copy). Null for the others.
 */
export const openedBeforeSql = (l: string): string =>
  `(SELECT MAX(f.ran_at) FROM flow_runs f
    WHERE f.flow = '${ESSENTIALS_VERIFY_FLOW}' AND f.subject_id = ${l}.government_id
      AND f.status = 'confirmed' AND json_extract(f.detail, '$.location_id') = ${l}.id
      AND json_extract(f.detail, '$.reason') <> 'vendor_page_blocked')`;

export interface LinkEvidence {
  /** The stored page (R2). */
  key: string;
  /** Its address on the government's website. */
  url: string;
  /** When our crawl read it. */
  readAt: string;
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

export interface StoredPage {
  key: string;
  url: string;
  finalUrl: string;
  html: string;
}

/** A crawl's stored pages, one by one, so that a reader of the homepage stops there. */
export async function* storedPages(bucket: R2Bucket, prefix: string): AsyncGenerator<StoredPage> {
  const { objects } = await bucket.list({ prefix });
  for (const { key } of objects) {
    // The listing leaves custom metadata out; the object itself carries it.
    const page = await bucket.get(key);
    const meta = page?.customMetadata ?? {};
    const url = meta["url"];
    if (!page || !url || Number(meta["http_status"] ?? 200) !== 200) continue;
    yield { key, url, finalUrl: meta["final_url"] ?? url, html: await page.text() };
  }
}

/**
 * The stored pages that are the government's own: the homepage, what was read under the website's
 * address (its own subdomains too) or where its homepage lands, and the frames that hold the site. A page of the site that
 * redirected to somebody else's (a town's /meetings to the county's) is not.
 */
function ownPages(websiteUrl: string, pages: readonly StoredPage[]): StoredPage[] {
  const home = pages.find((p) => samePageKey(p.url) === samePageKey(websiteUrl));
  const scope = home ? landedScope(websiteUrl, home.finalUrl) : crawlPagesScope(websiteUrl, pages);
  if (scope === null) return [];
  const wholeSite = scope.kind === "site" && scope.prefix === "/";
  const landed = home ? siteHostOf(home.finalUrl) : null;
  return pages.filter((p) => {
    if (p === home) return true;
    const host = siteHostOf(p.finalUrl);
    if (host === scope.host)
      return new URL(p.finalUrl).pathname.toLowerCase().startsWith(scope.prefix);
    if (wholeSite && host?.endsWith(`.${scope.host}`)) return true;
    // The crawl asks for another host's address only when it frames the site (framedPages).
    const asked = siteHostOf(p.url);
    return host !== null && (host === landed || (asked !== scope.host && asked === host));
  });
}

/**
 * The government's own page, as our crawl stored it, that links to the location; null when none does.
 * A location the standard check found has no crawl of its own: the website's latest one serves.
 */
export async function storedLinkTo(
  db: D1Database,
  bucket: R2Bucket,
  locationId: number,
): Promise<LinkEvidence | null> {
  const row = await db
    .prepare(
      // A link that came along from the website's older address (gov-switch.ts) was found by a crawl
      // of that one: its pages are judged against the address they were read at.
      `SELECT l.url, l.found_on_url, c.evidence_r2_prefix AS prefix, c.crawled_at,
              CASE WHEN c.website_candidate_id = l.website_candidate_id THEN w.website_url
                   ELSE COALESCE(o.final_url, o.url) END AS website
       FROM essential_locations l
       JOIN government_websites w ON w.government_id = l.government_id
         AND w.candidate_id = l.website_candidate_id AND w.website_url IS NOT NULL
       JOIN essential_crawls c ON c.government_id = l.government_id
         AND CASE WHEN l.crawl_id IS NULL THEN c.website_candidate_id = l.website_candidate_id
                  ELSE c.id = l.crawl_id END
       JOIN website_candidates o ON o.id = c.website_candidate_id
       WHERE l.id = ? AND c.evidence_r2_prefix IS NOT NULL AND c.pages_fetched > 0
       ORDER BY c.id DESC LIMIT 1`,
    )
    .bind(locationId)
    .first<{
      url: string;
      found_on_url: string | null;
      website: string;
      prefix: string;
      crawled_at: string;
    }>();
  if (!row) return null;
  const pages: StoredPage[] = [];
  for await (const page of storedPages(bucket, row.prefix)) pages.push(page);
  const wanted = samePageKey(row.url);
  const linking = ownPages(row.website, pages).filter((p) =>
    extractOutboundLinksWithText(p.html, p.finalUrl).some((l) => samePageKey(l.url) === wanted),
  );
  const found =
    linking.find((p) => row.found_on_url === p.finalUrl || row.found_on_url === p.url) ??
    linking[0];
  return found ? { key: found.key, url: found.finalUrl, readAt: row.crawled_at } : null;
}
