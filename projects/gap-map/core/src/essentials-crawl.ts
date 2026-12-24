/**
 * Lane B, layer 2: record a crawl of a found website and where its civic essentials live.
 *
 * A script fetches the pages (robots.txt honoured, our real User-Agent, a small page budget —
 * `scripts/essentials-crawl.mjs`) and posts them; this stores each page raw in R2 under
 * `essentials/`, logs the crawl, runs the detector over the pages' links and sitemap, and
 * records every best guess per category as a `pending` location. A guess is never a fact:
 * only a verification fetch confirms it, and only research confirms an absence.
 *
 * Layer rule (user, 2026-10-14): this module writes only essential_crawls,
 * essential_locations, essential_absences and government_essentials (plus the shared,
 * append-only flow_runs). It reads layer 1 (the current website) and never writes it.
 * @module
 */
import { isVendorOriginHost } from "./cisa-dotgov.js";
import { recordFlowRun } from "./flow-runs.js";
import { QUEUE_PAGE, hostSql, noteSiteAnswer, refusalFilter } from "./site-refusals.js";
import { compactHtml, extractOutboundLinksWithText, pageBaseUrl } from "./html.js";
import type { OutboundLink } from "./html.js";
import { isHomepageEcho, pageFeatures } from "./page-features.js";
import {
  CATEGORY_RULES,
  ESSENTIAL_CATEGORIES,
  METHOD_SCORE,
  bestPerCategory,
  detectFromLinks,
  detectFromSitemap,
  linkPenalty,
} from "./essentials-detect.js";
import type { EssentialHit } from "./essentials-detect.js";
import type { VendorCategory } from "./vendors.js";

export const ESSENTIALS_CRAWL_FLOW = "essentials_crawl";

/** What a crawl could read of a site (essential_crawls.site_access). */
export const SITE_ACCESS = [
  "ok",
  "partial",
  "blocked_waf",
  "blocked_robots",
  "unreachable",
] as const;
export type SiteAccess = (typeof SITE_ACCESS)[number];

/** essential_locations.verdict */
export const ESSENTIAL_VERDICTS = ["pending", "confirmed", "rejected", "unreadable"] as const;
export type EssentialVerdict = (typeof ESSENTIAL_VERDICTS)[number];

/**
 * government_essentials.status — derived, never set by hand. `stale`: the row is keyed to a
 * website lane A no longer stands behind (withdrawn or replaced); it is kept for provenance and
 * counts nowhere (supersedeStaleEssentials). `not_found`: the standard check
 * (essentials-standard.ts) ran in full on this website and found nothing not already judged — a
 * dated finding, not a proof of absence (Desk ruling `directory-not-found`, applied to layer 2).
 */
export const ESSENTIAL_STATUSES = [
  "found",
  "none_found",
  "confirmed_none",
  "not_found",
  "unresolved",
  "stale",
] as const;
export type EssentialStatus = (typeof ESSENTIAL_STATUSES)[number];

/** essential_locations.host_kind */
export const HOST_KINDS = ["own_site", "vendor", "other_site"] as const;
export type HostKind = (typeof HOST_KINDS)[number];

/**
 * Location verdicts that may still prove a category is there, so they hold confirmed_none back:
 * a guess not judged yet, or a page that could not be read (a wall says nothing about the
 * category). Mirrors layer 1's LIVE_LEAD_VERDICTS (website-absence.ts).
 */
export const LIVE_LOCATION_VERDICTS: readonly EssentialVerdict[] = ["pending", "unreadable"];
const LIVE_SQL = LIVE_LOCATION_VERDICTS.map((v) => `'${v}'`).join(", ");

/** Publishers of an absence (essential_absences.publisher). */
export const ABSENCE_PUBLISHERS = ["crawl", "research", "manual"] as const;
const PUBLISHERS_SQL = ABSENCE_PUBLISHERS.map((p) => `'${p}'`).join(", ");

/**
 * A crawl absence an admin re-crawl request withdrew (requestRecrawl) is kept, renamed
 * `crawl_superseded:<its id>` (the id keeps the (government, website, category, publisher) key
 * unique when a site is re-crawled twice). It is no longer a publisher: refreshEssentials counts
 * only ABSENCE_PUBLISHERS, and the research and county-elections queues read `crawl` only.
 */
export const SUPERSEDED_CRAWL_PUBLISHER = "crawl_superseded";

/**
 * essential_absences.publisher of a standard check that ran in full and found nothing new, and
 * the prefix of the source_ref of a location it proposed (essentials-standard.ts). Not an
 * ABSENCE_PUBLISHER: it never pairs with research into confirmed_none; it makes a pair `not_found`.
 */
export const STANDARD_CHECK_PUBLISHER = "standard_check";

/**
 * Pages per site per crawl. Buffalo and Hampton served the pilot's first crawl, then 403'd
 * our later requests: stay well under what trips a WAF.
 */
export const MAX_CRAWL_PAGES = 8;
/**
 * Where a category's page usually is when no link names it: a site's own `/budget`, `/finance`,
 * `/transparency` under the website's prefix. The crawl probes them (robots.txt and the delay
 * still apply) only when its pages and sitemap gave the category no hit. 2026-11-30 research on
 * 300 budget misses: 17 confirmed, 6 of them NJ sites whose "Government Transparency" page no
 * homepage link reaches.
 */
export const PROBE_PATHS: Partial<Record<VendorCategory, readonly string[]>> = {
  budget_finance: ["budget", "finance", "transparency"],
};
/** Probe pages a crawl may add beyond MAX_CRAWL_PAGES: every PROBE_PATHS path of one category. */
export const MAX_PROBE_PAGES = 3;
/** 5 reports × 8 pages × 300 KB keeps one request well inside Worker memory. */
export const MAX_CRAWL_REPORTS = 5;
export const MAX_PAGE_CHARS = 300_000;
export const MAX_SITEMAP_URLS = 3000;

export interface CrawledPage {
  url: string;
  status: number;
  finalUrl: string;
  body: string;
}

export interface CrawlReport {
  governmentId: string;
  candidateId: number;
  siteAccess: SiteAccess;
  crawledAt: string;
  pages: CrawledPage[];
  /** null when the site has no sitemap. */
  sitemapUrls: string[] | null;
  /** The page that refused us: the homepage, or one where a wall came down halfway. */
  refusedUrl?: string;
}

/** Where a crawl may look, given the government's website URL. */
export interface CrawlScope {
  /** "site": the whole host under `prefix`; "page": one page hosted on another
   * government's site (a county page for a township) — only its off-host links count. */
  kind: "site" | "page";
  host: string;
  prefix: string;
}

const HOME_FILE_RE = /^(home|index|default|main)(\.\w+)?$/i;
/** A path segment that is a landing alias, not a name: x.gov/en, x.gov/Home, x.gov/home-page. */
const HOME_SEGMENT_RE = /^(home|index|default|main|welcome|en|en-us|us|home-?page|home_page)$/i;

/** SharePoint's page libraries: a home file inside one is the homepage of the folder above. */
const SHAREPOINT_LIBRARY_RE = /^(pages|sitepages)$/i;

/** Wix free sites live under their owner's own subdomain: `<owner>.wixsite.com/<site>/...`. */
const WIX_HOST_RE = /\.wixsite\.com$/i;

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");

/**
 * The website's own part of its host. `https://x.gov/Home` and `https://lamarcountyms.gov/ms/`
 * are whole sites; `https://in.gov/counties/shelby/` is a site under its directory; a file
 * page such as `normanmn.gov/residents/cities/borup.php` is a page on someone else's site,
 * and everything else on that host belongs to its owner (pilot: Borup MN, Sharon Twp PA).
 */
export function crawlScope(websiteUrl: string): CrawlScope | null {
  let u: URL;
  try {
    u = new URL(websiteUrl);
  } catch {
    return null;
  }
  const host = bareHost(u.hostname);
  // Repeated slashes collapse: a recorded website `https://www.rogersar.gov//` (14 found
  // websites in Nov 2026) is the whole site, not a site under "//" that no link can be inside.
  const pathname = u.pathname.replace(/\/{2,}/g, "/");
  const parts = pathname.split("/").filter(Boolean);
  // A Wix free site sits on its owner's own subdomain (townofaurora.wixsite.com/townhall): the
  // whole subdomain is the site. Read as a page, every link inside it was out of scope (13 found
  // websites, Nov 2026).
  if (WIX_HOST_RE.test(host)) return { kind: "site", host, prefix: "/" };
  // Landing aliases at the end are the homepage of the folder above, with or without a trailing
  // slash: nola.gov/home/, allentownpa.gov/en-us/, byesvilleoh.gov/welcome/home/ (30 found
  // websites, 716K people, Nov 2026 were scoped to /home/ and the like, outside every nav link).
  const dir = [...parts];
  let alias = false;
  for (;;) {
    const seg = dir[dir.length - 1];
    if (seg === undefined) break;
    const named = HOME_SEGMENT_RE.test(seg) && (dir.length === 1 || pathname.endsWith("/"));
    if (!HOME_FILE_RE.test(seg) && !named) break;
    dir.pop();
    alias = true;
  }
  if (alias) {
    // SharePoint keeps every page, the homepage included, under a "Pages" library
    // (fayettecounty.wv.gov/Pages/default.aspx): the site is its parent, or its pages at /commission
    // and /news fall outside the scope (112 found websites, 3.8M people, Nov 2026).
    if (dir.length > 0 && SHAREPOINT_LIBRARY_RE.test(dir[dir.length - 1] ?? "")) dir.pop();
    return { kind: "site", host, prefix: `/${dir.join("/")}`.replace(/\/?$/, "/").toLowerCase() };
  }
  if (pathname.endsWith("/") || parts.length === 0)
    return { kind: "site", host, prefix: pathname.toLowerCase() };
  return { kind: "page", host, prefix: pathname.toLowerCase() };
}

/**
 * The vendor origin a website's homepage lands on, when the website is stored as the
 * government's real domain in front of it (cityofindependence.org on
 * ky-independence.civicplus.com, websiteUrlFor): the host its pages and links are really on.
 * Null when the landing stays on the website's host, is no vendor origin, or the website is
 * itself on one.
 */
export function originBehind(websiteUrl: string, landingUrl?: string | null): string | null {
  const scope = crawlScope(websiteUrl);
  if (!scope || !landingUrl) return null;
  let landed: string;
  try {
    landed = bareHost(new URL(landingUrl).hostname);
  } catch {
    return null;
  }
  if (landed === scope.host || !isVendorOriginHost(landed) || isVendorOriginHost(scope.host))
    return null;
  return landed;
}

/**
 * The crawl scope once the homepage has been fetched: on the vendor origin it landed on
 * (originBehind), the whole origin host, whatever path the landing had; or every page and link
 * reads as another host's. Otherwise the website's own scope.
 */
export function landedScope(websiteUrl: string, landingUrl?: string | null): CrawlScope | null {
  const origin = originBehind(websiteUrl, landingUrl);
  return origin ? { kind: "site", host: origin, prefix: "/" } : crawlScope(websiteUrl);
}

/**
 * landedScope from a crawl's pages. The homepage is the page fetched at the website's URL (the
 * crawl fetches it first, but pages read back from R2 come in key order). A crawl made while the
 * website was still stored as its vendor origin has no such page: its shortest-path page on a
 * vendor origin was its homepage.
 */
export function crawlPagesScope(
  websiteUrl: string,
  pages: readonly Pick<CrawledPage, "url" | "finalUrl">[],
): CrawlScope | null {
  const home = pages.find((p) => p.url === websiteUrl);
  if (home) return landedScope(websiteUrl, home.finalUrl);
  const onOrigin = pages
    .map((p) => {
      try {
        const u = new URL(p.url);
        return isVendorOriginHost(u.hostname) ? { p, depth: u.pathname.length } : null;
      } catch {
        return null;
      }
    })
    .filter((x) => x !== null)
    .sort((a, b) => a.depth - b.depth)[0];
  return landedScope(websiteUrl, onOrigin?.p.url);
}

/** Whether a link may locate a category for the government that owns `scope`. */
export function inScope(scope: CrawlScope, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (bareHost(u.hostname) !== scope.host) return true; // vendor portals, other sites it links
  if (scope.kind === "page") return false;
  return u.pathname.toLowerCase().startsWith(scope.prefix);
}

/** A CMS module on the government's own host (CivicPlus /AgendaCenter) is still its own site. */
export function hostKind(scope: CrawlScope, hit: EssentialHit): HostKind {
  let host: string;
  try {
    host = bareHost(new URL(hit.url).hostname);
  } catch {
    return "other_site";
  }
  if (host === scope.host) return "own_site";
  return hit.vendor ? "vendor" : "other_site";
}

/** A sitemap's `<loc>` URLs, and whether it is an index of sitemaps. All in One SEO wraps
 * each loc in CDATA (`<loc><![CDATA[https://x.gov/page-sitemap.xml]]></loc>`): read as a bare
 * loc, every such sitemap was empty (round 2, Nov 2026). */
export function sitemapLocs(xml: string): { index: boolean; urls: string[] } {
  const urls: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\s\]]+)\s*(?:\]\]>)?\s*<\/loc>/gi))
    urls.push(m[1]!.replace(/&amp;/g, "&"));
  return { index: /<sitemapindex[\s>]/i.test(xml), urls };
}

/** Child sitemaps of pages first, then of posts (a town's election and budget notices are
 * posts), and tags, categories, users and the like last: only a few sitemaps are read per site,
 * and WordPress lists its users sitemap before its posts. Stable within a rank. */
export function orderSitemaps(urls: readonly string[]): string[] {
  const rank = (u: string) =>
    /page/i.test(u)
      ? 0
      : /post|news|article|blog/i.test(u) && !/tag|categor|author|user/i.test(u)
        ? 1
        : 2;
  return urls
    .map((u, i) => ({ u, i, r: rank(u) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.u);
}

/** At most this many frames of one page are fetched. */
export const MAX_FRAMES = 2;
const FRAME_SRC_RE = /<(i?frame)\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
/** Embedded widgets, never a site's menu or content. */
const WIDGET_FRAME_RE =
  /youtube|vimeo|google\.com\/(maps|calendar)|maps\.|calendar|ctz=|%40|@|facebook|twitter|instagram|arcgis|googletagmanager|recaptcha|weather/i;

/**
 * The frames of a page that hold the site itself, to fetch as pages: a frameset's frames
 * (montgomerycountyny.gov/florida/ frames its navbar and main page; locketownship.com frames
 * locketwp.com), an iframe on the site's own host (cityofathol.us keeps its menu in menu.html), and
 * the iframe of a shell page with next to no links of its own (cheektowaga.gov frames tocny.org).
 * All read as one page with no menu before (round 2, Nov 2026). Another host's iframe on a page
 * with links of its own is an embed, and widgets (maps, calendars, video) are never pages.
 */
export function framedPages(html: string, baseUrl: string, scope: CrawlScope): string[] {
  const frameset = /<frameset[\s>]/i.test(html);
  const shell =
    frameset ||
    extractOutboundLinksWithText(html, baseUrl).filter((l) => inScope(scope, l.url)).length <= 2;
  const out: string[] = [];
  const base = pageBaseUrl(html, null, baseUrl);
  for (const m of html.matchAll(FRAME_SRC_RE)) {
    if (!frameset && m[1]!.toLowerCase() === "frame") continue;
    const raw = (m[2] ?? m[3] ?? m[4] ?? "").replace(/&amp;/g, "&").trim();
    if (!raw || WIDGET_FRAME_RE.test(raw)) continue;
    let u: URL;
    try {
      u = new URL(raw, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    // A frame on the site's own host must sit inside its scope; another host is where the site
    // moved, which only a frameset or a shell page says.
    if (bareHost(u.hostname) === scope.host ? !inScope(scope, u.toString()) : !shell) continue;
    u.hash = "";
    const url = u.toString();
    if (url === baseUrl || out.includes(url)) continue;
    out.push(url);
    if (out.length >= MAX_FRAMES) break;
  }
  return out;
}

type ParseResult = { ok: true; via: string; reports: CrawlReport[] } | { ok: false; error: string };

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isHttpUrl = (x: unknown): x is string => typeof x === "string" && /^https?:\/\//i.test(x);

/** Validates POST /admin/essentials/crawls: {via, reports: [...]}. */
export function parseCrawlReports(body: unknown): ParseResult {
  if (!isObj(body)) return { ok: false, error: "body must be an object" };
  const via = body["via"];
  const raw = body["reports"];
  if (typeof via !== "string" || !/^[a-z0-9_-]{1,32}$/.test(via))
    return { ok: false, error: "via (short slug) is required" };
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CRAWL_REPORTS)
    return { ok: false, error: `reports must be an array of 1–${MAX_CRAWL_REPORTS}` };
  const reports: CrawlReport[] = [];
  for (const [i, r] of raw.entries()) {
    if (!isObj(r)) return { ok: false, error: `reports[${i}] must be an object` };
    const gid = r["government_id"];
    const cid = r["website_candidate_id"];
    const access = r["site_access"];
    const at = r["crawled_at"];
    const pages = r["pages"];
    const sitemap = r["sitemap_urls"] ?? null;
    if (typeof gid !== "string" || gid === "" || typeof cid !== "number" || !Number.isInteger(cid))
      return { ok: false, error: `reports[${i}] needs government_id and website_candidate_id` };
    if (typeof access !== "string" || !(SITE_ACCESS as readonly string[]).includes(access))
      return {
        ok: false,
        error: `reports[${i}].site_access must be one of ${SITE_ACCESS.join(", ")}`,
      };
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)))
      return { ok: false, error: `reports[${i}].crawled_at must be an ISO time` };
    if (!Array.isArray(pages) || pages.length > MAX_CRAWL_PAGES + MAX_PROBE_PAGES)
      return {
        ok: false,
        error: `reports[${i}].pages must be an array of at most ${MAX_CRAWL_PAGES + MAX_PROBE_PAGES}`,
      };
    if (
      sitemap !== null &&
      (!Array.isArray(sitemap) || !sitemap.every((u) => typeof u === "string"))
    )
      return { ok: false, error: `reports[${i}].sitemap_urls must be an array of URLs or null` };
    const parsed: CrawledPage[] = [];
    for (const p of pages as unknown[]) {
      if (
        !isObj(p) ||
        !isHttpUrl(p["url"]) ||
        !isHttpUrl(p["final_url"]) ||
        typeof p["status"] !== "number" ||
        typeof p["body"] !== "string"
      )
        return { ok: false, error: `reports[${i}]: each page needs url, final_url, status, body` };
      parsed.push({
        url: p["url"],
        finalUrl: p["final_url"],
        status: p["status"],
        body: compactHtml(p["body"], MAX_PAGE_CHARS),
      });
    }
    const refusedUrl = r["refused_url"];
    if (refusedUrl !== undefined && !isHttpUrl(refusedUrl))
      return { ok: false, error: `reports[${i}].refused_url must be a URL` };
    reports.push({
      ...(refusedUrl === undefined ? {} : { refusedUrl }),
      governmentId: gid,
      candidateId: cid,
      siteAccess: access as SiteAccess,
      crawledAt: new Date(at).toISOString(),
      pages: parsed,
      sitemapUrls: sitemap === null ? null : sitemap.slice(0, MAX_SITEMAP_URLS),
    });
  }
  return { ok: true, via, reports };
}

export interface FoundHit extends EssentialHit {
  /** The page whose link named it, or "sitemap". */
  foundOn: string;
}

/**
 * The PROBE_PATHS addresses of one category on the site the homepage landed on: under the
 * website's prefix, on the landed host's scheme. None for a page scope (a township's page on a
 * county's site: the paths would be the county's), nor when the landing left the scope's host.
 */
export function probeUrls(
  websiteUrl: string,
  landingUrl: string,
  category: VendorCategory,
): string[] {
  const paths = PROBE_PATHS[category];
  const scope = landedScope(websiteUrl, landingUrl);
  if (!paths || !scope || scope.kind !== "site") return [];
  let landed: URL;
  try {
    landed = new URL(landingUrl);
  } catch {
    return [];
  }
  if (bareHost(landed.hostname) !== scope.host) return [];
  return paths.map((p) => `${landed.protocol}//${landed.host}${scope.prefix}${p}`);
}

/**
 * A probed page that exists is itself the category's guess (method url_path, found on itself):
 * answered 200, landed inside the scope on an address that still names the category (a redirect
 * to a 2020 committee page does not), and is not the homepage again (Oswego NY's /budget).
 */
function probeHits(
  websiteUrl: string,
  scope: CrawlScope,
  pages: readonly CrawledPage[],
): FoundHit[] {
  const home = pages.find((p) => p.url === websiteUrl);
  if (!home || home.status !== 200) return [];
  const hits: FoundHit[] = [];
  for (const category of ESSENTIAL_CATEGORIES) {
    const probes = new Set(probeUrls(websiteUrl, home.finalUrl, category));
    if (probes.size === 0) continue;
    const rule = CATEGORY_RULES[category];
    for (const page of pages) {
      if (!probes.has(page.url) || page.status !== 200 || !page.body) continue;
      let landed: URL;
      try {
        landed = new URL(page.finalUrl);
      } catch {
        continue;
      }
      const path = landed.pathname.toLowerCase();
      if (bareHost(landed.hostname) !== scope.host || !inScope(scope, page.finalUrl)) continue;
      if (!rule.path.test(path) || rule.exclude?.test(path) === true) continue;
      // The homepage again, or a script shell with nothing to judge (any path of a React site).
      if (isHomepageEcho(page, home)) continue;
      const f = pageFeatures(page.body);
      if (f.text === "" || f.text === f.title) continue;
      const url = `${landed.origin}${landed.pathname}${landed.search}`;
      hits.push({
        category,
        url,
        method: "url_path",
        score: METHOD_SCORE.url_path - linkPenalty(category, url, "", scope.host),
        vendor: null,
        label: null,
        foundOn: page.url,
      });
    }
  }
  return hits;
}

/** The best hit per category across a crawl's pages and sitemap, within the website's scope. */
export function detectCrawl(
  websiteUrl: string,
  pages: readonly CrawledPage[],
  sitemapUrls: readonly string[] | null,
): Partial<Record<VendorCategory, FoundHit>> {
  return bestPerCategory(...crawlHitLists(websiteUrl, pages, sitemapUrls));
}

/** Every hit of a crawl within the website's scope: one list per page, plus the sitemap's. */
export function crawlHitLists(
  websiteUrl: string,
  pages: readonly CrawledPage[],
  sitemapUrls: readonly string[] | null,
): FoundHit[][] {
  const scope = crawlPagesScope(websiteUrl, pages);
  if (!scope) return [];
  const lists: FoundHit[][] = [];
  for (const page of pages) {
    if (page.status !== 200 || !page.body) continue;
    const links: OutboundLink[] = extractOutboundLinksWithText(page.body, page.finalUrl).filter(
      (l) => inScope(scope, l.url),
    );
    lists.push(
      detectFromLinks(links, { siteHost: scope.host }).map((h) => ({ ...h, foundOn: page.url })),
    );
  }
  if (scope.kind === "site" && sitemapUrls) {
    const urls = sitemapUrls.filter((u) => inScope(scope, u));
    lists.push(detectFromSitemap(urls).map((h) => ({ ...h, foundOn: "sitemap" })));
  }
  // Only a probe that yielded: an empty list would read as pages to a caller counting lists.
  const probed = scope.kind === "site" ? probeHits(websiteUrl, scope, pages) : [];
  if (probed.length > 0) lists.push(probed);
  return lists;
}

async function pageKey(prefix: string, body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}${hex}.html`;
}

export interface CrawlSummary {
  crawls: number;
  /** Reports for a website lane A no longer stands behind (changed or withdrawn): skipped. */
  stale: number;
  locations: number;
  absences: number;
}

interface CurrentWebsite {
  website_url: string | null;
  website_candidate_id: number | null;
  website_status: string;
}

/** Records crawl reports: raw pages to R2, the crawl row, pending locations, crawl absences. */
export async function recordCrawls(
  db: D1Database,
  bucket: R2Bucket,
  reports: readonly CrawlReport[],
  via: string,
  now: () => Date = () => new Date(),
): Promise<CrawlSummary> {
  const summary: CrawlSummary = { crawls: 0, stale: 0, locations: 0, absences: 0 };
  for (const r of reports) {
    // Layer 1, read only: the website lane A currently stands behind (migration 0005).
    const current = await db
      .prepare(
        `SELECT w.website_url, w.candidate_id AS website_candidate_id, w.status AS website_status
         FROM governments g JOIN government_websites w ON w.government_id = g.id
         WHERE g.id = ? AND g.is_active = 1`,
      )
      .bind(r.governmentId)
      .first<CurrentWebsite>();
    if (
      !current?.website_url ||
      current.website_status !== "found" ||
      current.website_candidate_id !== r.candidateId
    ) {
      summary.stale++;
      continue;
    }
    const at = now().toISOString();
    const prefix = `essentials/${r.governmentId}/${r.candidateId}/${r.crawledAt.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "")}/`;
    // Objects are named by their body: a page with the same bytes as one already stored (a probe
    // that redirected to the homepage) would replace it and its url. The first, the homepage, stays.
    const stored = new Set<string>();
    for (const p of r.pages) {
      if (!p.body) continue;
      const key = await pageKey(prefix, p.body);
      if (stored.has(key)) continue;
      stored.add(key);
      await bucket.put(key, p.body, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: {
          government_id: r.governmentId,
          website_candidate_id: String(r.candidateId),
          url: p.url,
          final_url: p.finalUrl,
          http_status: String(p.status),
          crawled_at: r.crawledAt,
          via,
        },
      });
    }
    const crawl = await db
      .prepare(
        `INSERT INTO essential_crawls (government_id, website_candidate_id, site_access,
           pages_fetched, sitemap_urls, evidence_r2_prefix, crawled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .bind(
        r.governmentId,
        r.candidateId,
        r.siteAccess,
        r.pages.length,
        r.sitemapUrls === null ? null : r.sitemapUrls.length,
        prefix,
        r.crawledAt,
      )
      .first<{ id: number }>();
    summary.crawls++;
    const scope = crawlPagesScope(current.website_url, r.pages);
    const best = detectCrawl(current.website_url, r.pages, r.sitemapUrls);
    const writes: D1PreparedStatement[] = [];
    for (const category of ESSENTIAL_CATEGORIES) {
      const hit = best[category];
      if (hit && scope) {
        writes.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO essential_locations (government_id, website_candidate_id,
                 category, url, host_kind, vendor, method, score, label, found_on_url, crawl_id,
                 verdict, found_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
            )
            .bind(
              r.governmentId,
              r.candidateId,
              category,
              hit.url,
              hostKind(scope, hit),
              hit.vendor,
              hit.method,
              Math.round(hit.score * 1000) / 1000,
              hit.label,
              hit.foundOn,
              crawl?.id ?? null,
              at,
            ),
        );
        summary.locations++;
      } else if (r.siteAccess === "ok" && Object.keys(best).length > 0) {
        // A crawl that found nothing at all is a blank page (a scripted site), not evidence.
        // A crawl miss is weak evidence (27% of pilot misses were real pages): it never
        // confirms an absence on its own.
        writes.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO essential_absences (government_id, website_candidate_id,
                 category, publisher, source_ref, note, recorded_at)
               VALUES (?, ?, ?, 'crawl', ?, ?, ?)`,
            )
            .bind(
              r.governmentId,
              r.candidateId,
              category,
              crawl ? `essential_crawls:${crawl.id}` : null,
              `no link, label or sitemap path in ${r.pages.length} pages`,
              at,
            ),
        );
        summary.absences++;
      }
    }
    if (writes.length > 0) await db.batch(writes);
    await refreshEssentials(db, r.governmentId, r.candidateId, at);
    const refused = r.refusedUrl !== undefined || r.siteAccess === "blocked_waf";
    if (refused || r.siteAccess === "ok")
      await noteSiteAnswer(db, {
        url: r.refusedUrl ?? (refused ? null : r.pages[0]?.finalUrl) ?? current.website_url,
        reader: "outside",
        refused,
        at: r.crawledAt,
      });
    await recordFlowRun(db, {
      flow: ESSENTIALS_CRAWL_FLOW,
      subjectId: r.governmentId,
      status: r.siteAccess,
      method: via,
      detail: {
        website_candidate_id: r.candidateId,
        pages: r.pages.length,
        sitemap_urls: r.sitemapUrls?.length ?? null,
        found: Object.keys(best),
      },
    });
  }
  return summary;
}

/**
 * Re-derives government_essentials for one government from its current website's locations
 * and absences: found = a confirmed location; confirmed_none = a research absence plus one
 * more publisher (the crawl's) and no live guess (LIVE_LOCATION_VERDICTS); not_found = a
 * standard check ran in full and found nothing new (its absence) and no guess is live; none_found =
 * any absence; otherwise unresolved. A crawl absence alone never confirms: 16 of 58 pilot crawl
 * misses were real pages (essentials-research.ts).
 *
 * Which confirmed location: the highest score, except for meetings, where a meetings platform
 * found by research (newest first) comes before every crawl find older than it. Research proposes a platform for
 * meetings when the crawl's find went quiet (meetings-rediscover.ts: Rockport TX moved from its
 * AgendaCenter to CivicClerk); research locations carry no score, so they used to lose to the
 * stale portal (22 governments on 2026-12-20).
 */
/**
 * essential_locations.method of a research find: essentials-research.ts's
 * ESSENTIALS_RESEARCH_PUBLISHER (not imported: that module imports this one; a test ties them).
 */
export const RESEARCH_METHOD = "research";

export async function refreshEssentials(
  db: D1Database,
  governmentId: string,
  candidateId: number,
  at: string,
): Promise<void> {
  await db.batch(refreshEssentialsStatements(db, governmentId, candidateId, at));
}

const pathSql = (url: string) => {
  const rest = `substr(${url}, instr(${url}, '://') + 3)`;
  return `lower(rtrim(substr(${rest}, instr(${rest} || '/', '/')), '/'))`;
};
/**
 * SQL (inside refreshEssentialsStatements): 1 for a page on another host while the same path is
 * confirmed on the website's own host. The website moved and the page moved with it
 * (website-moves.ts): the new address is the one to show, whatever either was scored.
 */
const LEFT_BEHIND_SQL = `EXISTS (
  SELECT 1 FROM government_websites w JOIN essential_locations t
    ON t.government_id = w.government_id AND t.website_candidate_id = w.candidate_id
  WHERE w.government_id = ?1 AND w.candidate_id = ?3 AND t.category = ?2
    AND t.verdict = 'confirmed' AND t.id <> essential_locations.id
    AND ${hostSql("t.url")} = ${hostSql("w.website_url")}
    AND ${hostSql("essential_locations.url")} <> ${hostSql("w.website_url")}
    AND ${pathSql("t.url")} <> ''
    AND ${pathSql("t.url")} = ${pathSql("essential_locations.url")})`;

/** refreshEssentials as statements, for a caller that runs them in its own atomic batch. */
export function refreshEssentialsStatements(
  db: D1Database,
  governmentId: string,
  candidateId: number,
  at: string,
): D1PreparedStatement[] {
  return ESSENTIAL_CATEGORIES.map((category) =>
    db
      .prepare(
        `INSERT INTO government_essentials (government_id, category, website_candidate_id,
           status, location_id, updated_at)
         SELECT ?1, ?2, ?3,
           CASE
             WHEN loc.id IS NOT NULL THEN 'found'
             WHEN abs.research > 0 AND abs.publishers > 1 AND live.n = 0 THEN 'confirmed_none'
             WHEN std.n > 0 AND live.n = 0 THEN 'not_found'
             WHEN abs.publishers > 0 THEN 'none_found'
             ELSE 'unresolved'
           END,
           loc.id, ?4
         FROM (SELECT 1) one
         LEFT JOIN (SELECT id FROM essential_locations
                    WHERE government_id = ?1 AND website_candidate_id = ?3 AND category = ?2
                      AND verdict = 'confirmed'
                    ORDER BY ${LEFT_BEHIND_SQL},
                             CASE WHEN ?2 = 'meetings' AND method = '${RESEARCH_METHOD}'
                                   AND host_kind = 'vendor'
                                   AND NOT EXISTS (SELECT 1 FROM essential_locations n
                                     WHERE n.government_id = ?1 AND n.website_candidate_id = ?3
                                       AND n.category = ?2 AND n.verdict = 'confirmed'
                                       AND n.method <> '${RESEARCH_METHOD}'
                                       AND n.found_at > essential_locations.found_at)
                              THEN found_at END DESC,
                             score DESC, id LIMIT 1) loc ON 1
         CROSS JOIN (SELECT COUNT(DISTINCT publisher) publishers,
                            SUM(publisher = 'research') research
                     FROM essential_absences
                     WHERE government_id = ?1 AND website_candidate_id = ?3 AND category = ?2
                       AND publisher IN (${PUBLISHERS_SQL})) abs
         CROSS JOIN (SELECT COUNT(*) n FROM essential_locations
                     WHERE government_id = ?1 AND website_candidate_id = ?3 AND category = ?2
                       AND verdict IN (${LIVE_SQL})) live
         CROSS JOIN (SELECT COUNT(*) n FROM essential_absences
                     WHERE government_id = ?1 AND website_candidate_id = ?3 AND category = ?2
                       AND publisher = '${STANDARD_CHECK_PUBLISHER}') std
         WHERE 1 -- (an INSERT … SELECT upsert needs a WHERE before ON CONFLICT)
         ON CONFLICT (government_id, category) DO UPDATE SET
           website_candidate_id = excluded.website_candidate_id, status = excluded.status,
           location_id = excluded.location_id, updated_at = excluded.updated_at`,
      )
      .bind(governmentId, category, candidateId, at),
  );
}

export interface EssentialsQueueItem {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  population: number | null;
  website_url: string;
  website_candidate_id: number;
}

export const MAX_ESSENTIALS_QUEUE = 200;
/** Crawls of one website that ended partial or unreachable before the site is left alone. */
export const MAX_CRAWL_TRIES = 3;

const FIRST_CRAWL_CLAUSE = `NOT EXISTS (SELECT 1 FROM essential_crawls c
  WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id)`;
// A crawl that ended partial or unreachable said little (no absences were recorded): crawl again
// while every earlier crawl of this website was like that and the tries are not used up. A wall
// (blocked_waf, blocked_robots) or an ok crawl is an answer and is never retried.
const RETRY_CLAUSE = `EXISTS (SELECT 1 FROM essential_crawls c
    WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id)
  AND NOT EXISTS (SELECT 1 FROM essential_crawls c
    WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id
      AND c.site_access NOT IN ('partial', 'unreachable'))
  AND (SELECT COUNT(*) FROM essential_crawls c
    WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id) < ${MAX_CRAWL_TRIES}`;

export const ESSENTIALS_RECRAWL_FLOW = "essentials_recrawl";
/** flow_runs.status of ESSENTIALS_RECRAWL_FLOW, one row per government in a request. */
export const RECRAWL_STATUSES = [
  "requested",
  "already_requested",
  "not_crawled",
  "no_website",
] as const;
export type RecrawlStatus = (typeof RECRAWL_STATUSES)[number];
export const MAX_RECRAWL_GOVERNMENTS = 200;

// An admin asked for this website to be crawled again (requestRecrawl: the crawl scope or the
// crawler changed after it was read). Served until a crawl after the request reads the site
// (anything but partial/unreachable), at most MAX_CRAWL_TRIES crawls after it. `after_crawl_id`
// is the website's latest crawl when the request was made.
const OPEN_RECRAWL_CLAUSE = `EXISTS (SELECT 1 FROM flow_runs f
  WHERE f.flow = '${ESSENTIALS_RECRAWL_FLOW}' AND f.subject_id = g.id AND f.status = 'requested'
    AND json_extract(f.detail, '$.website_candidate_id') = w.candidate_id
    AND NOT EXISTS (SELECT 1 FROM essential_crawls c
      WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id
        AND c.id > json_extract(f.detail, '$.after_crawl_id')
        AND c.site_access NOT IN ('partial', 'unreachable'))
    AND (SELECT COUNT(*) FROM essential_crawls c
      WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id
        AND c.id > json_extract(f.detail, '$.after_crawl_id')) < ${MAX_CRAWL_TRIES})`;

type RecrawlParse =
  | { ok: true; reason: string; governmentIds: string[] }
  | { ok: false; error: string };

/** Validates POST /admin/essentials/recrawl: {reason, government_ids}. */
export function parseRecrawl(body: unknown): RecrawlParse {
  if (!isObj(body)) return { ok: false, error: "body must be an object" };
  const reason = body["reason"];
  const ids = body["government_ids"];
  if (typeof reason !== "string" || !/^[a-z0-9][a-z0-9_:.-]{0,79}$/.test(reason))
    return { ok: false, error: "reason (short slug) is required" };
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_RECRAWL_GOVERNMENTS ||
    !ids.every((i) => typeof i === "string" && i !== "" && i.length <= 32)
  )
    return {
      ok: false,
      error: `government_ids must be 1–${MAX_RECRAWL_GOVERNMENTS} government id strings`,
    };
  return { ok: true, reason, governmentIds: [...new Set(ids as string[])] };
}

export type RecrawlSummary = Record<RecrawlStatus, number> & { superseded_absences: number };

/**
 * Puts already-crawled websites back in the crawl queue (`essentialsQueue({recrawl: true})`),
 * e.g. after a crawl-scope fix: a site read under the wrong scope recorded absences for pages it
 * was never allowed to look at. Those `crawl` absences are withdrawn here, not deleted: each is
 * renamed SUPERSEDED_CRAWL_PUBLISHER (with why in its note) and stops counting, so until the new
 * crawl reports, a category only that crawl spoke for is `unresolved`, it leaves the research and
 * county-elections queues, and a research "none" cannot pair with it into confirmed_none. The
 * re-crawl records its own absences and guesses as any crawl does (a URL proposed before is not
 * proposed twice). Every government is logged (flow ESSENTIALS_RECRAWL_FLOW, RECRAWL_STATUSES);
 * re-sending the same ids while their re-crawl is still open changes nothing.
 */
export async function requestRecrawl(
  db: D1Database,
  governmentIds: readonly string[],
  reason: string,
  now: () => Date = () => new Date(),
): Promise<RecrawlSummary> {
  const out: RecrawlSummary = {
    requested: 0,
    already_requested: 0,
    not_crawled: 0,
    no_website: 0,
    superseded_absences: 0,
  };
  for (const id of governmentIds) {
    // Layer 1, read only: the website lane A currently stands behind.
    const site = await db
      .prepare(
        `SELECT w.candidate_id AS cid,
                (SELECT MAX(c.id) FROM essential_crawls c
                 WHERE c.government_id = g.id AND c.website_candidate_id = w.candidate_id) AS last_crawl,
                ${OPEN_RECRAWL_CLAUSE} AS open_request
         FROM governments g JOIN government_websites w ON w.government_id = g.id
         WHERE g.id = ? AND g.is_active = 1 AND w.status = 'found'
           AND w.website_url IS NOT NULL AND w.candidate_id IS NOT NULL`,
      )
      .bind(id)
      .first<{ cid: number; last_crawl: number | null; open_request: number }>();
    let status: RecrawlStatus;
    let superseded = 0;
    if (!site) status = "no_website";
    else if (site.last_crawl === null)
      status = "not_crawled"; // the first-crawl queue has it
    else if (site.open_request === 1) status = "already_requested";
    else {
      const at = now().toISOString();
      const { results } = await db
        .prepare(
          `UPDATE essential_absences
           SET publisher = '${SUPERSEDED_CRAWL_PUBLISHER}:' || id,
               note = COALESCE(note || ' ', '') || ?1
           WHERE government_id = ?2 AND website_candidate_id = ?3 AND publisher = 'crawl'
           RETURNING id`,
        )
        .bind(`[superseded ${at}: recrawl ${reason}]`, id, site.cid)
        .all<{ id: number }>();
      superseded = results.length;
      await refreshEssentials(db, id, site.cid, at);
      status = "requested";
    }
    out[status]++;
    out.superseded_absences += superseded;
    await recordFlowRun(db, {
      flow: ESSENTIALS_RECRAWL_FLOW,
      subjectId: id,
      status,
      method: reason,
      detail: site
        ? {
            website_candidate_id: site.cid,
            after_crawl_id: site.last_crawl,
            superseded_absences: superseded,
          }
        : null,
    });
  }
  return out;
}

export const ESSENTIALS_STALE_FLOW = "essentials_stale";
/** flow_runs.status of ESSENTIALS_STALE_FLOW, one row per government a sweep changed. */
export const STALE_FLOW_STATUSES = ["stale", "restored"] as const;
export type StaleFlowStatus = (typeof STALE_FLOW_STATUSES)[number];
export const MAX_STALE_GOVERNMENTS = 200;

// The government's current website, as lane A stands behind it (layer 1, read only). A row keyed
// to any other candidate — or a government with no found website — is stale.
const CURRENT_SITE_SQL = `EXISTS (SELECT 1 FROM government_websites w
  WHERE w.government_id = e.government_id AND w.status = 'found'
    AND w.candidate_id = e.website_candidate_id)`;

type StaleSweepParse = { ok: true; reason: string; limit: number } | { ok: false; error: string };

/** Validates POST /admin/essentials/stale: {reason, limit?}. */
export function parseStaleSweep(body: unknown): StaleSweepParse {
  if (!isObj(body)) return { ok: false, error: "body must be an object" };
  const reason = body["reason"];
  const limit = body["limit"] ?? MAX_STALE_GOVERNMENTS;
  if (typeof reason !== "string" || !/^[a-z0-9][a-z0-9_:.-]{0,79}$/.test(reason))
    return { ok: false, error: "reason (short slug) is required" };
  if (
    !Number.isInteger(limit) ||
    (limit as number) < 1 ||
    (limit as number) > MAX_STALE_GOVERNMENTS
  )
    return { ok: false, error: `limit must be an integer 1–${MAX_STALE_GOVERNMENTS}` };
  return { ok: true, reason, limit: limit as number };
}

export interface StaleSweepSummary {
  /** Governments whose rows were marked stale in this call. */
  stale_governments: number;
  stale_cells: number;
  /** Of those cells, how many said `found` (the coverage the old website had claimed). */
  stale_found: number;
  /** Governments whose current website has evidence on record but rows that are not its answer: re-derived. */
  restored_governments: number;
  /** A page was full: call again until false. */
  more: boolean;
}

/**
 * Keeps government_essentials honest when lane A withdraws or replaces a website. Every row is
 * keyed to (government, website_candidate_id); a row whose candidate is no longer the
 * government's current found website is set `stale` — never deleted, never re-keyed: its
 * candidate and location stay as provenance, and the statuses it held are logged. Readers
 * already join on the current candidate, so this changes no count; it makes the table itself say
 * what counts. A replaced website never read before is crawled by the first-crawl queue (keyed
 * on the new candidate), whose refreshEssentials overwrites the stale rows. A current website
 * that already has evidence on record (lane A put it back, or switched back to it) is re-derived
 * here, since no queue serves it again. Logged per (government, old candidate) and per restored
 * government (flow ESSENTIALS_STALE_FLOW, STALE_FLOW_STATUSES). Paged: at most `limit` of each
 * kind per call; idempotent. Lane B writes only its own table here; layer 1 is read.
 */
export async function supersedeStaleEssentials(
  db: D1Database,
  opts: { reason: string; limit?: number },
  now: () => Date = () => new Date(),
): Promise<StaleSweepSummary> {
  const limit = Math.min(Math.max(opts.limit ?? MAX_STALE_GOVERNMENTS, 1), MAX_STALE_GOVERNMENTS);
  const out: StaleSweepSummary = {
    stale_governments: 0,
    stale_cells: 0,
    stale_found: 0,
    restored_governments: 0,
    more: false,
  };
  const { results: stale } = await db
    .prepare(
      `SELECT e.government_id gid, e.website_candidate_id cid,
              json_group_object(e.category, e.status) previous,
              (SELECT w.status FROM government_websites w
               WHERE w.government_id = e.government_id) website_status,
              (SELECT w.candidate_id FROM government_websites w
               WHERE w.government_id = e.government_id AND w.status = 'found') current_cid
       FROM government_essentials e
       WHERE e.status <> 'stale' AND NOT ${CURRENT_SITE_SQL}
       GROUP BY e.government_id, e.website_candidate_id
       ORDER BY e.government_id, e.website_candidate_id
       LIMIT ?1`,
    )
    .bind(limit)
    .all<{
      gid: string;
      cid: number;
      previous: string;
      website_status: string | null;
      current_cid: number | null;
    }>();
  const staleGovs = new Set<string>();
  for (const g of stale) {
    const at = now().toISOString();
    // The guard is repeated: a website lane A put back since the read is left to re-derive.
    const { results: changed } = await db
      .prepare(
        `UPDATE government_essentials AS e SET status = 'stale', updated_at = ?1
         WHERE e.government_id = ?2 AND e.website_candidate_id = ?3 AND e.status <> 'stale'
           AND NOT ${CURRENT_SITE_SQL}
         RETURNING category`,
      )
      .bind(at, g.gid, g.cid)
      .all<{ category: string }>();
    if (changed.length === 0) continue;
    const previous = JSON.parse(g.previous) as Record<string, string>;
    const touched = new Set(changed.map((r) => r.category));
    const was = Object.fromEntries(Object.entries(previous).filter(([c]) => touched.has(c)));
    const found = Object.values(was).filter((v) => v === "found").length;
    staleGovs.add(g.gid);
    out.stale_cells += changed.length;
    out.stale_found += found;
    await recordFlowRun(db, {
      flow: ESSENTIALS_STALE_FLOW,
      subjectId: g.gid,
      status: "stale" satisfies StaleFlowStatus,
      method: opts.reason,
      detail: {
        website_candidate_id: g.cid,
        current_candidate_id: g.current_cid,
        website_status: g.website_status,
        cells: changed.length,
        found,
        previous: was,
      },
    });
  }
  // Restore: the current website has layer-2 evidence of its own (a crawl, a location or an
  // absence) but some row is not its answer — stale, or keyed to another candidate. That is a
  // website lane A put back, or switched back to after another one was crawled: the first-crawl
  // queue never serves it again (it was crawled), so it is re-derived here from what is on record.
  const { results: restored } = await db
    .prepare(
      `SELECT w.government_id gid, w.candidate_id cid
       FROM government_websites w
       WHERE w.status = 'found' AND w.candidate_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM government_essentials e
                     WHERE e.government_id = w.government_id
                       AND (e.status = 'stale' OR e.website_candidate_id <> w.candidate_id))
         AND (EXISTS (SELECT 1 FROM essential_crawls c
                      WHERE c.government_id = w.government_id
                        AND c.website_candidate_id = w.candidate_id)
              OR EXISTS (SELECT 1 FROM essential_locations l
                         WHERE l.government_id = w.government_id
                           AND l.website_candidate_id = w.candidate_id)
              OR EXISTS (SELECT 1 FROM essential_absences a
                         WHERE a.government_id = w.government_id
                           AND a.website_candidate_id = w.candidate_id))
       ORDER BY w.government_id
       LIMIT ?1`,
    )
    .bind(limit)
    .all<{ gid: string; cid: number }>();
  for (const g of restored) {
    await refreshEssentials(db, g.gid, g.cid, now().toISOString());
    out.restored_governments++;
    await recordFlowRun(db, {
      flow: ESSENTIALS_STALE_FLOW,
      subjectId: g.gid,
      status: "restored" satisfies StaleFlowStatus,
      method: opts.reason,
      detail: { website_candidate_id: g.cid },
    });
  }
  out.stale_governments = staleGovs.size;
  out.more = stale.length === limit || restored.length === limit;
  return out;
}

/**
 * Governments whose current website has not been crawled yet, most populous first (the
 * milestones count population too), optionally one state at a time. Paged by offset.
 */
export async function essentialsQueue(
  db: D1Database,
  opts: {
    limit?: number;
    offset?: number;
    state?: string | null;
    /** A random sample instead of the most populous (validation samples, spot-checks). */
    random?: boolean;
    /**
     * Instead of first crawls, the sites whose crawls of the current website were all
     * partial or unreachable (a slow host, a busy proxy), at most MAX_CRAWL_TRIES times.
     */
    retryPartial?: boolean;
    /** Instead of first crawls, the websites an admin asked to crawl again (requestRecrawl). */
    recrawl?: boolean;
  } = {},
): Promise<EssentialsQueueItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), MAX_ESSENTIALS_QUEUE);
  const offset = Math.max(opts.offset ?? 0, 0);
  const query = db.prepare(
    `SELECT g.id, g.name, g.gov_type, g.state, g.population, w.website_url,
              w.candidate_id AS website_candidate_id
       FROM governments g JOIN government_websites w ON w.government_id = g.id
       WHERE g.is_active = 1 AND w.status = 'found' AND w.website_url IS NOT NULL
         AND w.candidate_id IS NOT NULL AND (?1 IS NULL OR g.state = ?1)
         AND ${
           opts.recrawl === true
             ? OPEN_RECRAWL_CLAUSE
             : opts.retryPartial === true
               ? RETRY_CLAUSE
               : FIRST_CRAWL_CLAUSE
         }
       ORDER BY ${opts.random === true ? "random()" : "g.population DESC, g.id"}
       LIMIT ?2 OFFSET ?3`,
  );
  // Without the sites that refused us (site-refusals.ts), page by page: an empty answer means
  // nothing is left. A random order starts over on each page, so a government comes once.
  const out = new Map<string, EssentialsQueueItem>();
  const open = refusalFilter(db);
  const page = Math.max(limit, QUEUE_PAGE);
  for (let at = offset; out.size < limit; at += page) {
    const { results } = await query.bind(opts.state ?? null, page, at).all<EssentialsQueueItem>();
    const rows = await open(
      results,
      (r) => r.id,
      (r) => [r.website_url],
    );
    for (const r of rows) if (out.size < limit) out.set(r.id, r);
    if (results.length < page) break;
  }
  return [...out.values()];
}
