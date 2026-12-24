/**
 * Lane B, layer 2: the standard check (lane 2b of the ODW parallel plan, approved 2026-12-09).
 * A fixed, published, no-AI check of each (government, category) pair that detection left
 * `unresolved` or `none_found`, so every pair ends in one of three answers, as in the directory
 * (Desk ruling `directory-not-found`):
 *
 * - **found**: a confirmed location (unchanged: what the check proposes, verification judges);
 * - **confirmed_none**: a source says there is none (unchanged: research plus the crawl);
 * - **not_found**: the standard check below ran in full and found no page. A dated finding with
 *   each step's result, never a proof of absence.
 *
 * The check, the same for every website (STANDARD_CHECK_STEPS, in this order, stopping per
 * category at the first find):
 * 1. `vendor_links`: the homepage's links that a known vendor fingerprint (VENDOR_FINGERPRINTS)
 *    or a CMS module path (MODULE_PATHS) names for the category;
 * 2. `sitemap`: up to MAX_STANDARD_SITEMAP_FILES sitemap files (robots-listed, else
 *    /sitemap.xml), their URLs read by the sitemap detector;
 * 3. `common_paths`: the fixed STANDARD_CHECK_PATHS of the category on the website's own host.
 *
 * The fetching is done by `scripts/essentials-standard-check.mjs` with the lane B etiquette
 * (robots.txt, our User-Agent, ≥ 2 s per host, walls never worked around); this module holds the
 * rules both sides share (the paths, how a fetched path is judged, when a check is complete), the
 * queue, and the recording: the report is stored raw in R2 + source_snapshots
 * (`.claude/rules/sources.md`); a find becomes a `pending` location (source_ref
 * `standard_check:snapshot:<id>`) for verification (rejected, it reopens the pair, and the next
 * check passes over it to the next hit or step); a complete check with no new find becomes a
 * `standard_check` absence carrying the steps' results; every pair gets one flow_runs row.
 *
 * `standard_check` is not an ABSENCE_PUBLISHER: it never pairs with research into
 * `confirmed_none`, and research can still turn a `not_found` pair into one.
 *
 * Layer rule (user, 2026-10-14): writes only essential_locations, essential_absences,
 * government_essentials, plus the shared source_snapshots and flow_runs; reads layer 1.
 * @module
 */
import { ESSENTIALS_STANDARD_FLOW } from "./flow-names.js";
import { QUEUE_PAGE, refusalFilter } from "./site-refusals.js";
import {
  CATEGORY_RULES,
  DETECT_METHODS,
  ESSENTIAL_CATEGORIES,
  METHOD_SCORE,
  linkPenalty,
} from "./essentials-detect.js";
import type { DetectMethod } from "./essentials-detect.js";
import {
  LIVE_LOCATION_VERDICTS,
  STANDARD_CHECK_PUBLISHER,
  crawlScope,
  inScope,
  landedScope,
  refreshEssentialsStatements,
} from "./essentials-crawl.js";
import type { CrawlScope, CrawledPage } from "./essentials-crawl.js";
import { researchHostKind } from "./essentials-research.js";
import { isHomepageEcho, pageFeatures } from "./page-features.js";
import { refusedUrl } from "./refused-urls.js";
import { sha256Hex } from "./sources.js";
import type { VendorCategory } from "./vendors.js";

export { ESSENTIALS_STANDARD_FLOW };
/** source_snapshots.source of a stored report file. */
export const ESSENTIALS_STANDARD_SNAPSHOT_SOURCE = "essentials_standard_check";
export { STANDARD_CHECK_PUBLISHER };
/** Bump with any change to the paths, the steps or the rules below; recorded on every row. */
export const STANDARD_CHECK_VERSION = "standard-v1";

/** The steps, in the order they run. */
export const STANDARD_CHECK_STEPS = ["vendor_links", "sitemap", "common_paths"] as const;
export type StandardCheckStep = (typeof STANDARD_CHECK_STEPS)[number];

/**
 * The fixed addresses tried on the website's own host (under its prefix), per category, in
 * order. Short on purpose: each is one polite request. Published with the method.
 */
export const STANDARD_CHECK_PATHS: Record<VendorCategory, readonly string[]> = {
  meetings: ["agendas", "minutes", "meetings"],
  budget_finance: ["budget", "finance", "transparency"],
  ordinances_code: ["code", "ordinances"],
  elections: ["elections"],
  permits_licensing: ["permits"],
  public_records: ["records", "foia"],
  notices_news: ["notices"],
};

/** Sitemap files one check reads at most (the crawl reads 4). */
export const MAX_STANDARD_SITEMAP_FILES = 6;
/** A sitemap hit below this is an item (a PDF, a post), not the category's page (redetect's floor). */
export const MIN_STANDARD_SCORE = 0.45;
/**
 * Reports per request. A file's writes go in one D1 batch (one transaction): 10 reports × 7
 * categories is at most 70 location or absence writes, 70 status refreshes and 70 flow runs,
 * well inside D1's 1,000 queries per Worker invocation.
 */
export const MAX_STANDARD_REPORTS = 10;
/** Governments per queue page. */
export const MAX_STANDARD_QUEUE = 200;
/**
 * Checks of one pair that ended unreachable, incomplete or landed on another host before it is
 * left alone (a redirect elsewhere may be a passing outage page, so it is tried again too).
 */
export const MAX_STANDARD_TRIES = 3;
/**
 * Finds one pair may propose before it is left alone: each rejected find reopens the pair and the
 * next check moves past it by one URL, so a site with many weak hits (a sitemap of yearly meeting
 * pages) would otherwise cost a full check and a verification round per hit. Same cap as the
 * crawl's MAX_CRAWL_PROPOSALS. A pair left alone this way keeps its status: never not_found.
 */
export const MAX_STANDARD_PROPOSALS = 3;

/** What one check could do with a site (the report's `outcome`). */
export const STANDARD_SITE_OUTCOMES = [
  "checked", // robots.txt and the homepage were read: categories carry their steps
  "blocked_waf", // a bot wall answered robots.txt or the homepage: nothing was asked further
  "blocked_robots", // robots.txt disallows the homepage, or asks a delay over 30 s
  "unreachable", // no answer, or the homepage did not answer 200
  "page_scope", // the website is one page on another government's site: it has no own host
  // The homepage lands on another host (not a vendor origin): the website on record may be out of
  // date, which is lane A's to fix. The paths would be asked of the wrong host: nothing is asked.
  // Counted as a try (a passing redirect to an outage page must not end the pair).
  "landed_off_host",
] as const;
export type StandardSiteOutcome = (typeof STANDARD_SITE_OUTCOMES)[number];

/** How one fetched common path was judged (standardPathResult). */
export const STANDARD_PATH_RESULTS = [
  "page", // a real page that names the category: the find
  "no_page", // any answer but 200 (404, 410, 500, a redirect loop's last status...)
  "echo", // the homepage again (a redirect home, or the same page served)
  "off_site", // it landed outside the website's scope
  "empty", // a script shell with nothing to read
  "not_category", // a real page whose address and title do not name the category
  "refused", // a sign-in page or an address with a token (refusedUrl): never recorded
  "robots", // robots.txt disallows it: not fetched
  "rejected_before", // a page verification already rejected for this pair
  "no_answer", // timeout, reset, DNS: the step did not run, the check is incomplete
  "wall", // a bot wall came down: the check stops, incomplete
] as const;
export type StandardPathResult = (typeof STANDARD_PATH_RESULTS)[number];
/** Path results that are an answer: a check whose paths all ended so is complete. */
const ANSWERED_PATH: ReadonlySet<string> = new Set<StandardPathResult>([
  "page",
  "no_page",
  "echo",
  "off_site",
  "empty",
  "not_category",
  "refused",
  "robots",
  "rejected_before",
]);

/** How the sitemap step ended. */
export const STANDARD_SITEMAP_RESULTS = [
  "ran", // at least one file was read
  "none", // no sitemap: every file asked for answered something other than a sitemap
  "robots", // robots.txt disallows the sitemap
  "skipped", // the category was found by an earlier step
  "no_answer", // a sitemap fetch got no answer: incomplete
  "wall", // incomplete
] as const;
const ANSWERED_SITEMAP: ReadonlySet<string> = new Set(["ran", "none", "robots", "skipped"]);

/** Every status an essentials_standard_check flow run can carry (one row per pair). */
export const STANDARD_CHECK_STATUSES = [
  "proposed", // a find, recorded as a pending location for verification
  "not_found", // a complete check found nothing: a standard_check absence was recorded
  "incomplete", // a step got no answer or ran out of time, or a find was a URL already judged:
  // nothing recorded, tried again
  "duplicate", // this pair was already checked on this website: nothing new
  "live_location", // a location for the pair awaits verification: checked after it
  "blocked_waf", // a wall (site or mid-check): nothing recorded, never retried
  "blocked_robots",
  "unreachable", // nothing recorded, tried again up to MAX_STANDARD_TRIES
  "page_scope", // a page on another government's site: nothing recorded
  "landed_off_host", // the homepage lands on another host: nothing recorded, a try; for lane A
  "already_answered", // the pair was settled (found, confirmed_none) since the queue was read
  "stale", // the website changed since the queue was read: not recorded
  "unknown_government", // no active government with that id: not recorded
] as const;
export type StandardCheckStatus = (typeof STANDARD_CHECK_STATUSES)[number];

// ---------------------------------------------------------------------------------------------
// The rules shared with the script

/** The STANDARD_CHECK_PATHS addresses of a category on the landed site (none for a page scope). */
export function standardPathUrls(
  websiteUrl: string,
  landingUrl: string,
  category: VendorCategory,
): string[] {
  const scope = landedScope(websiteUrl, landingUrl);
  if (!scope || scope.kind !== "site") return [];
  let landed: URL;
  try {
    landed = new URL(landingUrl);
  } catch {
    return [];
  }
  if (bareHost(landed.hostname) !== scope.host) return [];
  return STANDARD_CHECK_PATHS[category].map(
    (p) => `${landed.protocol}//${landed.host}${scope.prefix}${p}`,
  );
}

/** A find of the check: what becomes a pending location. */
export interface StandardFind {
  url: string;
  method: DetectMethod;
  score: number;
  vendor: string | null;
  label: string | null;
  /** The page whose link named it, "sitemap", or the path page itself. */
  foundOn: string;
  step: StandardCheckStep;
}

/**
 * Judges one fetched common path: a page that answered 200 inside the website's scope, is not
 * the homepage again, has text, and names the category in its address or its title / first
 * heading is the find. `page` is null when the request got no answer (no_answer).
 */
export function standardPathResult(
  category: VendorCategory,
  scope: CrawlScope,
  home: CrawledPage,
  page: CrawledPage | null,
): { result: StandardPathResult; find: StandardFind | null } {
  if (page === null) return { result: "no_answer", find: null };
  if (page.status !== 200) return { result: "no_page", find: null };
  if (refusedUrl(page.finalUrl) !== null || refusedUrl(page.url) !== null)
    return { result: "refused", find: null };
  let landed: URL;
  try {
    landed = new URL(page.finalUrl);
  } catch {
    return { result: "off_site", find: null };
  }
  if (bareHost(landed.hostname) !== scope.host || !inScope(scope, page.finalUrl))
    return { result: "off_site", find: null };
  if (isHomepageEcho(page, home)) return { result: "echo", find: null };
  const f = pageFeatures(page.body);
  if (f.text === "" || f.text === f.title) return { result: "empty", find: null };
  const rule = CATEGORY_RULES[category];
  const path = safeDecode(landed.pathname).toLowerCase();
  const named = `${f.title} ${f.headings[0] ?? ""}`;
  const byPath = rule.path.test(path) && rule.exclude?.test(path) !== true;
  const byTitle = rule.strong.test(named) && rule.exclude?.test(named) !== true;
  if (!byPath && !byTitle) return { result: "not_category", find: null };
  const url = `${landed.origin}${landed.pathname}${landed.search}`;
  return {
    result: "page",
    find: {
      url,
      method: "url_path",
      score: METHOD_SCORE.url_path - linkPenalty(category, url, "", scope.host),
      vendor: null,
      label: f.title.slice(0, 120) || null,
      foundOn: page.url,
      step: "common_paths",
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The report

export interface StandardPathStep {
  url: string;
  /** HTTP status, null when not fetched (robots) or no answer. */
  http: number | null;
  result: StandardPathResult;
}

export interface StandardCategoryReport {
  category: VendorCategory;
  find: StandardFind | null;
  steps: {
    vendor_links: { status: "ran"; links: number };
    sitemap: {
      status: (typeof STANDARD_SITEMAP_RESULTS)[number];
      files: number;
      urls: number;
    };
    common_paths: { status: "ran" | "skipped"; paths: StandardPathStep[] };
  };
}

export interface StandardSiteReport {
  governmentId: string;
  candidateId: number;
  checkedAt: string;
  outcome: StandardSiteOutcome;
  categories: StandardCategoryReport[];
}

export interface StandardCheckInput {
  version: string;
  /** Where the check ran (container, a session link). */
  via: string;
  reports: StandardSiteReport[];
}

/**
 * Whether a category's check ran in full, so "nothing found" is an answer: the vendor step ran,
 * the sitemap step ended with an answer, and every fixed path of the category was asked (in the
 * published order) and answered. Anything else (a no-answer, a wall, the time running out, a
 * script that tried other paths) is incomplete and records nothing.
 */
export function standardCheckComplete(
  c: StandardCategoryReport,
  websiteUrl: string,
  landingUrl: string,
): boolean {
  if (c.find !== null) return true;
  if (c.steps.vendor_links.status !== "ran") return false;
  if (!ANSWERED_SITEMAP.has(c.steps.sitemap.status) || c.steps.sitemap.status === "skipped")
    return false;
  if (c.steps.common_paths.status !== "ran") return false;
  const expected = new Set(STANDARD_CHECK_PATHS[c.category].map((p) => `/${p}`.toLowerCase()));
  const asked = c.steps.common_paths.paths;
  if (asked.length !== expected.size) return false;
  const fromLanding = new Set(
    [
      ...standardPathUrls(websiteUrl, landingUrl, c.category),
      ...standardPathUrls(websiteUrl, websiteUrl, c.category),
    ].map((u) => u.toLowerCase()),
  );
  return asked.every(
    (p) =>
      ANSWERED_PATH.has(p.result) &&
      p.result !== "page" &&
      (fromLanding.has(p.url.toLowerCase()) || endsWithExpected(p.url, expected)),
  );
}

/** A path asked on another landing of the same site (http/https, www): its last segment counts. */
function endsWithExpected(url: string, expected: ReadonlySet<string>): boolean {
  try {
    const u = new URL(url);
    const last = `/${u.pathname.split("/").filter(Boolean).pop() ?? ""}`.toLowerCase();
    return expected.has(last);
  } catch {
    return false;
  }
}

/** The absence note: the version, the date and each step's result, short enough for the column. */
export function standardCheckNote(c: StandardCategoryReport, checkedAt: string): string {
  const s = c.steps;
  const paths = s.common_paths.paths
    .map((p) => {
      let path = p.url;
      try {
        path = new URL(p.url).pathname;
      } catch {
        // keep the url as sent
      }
      return `${path} ${p.result === "no_page" && p.http !== null ? String(p.http) : p.result}`;
    })
    .join(", ");
  return [
    `${STANDARD_CHECK_VERSION} ${checkedAt.slice(0, 10)}`,
    `vendor links: none of ${s.vendor_links.links} homepage links`,
    `sitemap: ${s.sitemap.status}${s.sitemap.status === "ran" ? ` (${s.sitemap.files} files, ${s.sitemap.urls} urls)` : ""}`,
    `paths: ${paths}`,
  ]
    .join("; ")
    .slice(0, 500);
}

type Parsed = { ok: true; value: StandardCheckInput } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isHttpUrl = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 2_000 && /^https?:\/\/[^\s]+$/i.test(v);
const isGovId = (v: unknown): v is string => typeof v === "string" && /^[0-9A-Za-z]{1,20}$/.test(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null;

function parseFind(raw: unknown, where: string): StandardFind | null | string {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw)) return `${where}: find must be an object or null`;
  if (!isHttpUrl(raw["url"])) return `${where}: find.url must be an http(s) URL`;
  if (refusedUrl(raw["url"]) !== null) return `${where}: find.url is a refused address`;
  if (!oneOf(DETECT_METHODS, raw["method"])) return `${where}: find.method is unknown`;
  if (!oneOf(STANDARD_CHECK_STEPS, raw["step"])) return `${where}: find.step is unknown`;
  const score =
    typeof raw["score"] === "number" && Number.isFinite(raw["score"]) ? raw["score"] : 0;
  return {
    url: raw["url"],
    method: raw["method"],
    score: Math.round(score * 1000) / 1000,
    vendor: str(raw["vendor"], 80),
    label: str(raw["label"], 120),
    foundOn: str(raw["found_on"], 2_000) ?? raw["url"],
    step: raw["step"],
  };
}

function parseCategory(raw: unknown, where: string): StandardCategoryReport | string {
  if (!isObject(raw) || !oneOf(ESSENTIAL_CATEGORIES, raw["category"]))
    return `${where}: category must be one of ${ESSENTIAL_CATEGORIES.join(", ")}`;
  const find = parseFind(raw["find"], where);
  if (typeof find === "string") return find;
  const steps = raw["steps"];
  if (!isObject(steps)) return `${where}: steps are required`;
  const vendor = steps["vendor_links"];
  const sitemap = steps["sitemap"];
  const paths = steps["common_paths"];
  if (!isObject(vendor) || vendor["status"] !== "ran" || count(vendor["links"]) === null)
    return `${where}: steps.vendor_links must be {status: "ran", links}`;
  if (
    !isObject(sitemap) ||
    !oneOf(STANDARD_SITEMAP_RESULTS, sitemap["status"]) ||
    count(sitemap["files"]) === null ||
    count(sitemap["urls"]) === null
  )
    return `${where}: steps.sitemap must be {status, files, urls}`;
  if (!isObject(paths) || !oneOf(["ran", "skipped"] as const, paths["status"]))
    return `${where}: steps.common_paths must be {status, paths}`;
  const list = Array.isArray(paths["paths"]) ? paths["paths"] : [];
  if (list.length > 10) return `${where}: at most 10 paths`;
  const asked: StandardPathStep[] = [];
  for (const p of list) {
    if (!isObject(p) || !isHttpUrl(p["url"]) || !oneOf(STANDARD_PATH_RESULTS, p["result"]))
      return `${where}: each path must be {url, http, result}`;
    // Never keep an address carrying an email or a token (it would be stored raw).
    if (refusedUrl(p["url"]) !== null) return `${where}: a path is a refused address`;
    asked.push({ url: p["url"], http: count(p["http"]), result: p["result"] });
  }
  return {
    category: raw["category"],
    find,
    steps: {
      vendor_links: { status: "ran", links: count(vendor["links"]) ?? 0 },
      sitemap: {
        status: sitemap["status"],
        files: count(sitemap["files"]) ?? 0,
        urls: count(sitemap["urls"]) ?? 0,
      },
      common_paths: { status: paths["status"], paths: asked },
    },
  };
}

/** Validates a POST /admin/essentials/standard-check body. */
export function parseStandardChecks(body: unknown): Parsed {
  if (!isObject(body)) return { ok: false, error: "body must be an object" };
  if (body["version"] !== STANDARD_CHECK_VERSION)
    return { ok: false, error: `version must be ${STANDARD_CHECK_VERSION}` };
  const via = str(body["via"], 200) ?? "container";
  const raw = body["reports"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STANDARD_REPORTS)
    return { ok: false, error: `reports must hold 1 to ${MAX_STANDARD_REPORTS} entries` };
  const reports: StandardSiteReport[] = [];
  const governments = new Set<string>();
  for (const [i, r] of raw.entries()) {
    const where = `reports[${i}]`;
    if (!isObject(r) || !isGovId(r["government_id"]))
      return { ok: false, error: `${where}: government_id is required` };
    // One check per government per file: two would be one site fetched twice in one run.
    if (governments.has(r["government_id"]))
      return { ok: false, error: `${where}: government ${r["government_id"]} is repeated` };
    governments.add(r["government_id"]);
    const cid = r["website_candidate_id"];
    if (typeof cid !== "number" || !Number.isInteger(cid) || cid <= 0)
      return { ok: false, error: `${where}: website_candidate_id is required` };
    const at = r["checked_at"];
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)))
      return { ok: false, error: `${where}: checked_at must be an ISO time` };
    if (!oneOf(STANDARD_SITE_OUTCOMES, r["outcome"]))
      return {
        ok: false,
        error: `${where}: outcome must be one of ${STANDARD_SITE_OUTCOMES.join(", ")}`,
      };
    const cats = Array.isArray(r["categories"]) ? r["categories"] : [];
    if (cats.length === 0 || cats.length > ESSENTIAL_CATEGORIES.length)
      return { ok: false, error: `${where}: categories must name 1 to 7 categories` };
    const categories: StandardCategoryReport[] = [];
    const seen = new Set<string>();
    for (const [j, c] of cats.entries()) {
      const where2 = `${where}.categories[${j}]`;
      if (r["outcome"] !== "checked") {
        // A site the check could not read: only the category names count.
        if (!isObject(c) || !oneOf(ESSENTIAL_CATEGORIES, c["category"]))
          return { ok: false, error: `${where2}: category is required` };
        if (seen.has(c["category"])) return { ok: false, error: `${where2}: repeated category` };
        seen.add(c["category"]);
        categories.push(emptyCategory(c["category"]));
        continue;
      }
      const parsed = parseCategory(c, where2);
      if (typeof parsed === "string") return { ok: false, error: parsed };
      if (seen.has(parsed.category)) return { ok: false, error: `${where2}: repeated category` };
      seen.add(parsed.category);
      categories.push(parsed);
    }
    reports.push({
      governmentId: r["government_id"],
      candidateId: cid,
      checkedAt: new Date(at).toISOString(),
      outcome: r["outcome"],
      categories,
    });
  }
  return { ok: true, value: { version: STANDARD_CHECK_VERSION, via, reports } };
}

function emptyCategory(category: VendorCategory): StandardCategoryReport {
  return {
    category,
    find: null,
    steps: {
      vendor_links: { status: "ran", links: 0 },
      sitemap: { status: "skipped", files: 0, urls: 0 },
      common_paths: { status: "skipped", paths: [] },
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The queue

export interface StandardQueueItem {
  id: string;
  name: string;
  state: string;
  population: number | null;
  website_url: string;
  website_candidate_id: number;
  /** Where the website's homepage lands (its candidate's final_url). */
  landing_url: string | null;
  categories: VendorCategory[];
  /** URLs verification already rejected for these pairs: never proposed again. */
  rejected: { category: VendorCategory; url: string }[];
  /** One page on another government's site: the check reports page_scope without fetching. */
  page_scope: boolean;
}

/** The government_essentials statuses the check is for. */
export const STANDARD_OPEN_STATUSES = ["unresolved", "none_found"] as const;

const LIVE_SQL = LIVE_LOCATION_VERDICTS.map((v) => `'${v}'`).join(", ");
const OPEN_SQL = STANDARD_OPEN_STATUSES.map((v) => `'${v}'`).join(", ");

/**
 * The pairs the check is for: the current found website's row says `unresolved` or `none_found`,
 * no location is live (pending or unreadable: those need verification first), no complete check
 * of the pair is on record for this website (no standard_check absence), the site's crawls and
 * checks met no wall, and the pair is not out of tries (MAX_STANDARD_TRIES) or finds
 * (MAX_STANDARD_PROPOSALS). A find verification
 * rejected reopens the pair: the next check passes over it (it is listed in `rejected`) and goes
 * on to the next step, so not_found always means every step ran.
 */
const PAIRS_SQL = `
SELECT e.government_id gid, e.category, e.website_candidate_id cid
FROM government_essentials e
JOIN government_websites w ON w.government_id = e.government_id
  AND w.candidate_id = e.website_candidate_id AND w.status = 'found'
JOIN governments g ON g.id = e.government_id AND g.is_active = 1
WHERE e.government_id > ?2 AND e.status IN (${OPEN_SQL})
  AND (?1 IS NULL OR g.state = ?1)
  AND NOT EXISTS (SELECT 1 FROM essential_locations l
                  WHERE l.government_id = e.government_id
                    AND l.website_candidate_id = e.website_candidate_id
                    AND l.category = e.category AND l.verdict IN (${LIVE_SQL}))
  AND NOT EXISTS (SELECT 1 FROM essential_absences a
                  WHERE a.government_id = e.government_id
                    AND a.website_candidate_id = e.website_candidate_id
                    AND a.category = e.category AND a.publisher = '${STANDARD_CHECK_PUBLISHER}')
  AND NOT EXISTS (SELECT 1 FROM essential_crawls c
                  WHERE c.government_id = e.government_id
                    AND c.website_candidate_id = e.website_candidate_id
                    AND c.site_access IN ('blocked_waf', 'blocked_robots'))
  AND NOT EXISTS (SELECT 1 FROM flow_runs f
                  WHERE f.flow = '${ESSENTIALS_STANDARD_FLOW}' AND f.subject_id = e.government_id
                    AND f.status IN ('blocked_waf', 'blocked_robots', 'page_scope')
                    AND json_extract(f.detail, '$.website_candidate_id') = e.website_candidate_id)
  AND NOT EXISTS (SELECT 1 FROM (
         SELECT SUM(f.status IN ('unreachable', 'incomplete', 'landed_off_host')) tries,
                SUM(f.status = 'proposed') proposals
         FROM flow_runs f
         WHERE f.flow = '${ESSENTIALS_STANDARD_FLOW}' AND f.subject_id = e.government_id
           AND json_extract(f.detail, '$.website_candidate_id') = e.website_candidate_id
           AND json_extract(f.detail, '$.category') = e.category) t
       WHERE t.tries >= ${MAX_STANDARD_TRIES} OR t.proposals >= ${MAX_STANDARD_PROPOSALS})`;

/**
 * The next governments to check, by government id after `after` (a resumable cursor: run it
 * again with the last id), each with its open categories. Shard by `state`.
 */
export async function standardCheckQueue(
  db: D1Database,
  opts: { state?: string | null; after?: string | null; limit?: number } = {},
): Promise<StandardQueueItem[]> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), MAX_STANDARD_QUEUE);
  const query = db.prepare(
    `WITH pairs AS (${PAIRS_SQL}),
       govs AS (SELECT DISTINCT gid FROM pairs ORDER BY gid LIMIT ?3)
       SELECT g.id, g.name, g.state, g.population, w.website_url,
              w.candidate_id AS website_candidate_id, c.final_url AS landing_url,
              (SELECT json_group_array(p.category) FROM pairs p WHERE p.gid = g.id) categories,
              (SELECT json_group_array(json_object('category', l.category, 'url', l.url))
               FROM essential_locations l
               WHERE l.government_id = g.id AND l.website_candidate_id = w.candidate_id
                 AND l.verdict = 'rejected'
                 AND l.category IN (SELECT p.category FROM pairs p WHERE p.gid = g.id)) rejected
       FROM govs JOIN governments g ON g.id = govs.gid
       JOIN government_websites w ON w.government_id = g.id
       LEFT JOIN website_candidates c ON c.id = w.candidate_id
       ORDER BY g.id`,
  );
  // "" sorts before every id: the cursor is always a range on the primary key.
  type Row = Omit<StandardQueueItem, "categories" | "rejected" | "page_scope"> & {
    categories: string | null;
    rejected: string | null;
  };
  // Without the sites that refused us (site-refusals.ts), page by page: empty means nothing is left.
  const rows: Row[] = [];
  const open = refusalFilter(db);
  const page = Math.max(limit, QUEUE_PAGE);
  for (let after = opts.after ?? ""; rows.length < limit; ) {
    const { results } = await query.bind(opts.state ?? null, after, page).all<Row>();
    const kept = await open(
      results,
      (r) => r.id,
      (r) => [r.website_url, r.landing_url],
    );
    for (const r of kept) if (rows.length < limit) rows.push(r);
    if (results.length < page) break;
    after = results[results.length - 1]!.id;
  }
  return rows.map((r) => ({
    ...r,
    categories: r.categories ? (JSON.parse(r.categories) as VendorCategory[]) : [],
    rejected: r.rejected ? (JSON.parse(r.rejected) as StandardQueueItem["rejected"]) : [],
    page_scope: crawlScope(r.website_url)?.kind === "page",
  }));
}

// ---------------------------------------------------------------------------------------------
// Recording

export interface StandardCheckResult {
  snapshotId: number;
  r2Key: string;
  /** True when this exact file was recorded before; nothing new was written. */
  duplicate: boolean;
  counts: Record<StandardCheckStatus, number>;
}

interface Current {
  id: string;
  website_url: string;
  candidate_id: number;
  landing_url: string | null;
}

/**
 * Records one report file. `raw` is the request body as received: it is what gets stored, byte
 * for byte, so the snapshot is exactly what the check sent. Every write of the file (locations,
 * absences, the derived statuses and the flow runs) goes in one batch, which D1 applies as one
 * transaction: a request that fails part-way wrote nothing, and the same file sent again records
 * it in full.
 */
export async function recordStandardChecks(
  db: D1Database,
  bucket: R2Bucket,
  input: StandardCheckInput,
  raw: string,
  now: Date = new Date(),
): Promise<StandardCheckResult> {
  const counts = Object.fromEntries(STANDARD_CHECK_STATUSES.map((s) => [s, 0])) as Record<
    StandardCheckStatus,
    number
  >;
  const bytes = new TextEncoder().encode(raw);
  const sha256 = await sha256Hex(bytes.buffer as ArrayBuffer);
  // A file is done once its flow runs are on record; they are written with everything else.
  const seen = await db
    .prepare(
      `SELECT s.id, s.r2_key,
              EXISTS (SELECT 1 FROM flow_runs f
                      WHERE f.flow = ? AND f.subject_id = ?
                        AND json_extract(f.detail, '$.snapshot_id') = s.id) done
       FROM source_snapshots s WHERE s.source = ? AND s.sha256 = ?`,
    )
    .bind(
      ESSENTIALS_STANDARD_FLOW,
      input.reports[0]!.governmentId,
      ESSENTIALS_STANDARD_SNAPSHOT_SOURCE,
      sha256,
    )
    .first<{ id: number; r2_key: string; done: number }>();
  if (seen?.done) return { snapshotId: seen.id, r2Key: seen.r2_key, duplicate: true, counts };

  const at = now.toISOString();
  const r2Key =
    seen?.r2_key ??
    `sources/${ESSENTIALS_STANDARD_SNAPSHOT_SOURCE}/${at.slice(0, 10)}/${sha256.slice(0, 16)}.json`;
  if (!seen)
    await bucket.put(r2Key, bytes, {
      httpMetadata: { contentType: "application/json" },
      customMetadata: { sourceUrl: input.via, sha256, fetchedAt: at },
    });
  const snap =
    seen ??
    (await db
      .prepare(
        `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, row_count, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .bind(
        ESSENTIALS_STANDARD_SNAPSHOT_SOURCE,
        input.via,
        r2Key,
        sha256,
        bytes.byteLength,
        at,
        input.reports.length,
        `essentials standard check (${STANDARD_CHECK_VERSION})`,
      )
      .first<{ id: number }>());
  const snapshotId = snap!.id;
  const ref = `${STANDARD_CHECK_PUBLISHER}:snapshot:${snapshotId}`;

  // Layer 1, read only: the website lane A stands behind now, for every government named; and
  // layer 2 as it stands: each pair's status, its live locations, every URL already proposed.
  const ids = [...new Set(input.reports.map((r) => r.governmentId))];
  const marks = ids.map(() => "?").join(",");
  const [knownRes, activeRes, statusRes, locRes, checkedRes] = await db.batch([
    db
      .prepare(
        `SELECT g.id, w.website_url, w.candidate_id, c.final_url AS landing_url
         FROM governments g JOIN government_websites w ON w.government_id = g.id
         LEFT JOIN website_candidates c ON c.id = w.candidate_id
         WHERE g.is_active = 1 AND w.status = 'found' AND w.website_url IS NOT NULL
           AND w.candidate_id IS NOT NULL AND g.id IN (${marks})`,
      )
      .bind(...ids),
    db.prepare(`SELECT id FROM governments WHERE is_active = 1 AND id IN (${marks})`).bind(...ids),
    db
      .prepare(
        `SELECT government_id gid, website_candidate_id cid, category, status
         FROM government_essentials WHERE government_id IN (${marks})`,
      )
      .bind(...ids),
    db
      .prepare(
        `SELECT government_id gid, website_candidate_id cid, category, url, verdict
         FROM essential_locations WHERE government_id IN (${marks})`,
      )
      .bind(...ids),
    db
      .prepare(
        `SELECT government_id gid, website_candidate_id cid, category
         FROM essential_absences
         WHERE publisher = '${STANDARD_CHECK_PUBLISHER}' AND government_id IN (${marks})`,
      )
      .bind(...ids),
  ]);
  const rows = <T>(r: D1Result | undefined) => (r?.results ?? []) as T[];
  const current = new Map(rows<Current>(knownRes).map((g) => [g.id, g] as const));
  const active = new Set(rows<{ id: string }>(activeRes).map((r) => r.id));
  type PairRow = { gid: string; cid: number; category: string };
  const pairKey = (r: PairRow) => `${r.gid}|${r.cid}|${r.category}`;
  const status = new Map(
    rows<PairRow & { status: string }>(statusRes).map((r) => [pairKey(r), r.status] as const),
  );
  const live = new Set<string>();
  const proposedUrls = new Set<string>();
  for (const r of rows<PairRow & { url: string; verdict: string }>(locRes)) {
    if ((LIVE_LOCATION_VERDICTS as readonly string[]).includes(r.verdict)) live.add(pairKey(r));
    proposedUrls.add(`${pairKey(r)}|${r.url}`);
  }
  const checked = new Set(rows<PairRow>(checkedRes).map(pairKey));

  type Run = {
    report: StandardSiteReport;
    status: StandardCheckStatus;
    note: string | null;
    detail: Record<string, unknown>;
  };
  const runs: Run[] = [];
  const writes: D1PreparedStatement[] = [];
  const touched = new Map<string, number>();

  for (const report of input.reports) {
    const site = current.get(report.governmentId);
    const base = { website_candidate_id: report.candidateId, outcome: report.outcome };
    for (const c of report.categories) {
      const detail = { ...base, category: c.category };
      const run = (s: StandardCheckStatus, note: string | null = null, extra = {}) =>
        runs.push({ report, status: s, note, detail: { ...detail, ...extra } });
      if (!active.has(report.governmentId)) {
        run("unknown_government");
        continue;
      }
      if (!site || site.candidate_id !== report.candidateId) {
        run("stale");
        continue;
      }
      if (report.outcome !== "checked") {
        run(report.outcome);
        continue;
      }
      const key = `${report.governmentId}|${report.candidateId}|${c.category}`;
      if (checked.has(key)) {
        run("duplicate");
        continue;
      }
      if (live.has(key)) {
        run("live_location");
        continue;
      }
      // Settled since the queue was read (a confirmed page, a proven absence): nothing to add.
      const now = status.get(key);
      if (now !== undefined && !(STANDARD_OPEN_STATUSES as readonly string[]).includes(now)) {
        run("already_answered", null, { status: now });
        continue;
      }
      const landing = site.landing_url ?? site.website_url;
      if (c.find) {
        // A URL already proposed for the pair was judged (no location is live): the queue lists
        // it so the check passes over it; one sent anyway is a check that did not, so it is
        // asked again rather than counted.
        if (proposedUrls.has(`${key}|${c.find.url}`)) {
          run("incomplete", c.find.url, { already_proposed: true });
          continue;
        }
        const { hostKind, vendor } = researchHostKind(site.website_url, c.find.url, landing);
        run("proposed", c.find.url, { step: c.find.step, method: c.find.method });
        writes.push(
          db
            .prepare(
              `INSERT INTO essential_locations (government_id, website_candidate_id, category, url,
                 host_kind, vendor, method, score, label, found_on_url, crawl_id, source_ref,
                 verdict, found_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'pending', ?)
               ON CONFLICT (government_id, website_candidate_id, category, url) DO NOTHING`,
            )
            .bind(
              report.governmentId,
              report.candidateId,
              c.category,
              c.find.url,
              hostKind,
              c.find.vendor ?? vendor,
              c.find.method,
              c.find.score,
              c.find.label,
              c.find.foundOn,
              ref,
              at,
            ),
        );
        proposedUrls.add(`${key}|${c.find.url}`);
        touched.set(report.governmentId, report.candidateId);
        continue;
      }
      const walled =
        c.steps.sitemap.status === "wall" ||
        c.steps.common_paths.paths.some((p) => p.result === "wall");
      if (walled) {
        run("blocked_waf");
        continue;
      }
      if (!standardCheckComplete(c, site.website_url, landing)) {
        run("incomplete");
        continue;
      }
      const note = standardCheckNote(c, report.checkedAt);
      run("not_found", note);
      writes.push(absenceInsert(db, report, c.category, ref, note, at));
      checked.add(key);
      touched.set(report.governmentId, report.candidateId);
    }
  }
  for (const [gid, cid] of touched) writes.push(...refreshEssentialsStatements(db, gid, cid, at));
  for (const r of runs) {
    counts[r.status]++;
    writes.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          ESSENTIALS_STANDARD_FLOW,
          r.report.governmentId,
          r.status,
          STANDARD_CHECK_VERSION,
          r.note,
          JSON.stringify({ ...r.detail, snapshot_id: snapshotId, checked_at: r.report.checkedAt }),
          at,
        ),
    );
  }
  await db.batch(writes);
  return { snapshotId, r2Key, duplicate: false, counts };
}

function absenceInsert(
  db: D1Database,
  report: StandardSiteReport,
  category: VendorCategory,
  ref: string,
  note: string,
  at: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO essential_absences (government_id, website_candidate_id, category,
         publisher, source_ref, note, recorded_at)
       VALUES (?, ?, ?, '${STANDARD_CHECK_PUBLISHER}', ?, ?, ?)`,
    )
    .bind(report.governmentId, report.candidateId, category, ref, note, at);
}

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
