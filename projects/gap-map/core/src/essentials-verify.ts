/**
 * Lane B, layer 2: verify a proposed location. The detector (`essentials-detect.ts`) only
 * proposes ("a link labelled Agendas points here"); verification fetches that page and checks
 * that it really serves the category, then records confirmed / rejected / unreadable. Only a
 * confirmed location makes `government_essentials` say `found`.
 *
 * A script fetches the page (robots.txt honoured, our real User-Agent —
 * `scripts/essentials-verify.mjs`) and posts it; this stores it raw in R2, runs the content check
 * and updates the location. Layer rule: writes only lane B's tables (plus append-only flow_runs).
 * @module
 */
import { ESSENTIALS_VERIFY_FLOW } from "./flow-names.js";
import { refreshEssentials } from "./essentials-crawl.js";
import {
  CATEGORY_RULES,
  ESSENTIAL_CATEGORIES,
  STATE_HOST_RE,
  isStateSinglePermitService,
  namesOnePermitKind,
  permitKind,
} from "./essentials-detect.js";
import type { EssentialVerdict } from "./essentials-crawl.js";
import type { LinkEvidence } from "./essentials-link-evidence.js";
import { storedLinkTo } from "./essentials-link-evidence.js";
import { ownerPortal } from "./essentials-owner-portal.js";
import { recordFlowRun } from "./flow-runs.js";
import { FORWARDED_FLOW, forwardedHosts } from "./website-move-log.js";
import { slowSiteDelayMs } from "./platform-refusal.js";
import {
  QUEUE_PAGE,
  type SiteAnswers,
  isRefusalStatus,
  isWorkerBlocked,
  loadSiteAnswers,
  noteSiteAnswer,
  siteHostOf,
  type SiteReader,
} from "./site-refusals.js";
import { extractOutboundLinksWithText, isDocumentUrl } from "./html.js";
import { isLoginPage, isPrivateUrl, refusedUrl } from "./refused-urls.js";
import { pageFeatures } from "./page-features.js";
import type { PageFeatures } from "./page-features.js";
import { vendorStanding } from "./vendors.js";
import type { VendorCategory } from "./vendors.js";
import { NameIndex, countyMeetingsPage, otherGovernment } from "./other-government.js";
import type { GovName } from "./other-government.js";

export { isVendorPage, vendorStanding } from "./vendors.js";

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export { ESSENTIALS_VERIFY_FLOW };

/** What the fetch of a location saw (verify report `access`). */
export const VERIFY_ACCESS = [
  "ok",
  "blocked_waf",
  "blocked_robots",
  "unreachable",
  // The fetch itself failed (timeout, reset, the proxy's own error): not an answer from the site.
  // An attempt is logged and the location stays pending; after MAX_VERIFY_TRIES it is unreadable.
  "no_answer",
] as const;
export type VerifyAccess = (typeof VERIFY_ACCESS)[number];

/**
 * Why a check ended as it did — flow_runs.detail and the evidence metadata carry it. Owned by
 * code (the completeness test enumerates it), never a free string.
 */
export const VERIFY_REASONS = [
  "vendor_page",
  "vendor_page_blocked",
  "vendor_not_portal",
  // A sign-in page (by its address, where the fetch ended up, or a password form titled so).
  "login_page",
  // The address carries an email address or a one-visitor token: never published.
  "private_url",
  "document_label",
  "heading_match",
  "body_match",
  "url_and_body",
  "not_found",
  "soft_404",
  "no_category_content",
  "blocked",
  "blocked_robots",
  "unreachable",
  "no_answer",
  "server_error",
  "not_html",
  "empty_page",
  // A finance, treasurer or auditor office's page that holds no budget or financial document and
  // links none: the 2026-12 ruling on office pages (rulings/odw-budget-office-pages) names this
  // slug. See budgetDocumentLinks and judgeFeatures.
  "budget_office_no_documents",
  // A budget notice, hearing, event, news post, minutes or committee page, or a budget page that
  // says it has no documents, that links no budget document (2026-12-02 sample: 18 of 33 wrong).
  "budget_no_documents",
  // The page passed but names another government (a county's page for a town, the town's code
  // for the same-named village): held unreadable for a person to review (other-government.ts).
  "other_government",
  // A state's single-permit service (a burn-permit portal) proposed for permits: one permit run by
  // the state, not the government's permits page (hand check r4-r6, 2026-12-09).
  "state_single_permit",
  // A page about one kind of permit (parking, manure storage, a heavy load, a dumpster, a fire
  // department's burn permit) proposed for permits: not where the government takes permits
  // (redetect hand check, 2026-12-09). See permitsGuard.
  "single_permit",
  // A permits page that never says permit, license, inspection or application: a zoning page of
  // ordinance, map and master plan under a "Building and Zoning" title (Mecosta Twp MI).
  "permits_no_permit_content",
  // Permit statistics (monthly building permit reports), not where a permit is applied for.
  "permit_reports",
  // Notices guards (2026-12-14 re-check, seed 20261214: 26 of 87 wrong). See noticesGuard.
  // A state agency's page (another site, a state host) is not the government's notices.
  "notices_state_agency",
  // A notices page that says it holds no posts: an empty template.
  "notices_no_posts",
  // A bids, RFP or forms page whose subject names no notices or news.
  "notices_off_topic",
  // Strict-standard guards (2026-12-14 re-check, seed 20261214: elections 13 of 89, meetings 13 of
  // 78, ordinances 9 of 55, records 19 of 80 wrong). See categoryGuard.
  // A state's election portal (another site, a state host), not the government's own page.
  "elections_state_portal",
  // One election, notice, result or post (a dated or news-section page), not the elections page.
  "elections_single_item",
  // One meeting's agenda, minutes or event page, not the meetings page.
  "meetings_single_item",
  // A hub or schedule that names no agenda, minutes, packet or video and links no document.
  "meetings_no_documents",
  // One board's page (planning commission, library board) with no governing body or all-meetings.
  "meetings_one_board",
  // The county's own meetings, on the county's site, credited to a town (countyMeetingsPage).
  "meetings_county_page",
  // The portal of the government whose site holds the town's page, from that site's menu (ownerPortal).
  "site_owner_portal",
  // Confirmed by body mentions alone: the page's title and headings name another subject.
  "body_match_only",
  // An office's narrow records (police, court, vital, land) rather than the request process.
  "records_narrow",
  // "Coming soon", "under construction", "no records found": a placeholder, not the category.
  "placeholder_page",
  // One topic's ordinance (noise, fireworks, marihuana), not the government's ordinances or code
  // (blind read of 2026-12-24). See namesOneTopicOrdinance.
  "ordinances_one_topic",
] as const;
export type VerifyReason = (typeof VERIFY_REASONS)[number];

export interface VerifyOutcome {
  verdict: Exclude<EssentialVerdict, "pending">;
  reason: VerifyReason;
}

/** 25 reports × 300 KB keeps one request well inside Worker memory. */
export const MAX_VERIFY_REPORTS = 25;
export const MAX_VERIFY_PAGE_CHARS = 300_000;
/** Longest page kept of one a check called a block: a challenge page is a few KB. */
export const MAX_WALL_BODY_CHARS = 64_000;
export const MAX_VERIFY_QUEUE = 200;
/** Fetch attempts that got no answer before a location is given up on (unreadable). */
export const MAX_VERIFY_TRIES = 3;

/**
 * Which locations wait for verification (`l` is essential_locations): new proposals (`pending`)
 * and confirmed locations sent back for a recheck (`requeueLocations`), which keep `confirmed`
 * with `verified_at` cleared so they stay published while they wait (chief's ruling 2026-12-20:
 * a 403 or no answer must not unpublish a confirmed page).
 *
 * A query that looks for the few waiting rows joins the other tables with CROSS JOIN, which makes
 * SQLite read essential_locations first, by its (verdict, ...) indexes. Left to choose, D1 started
 * from all ~25,000 found websites and read ~211,000 rows to serve ~150 (measured 2026-12-22; ~16,000
 * with CROSS JOIN), on every verify tick.
 */
export const awaitingVerificationSql = (l: string): string =>
  `(${l}.verdict = 'pending' OR (${l}.verdict = 'confirmed' AND ${l}.verified_at IS NULL))`;

/**
 * On a recheck of a confirmed location, the answers that change nothing yet: the page could not
 * be read (robots, no answer, a server error, an empty or non-HTML answer). Each is an attempt;
 * after MAX_VERIFY_TRIES the location stays confirmed (`kept`). A refusal (a wall, a 403) is `kept`
 * at once: a site that refused us is not asked again within minutes (site-refusals.ts). A 404 or 410 counts
 * only when seen RECHECK_NOT_FOUND_TIMES; a rejection on a readable page and the other-government
 * hold count at once.
 */
export const RECHECK_NOT_FOUND_TIMES = 2;
export const RECHECK_RETRY_STATUS = "recheck_retry";
export const RECHECK_KEPT_STATUS = "kept";

export { isHomepageEcho, pageFeatures } from "./page-features.js";
export type { EchoPage, PageFeatures } from "./page-features.js";

const SOFT_404_RE =
  /\b(page (was )?not found|not found|404|page (cannot|can'?t|could not) be (found|displayed)|no longer (available|exists?)|does not exist|doesn'?t exist|error occurred|access denied)\b/i;
const MIN_TEXT_CHARS = 120;
/** A script-built page shows "Loading…" and little else: nothing to judge. */
const JS_SHELL_RE = /\b(loading|enable javascript|javascript (is )?(required|disabled))\b/i;
const JS_SHELL_MAX_CHARS = 600;
/** Strong-term mentions in the body that confirm a page whose headings do not name the category. */
const BODY_MATCH_MIN = 3;

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname + u.search).toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

function countMatches(re: RegExp, text: string): number {
  return [...text.matchAll(new RegExp(re.source, `${re.flags.replace("g", "")}g`))].length;
}

export interface VerifyPage {
  /** Nobody asked for it: the site refused us before, so the answer says nothing of the page. */
  notAsked?: true | undefined;
  category: VendorCategory;
  /** The proposed location. */
  url: string;
  /** Where the fetch ended up, after redirects. */
  finalUrl?: string | undefined;
  access: VerifyAccess;
  status: number;
  contentType?: string | undefined;
  body: string;
  /** The location was found as a link on the government's own website (method vendor_link). */
  ownSiteLink?: boolean | undefined;
  /** How the location was found (essential_locations.method) and the link's anchor text. */
  method?: string | undefined;
  label?: string | null | undefined;
  /** essential_locations.host_kind: own_site, vendor, other_site. */
  hostKind?: string | undefined;
  /**
   * The vendor's own API on whether the tenant exists (`tenantProbeUrl`), where its page cannot
   * tell: false = no such tenant. Absent when not probed or the API gave no clear answer.
   */
  tenantFound?: boolean | undefined;
  /**
   * The page only served the government's homepage (`isHomepageEcho`): it redirected there or
   * answered with the homepage's own content. The verify script compares the two.
   */
  homeEcho?: boolean | undefined;
  /**
   * The same page as a headless browser rendered it (scripts run; script, style and svg elements
   * then removed), sent only when the raw page would be rejected by a budget guard
   * (`needsRenderedCheck`). Its document links count too: Rome NY lists its budget books by script.
   */
  renderedBody?: string | undefined;
}

/**
 * A document (PDF, Word) the government's own site links under a label that names the whole thing:
 * the records request form or policy, the code of ordinances or zoning ordinance. Its text cannot
 * be read here, so the government's own label is the evidence, as for a walled vendor portal. Only
 * where a document is a common home for the category (a small township's FOIA form, its zoning
 * ordinance); an election PDF is a precinct list or a ballot application, not the office.
 */
export const DOCUMENT_LABELS: Partial<Record<VendorCategory, { names: RegExp; not: RegExp }>> = {
  // The budget, audit or financial report itself is the category's page on a small government's
  // site. Not a hearing, its notice, minutes or a workshop about it, an amendment, a draft, a form,
  // one fund's or another body's budget, one dated to a day (a meeting's item), or one older than 2020.
  budget_finance: {
    names:
      /\b(budgets?|audits?|audited financial|acfr|cafr|comprehensive annual financial report|annual financial (reports?|statements?)|financial (reports?|statements?))\b/i,
    not: /\b(hearings?|notices?|minutes|meetings?|mtg|workshops?|work sessions?|agendas?|presentations?|powerpoint|timeline|schedule|calendar|requests?|forms?|applications?|billing|payments?|transfers?|amend\w*|drafts?|ms4|fire|police|ems|pension|campaign|elections?|rfq|rfp|services|procedures?|polic(y|ies)|committee|levy|household|leave|prea|grants?|brochure|water|sewer|wastewater|road|bridge|school|education|library|cemetery|parks?|tif|ura|guide|reading|planning|totals|sheet)\b|\b(19\d\d|20[01]\d)\b|\bfy ?'?[01]\d\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}\b/i,
  },
  // A building, zoning or business license application is where a small government takes permits.
  // One kind of permit among many (burn, sign, driveway), fees, regulations or a hearing is not.
  permits_licensing: {
    names:
      /\b((building|construction|zoning|land use|development|business|occupational|occupancy) (permits?|licen[sc]es?)|application for (a )?(building|zoning|construction|land use) permit)\b/i,
    not: /\b(fees?|rates|schedule|reports?|activity|issued|statistics|monthly|moratorium|ordinance|resolution|hearings?|notices?|regulations|requirements?|renewal|amended|expired|sample|maps?|informational|pamphlet|guidelines|tax|reconciliation|return|payroll|special|conditional|flood\w*|transient|demo\w*|remov\w*|state|ucc exempt|ordinance compliance)\b/i,
  },
  public_records: {
    names:
      /\b(foia|foil|opra|cora|open records?|public records?|records? requests?|right[- ]to[- ]know|rtk|freedom of (information|access)|sunshine law|public information (act|requests?)|data practices|grama|requests? for (public )?records)\b/i,
    // Fees and court, land or vital records are not the request.
    not: /\b(fees?|recording|judicial|court|criminal|land|property|vital|deeds?|officers?|logs?|reports?|retention|training|certificates?|disposition)\b/i,
  },
  ordinances_code: {
    names:
      /\b(code of ordinances|codified ordinances|(municipal|city|town|village|county|township|borough|general) (code|ordinances)|zoning (ordinances?|code|resolution|regulations|bylaws?)|unified development (ordinance|code)|land (use|development) (ordinance|code|regulations)|subdivision (ordinance|regulations)|(town|city|village|county|borough|general|zoning) by-?laws?|(city|town|village|county|borough|home rule|municipal) charter|ordinances)\b|^\W*charter\W*$/i,
    // A notice about the code, a draft, a summary or a map is not the code.
    // One ordinance ("Ordinance No. 2023-14 Amending …", "Ordinance 2024-05 Adopting …") or one
    // year's list is not the code either; a charter school is not a charter.
    not: /\b(public hearing|hearing|notice|amending|amendments?|adopting|proposed|draft|summary|map|application|fees?|charter schools?|no\.?\s*\d+|(19|20)\d\d-\d+)\b|#\s*\d|^\W*ordinances?\W+(19|20)\d\d\W*$|^\W*ordinance\b/i,
  },
};

const LABEL_METHODS: ReadonlySet<string> = new Set(["strong_label", "weak_label"]);

/** Whether a fetched document (not HTML) is confirmed by the label its own government gave it. */
function documentLabelConfirms(page: VerifyPage): boolean {
  const rule = DOCUMENT_LABELS[page.category];
  const label = page.label?.trim() ?? "";
  return (
    rule !== undefined &&
    page.hostKind === "own_site" &&
    page.method !== undefined &&
    LABEL_METHODS.has(page.method) &&
    rule.names.test(label) &&
    !rule.not.test(label) &&
    CATEGORY_RULES[page.category].exclude?.test(label) !== true
  );
}

/**
 * A code, records or meetings vendor that walls our honest User-Agent (Municode, ecode360 and
 * AmLegal answer 403) says nothing about the government. When the government's own website links to
 * a portal that names it (its subdomain, path or id), that published link is the evidence; the wall
 * is recorded in the reason and nothing is worked around. The same when the vendor refused us before
 * and nobody asked it now. Who records it finds the stored page with the link first (storedLinkTo).
 * A 404 still rejects.
 */
function vendorWallConfirms(page: VerifyPage): boolean {
  if (page.ownSiteLink !== true || vendorStanding(page.category, page.url) !== "portal")
    return false;
  // Sent on to an address that robots.txt closes, or whose site refused us before: still that
  // vendor's portal, or no evidence at all.
  if (
    (page.access === "blocked_robots" || page.notAsked === true) &&
    page.finalUrl !== undefined &&
    vendorStanding(page.category, page.finalUrl) !== "portal"
  )
    return false;
  return (
    page.access === "blocked_waf" ||
    page.access === "blocked_robots" ||
    (page.access === "ok" && isRefusalStatus(page.status))
  );
}

/** Accela's unconfigured demo template: its title and its welcome line (VENDOR_EMPTY_SHELLS). */
const ACCELA_DEMO_RE =
  /^(?=[\s\S]*<title>\s*City of Metropolis - Citizen Portal)(?=[\s\S]*Welcome to City of Metropolis\s*!!)/i;

/**
 * Vendors that answer 200 with a "nothing here" page, so a portal address alone would confirm a
 * page that serves nothing (probed 2026-11-29, fixtures/vendor-shells). Legistar serves the bare
 * text "Invalid parameters!" on every path of a nonexistent <tenant>.legistar.com, and on a real
 * tenant's detail link whose id is wrong; "Invalid feed" for a feed it has not got; and redirects a
 * gone record to Confirmation.aspx?M1=Gone. Each test is on the body or on where the fetch ended up.
 * Swagit, Granicus and a legistar1 path answer 404 and eScribe's DNS fails, which the status checks
 * already reject. A CivicClerk portal is the same script shell for real and nonexistent tenants,
 * so its page cannot tell them apart (only its API can).
 */
export const VENDOR_EMPTY_SHELLS: readonly {
  vendor: string;
  host: RegExp;
  body?: RegExp;
  landed?: RegExp;
}[] = [
  { vendor: "legistar", host: /(^|\.)legistar\.com$/i, body: /^\s*Invalid parameters!?\s*$/i },
  {
    vendor: "legistar",
    host: /(^|\.)legistar\.com$/i,
    body: /<title>\s*Invalid feed\s*<\/title>/i,
  },
  {
    vendor: "legistar",
    host: /(^|\.)legistar\.com$/i,
    landed: /\/confirmation\.aspx\?(.*&)?m1=gone(&|$)/i,
  },
  // Accela Citizen Access serves its unconfigured demo template, "City of Metropolis", for a
  // tenant code that exists but was never set up (aca-prod.accela.com/MONTGOMERY, DOUGLAS,
  // YONKERS, JOHNSONCO, RENO; probed 2026-11-30). Both the title and the demo's "Welcome to City
  // of Metropolis !!" must be there, so a real Metropolis portal is not caught. On Accela's hosts
  // and on a self-hosted CitizenAccess path.
  { vendor: "accela", host: /(^|\.)accela\.com$/i, body: ACCELA_DEMO_RE },
  { vendor: "accela", host: /./, landed: /\/citizenaccess(\/|$)/i, body: ACCELA_DEMO_RE },
  // Citizenserve answers 200 with a one-line "Not Enabled" page for a part of the portal the
  // government has not switched on (two governments' stored pages of 2026-10-27, both confirmed).
  {
    vendor: "citizenserve",
    host: /(^|\.)citizenserve\.com$/i,
    body: /<title>\s*PORTAL NOT ENABLED\s*<\/title>/i,
  },
];

/**
 * Where a vendor whose page is the same script shell for every tenant says whether one exists:
 * CivicClerk's public events API answers 404 for a tenant it does not host (probed 2026-11-29;
 * robots.txt allows it). The verify script fetches it after a 200 and reports `tenant_found`.
 */
export function tenantProbeUrl(url: string): string | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const m = /^([a-z0-9-]+)\.(?:portal\.)?civicclerk\.com$/.exec(host);
  if (!m || ["www", "api", "portal"].includes(m[1] ?? "")) return null;
  return `https://${m[1]}.api.civicclerk.com/v1/Events?$top=1`;
}

/**
 * What a ClearGov page says about the government it is for. ClearGov answers 200 with the same app
 * shell for any path or subdomain (cleargov.com/texas/county/zzqnotreal), but the shell's inline
 * `var settings = {...}` names the tenant: `pageMunicipality` on a cleargov.com path page,
 * `subdomainClient` on a tenant subdomain (transparency, budget-book, projects), and
 * `isNotExistSubdomain: true` for a subdomain it does not host (probed 2026-11-29 with our
 * User-Agent; every one of 93 confirmed path and subdomain pages named its tenant).
 * `no_tenant`: the app shell (it loads main.client.min.js) names none. A shell whose settings cannot
 * be read is no answer, never a rejection. `marketing`: ClearGov's own site (cleargov.com/about),
 * not a government's page. null: not ClearGov, or a page that cannot tell — the cleardoc.cleargov.com
 * and cleargov.com/app/ viewers serve one identical shell for real and made-up ids alike.
 */
export function clearGovAnswer(url: string, body: string): "no_tenant" | "marketing" | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host !== "cleargov.com" && !host.endsWith(".cleargov.com")) return null;
  // An empty answer is nothing to judge (checkPage then calls it empty_page).
  if (body.trim() === "") return null;
  const apex = host === "cleargov.com" || host === "www.cleargov.com";
  // The app shell loads main.client.min.js; ClearGov's WordPress site and its viewers do not.
  if (!/\/main\.client(\.min)?\.js/i.test(body)) {
    // On the apex, ClearGov's own marketing site, unless it is one of the app's viewers.
    if (apex && !/^\/app(\/|$)/i.test(u.pathname)) return "marketing";
    return null;
  }
  // The app shell, but settings it cannot read (a changed shape): no answer, never a rejection.
  const m = /var\s+settings\s*=\s*(\{.*?\})\s*;\s*(?:\n|<\/script>)/s.exec(body);
  if (!m) return null;
  let settings: unknown;
  try {
    settings = JSON.parse(m[1] ?? "");
  } catch {
    return null;
  }
  if (!isObj(settings)) return null;
  if (settings["isNotExistSubdomain"] === true) return "no_tenant";
  if (isObj(settings["pageMunicipality"]) || isObj(settings["subdomainClient"])) return null;
  return "no_tenant";
}

/** Whether a fetched page (`url`: where the fetch ended up) is a vendor's "nothing here" answer. */
export function isVendorEmptyShell(url: string, body: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  return VENDOR_EMPTY_SHELLS.some(
    (s) =>
      s.host.test(host) &&
      (s.body === undefined || s.body.test(body)) &&
      (s.landed === undefined || s.landed.test(url)),
  );
}

/** Judges one fetched page against the category it was proposed for. Pure. */
export function checkPage(page: VerifyPage): VerifyOutcome {
  // Before anything the fetch saw: the address alone settles it, walled or not.
  const refused = refusedUrl(page.url);
  if (refused === "login") return { verdict: "rejected", reason: "login_page" };
  if (refused !== null) return { verdict: "rejected", reason: "private_url" };
  if (page.access === "ok" && page.finalUrl !== undefined && page.finalUrl !== page.url) {
    // The page sent us to a sign-in form (or to an address carrying a token): what is behind it
    // is not public.
    const landed = refusedUrl(page.finalUrl);
    if (landed === "login") return { verdict: "rejected", reason: "login_page" };
    if (landed !== null) return { verdict: "rejected", reason: "private_url" };
  }
  if (vendorWallConfirms(page)) return { verdict: "confirmed", reason: "vendor_page_blocked" };
  if (page.access === "blocked_waf") return { verdict: "unreadable", reason: "blocked" };
  if (page.access === "blocked_robots") return { verdict: "unreadable", reason: "blocked_robots" };
  if (page.access === "unreachable") return { verdict: "unreadable", reason: "unreachable" };
  if (page.access === "no_answer") return { verdict: "unreadable", reason: "no_answer" };
  if (page.status === 404 || page.status === 410)
    return { verdict: "rejected", reason: "not_found" };
  if (isRefusalStatus(page.status)) return { verdict: "unreadable", reason: "blocked" };
  if (page.status >= 500 || page.status === 0)
    return { verdict: "unreadable", reason: "server_error" };
  if (page.status !== 200) return { verdict: "rejected", reason: "not_found" };
  // A sign-in form, even on a vendor's portal address (Munis self-service, a permit portal's
  // account page): what it serves is behind the password.
  const isHtml = !page.contentType || /html|xml/i.test(page.contentType);
  const features = pageFeatures(isHtml ? page.body : "");
  if (
    isHtml &&
    isLoginPage(page.body, [features.title, ...features.headings.slice(0, 3)].join(" | "))
  )
    return { verdict: "rejected", reason: "login_page" };
  // A vendor's own portal for the category is the evidence: Legistar, Municode and CivicClerk
  // are scripted apps whose HTML carries almost no text.
  // ... unless the vendor's answer is its empty shell for a tenant it does not host.
  if (isVendorEmptyShell(page.finalUrl ?? page.url, page.body))
    return { verdict: "rejected", reason: "soft_404" };
  // ... or its own API says it hosts no such tenant (CivicClerk).
  if (page.tenantFound === false) return { verdict: "rejected", reason: "not_found" };
  // ... or its app shell names no government, or the page is the vendor's own site (ClearGov).
  const clearGov = isHtml ? clearGovAnswer(page.finalUrl ?? page.url, page.body) : null;
  if (clearGov === "no_tenant") return { verdict: "rejected", reason: "soft_404" };
  if (clearGov === "marketing") return { verdict: "rejected", reason: "vendor_not_portal" };
  const standing = vendorStanding(page.category, page.url);
  // An empty answer is nothing to judge, on a portal address too: a legistar1.com root answers 200
  // with no body for real and nonexistent tenants alike.
  if (standing === "portal" && page.body.trim() === "")
    return { verdict: "unreadable", reason: "empty_page" };
  // ... unless the portal address sent us to one of the vendor's apps that is not the category
  // (an OpenGov transparency address landing on its permitting portal).
  if (
    standing === "portal" &&
    page.finalUrl !== undefined &&
    vendorStanding(page.category, page.finalUrl) === "not_portal"
  )
    return { verdict: "rejected", reason: "vendor_not_portal" };
  if (standing === "portal") return { verdict: "confirmed", reason: "vendor_page" };
  if (standing === "not_portal") return { verdict: "rejected", reason: "vendor_not_portal" };
  // A state's burn-permit service is about permits, so the content check would confirm it; it is
  // one permit run by the state, never the government's permits page. Not for the government's
  // own site (a town on a state's domain).
  if (
    page.category === "permits_licensing" &&
    page.hostKind !== "own_site" &&
    isStateSinglePermitService(page.url, page.label)
  )
    return { verdict: "rejected", reason: "state_single_permit" };
  // The homepage again (Oswego NY's /budget): a soft 404, whatever words the homepage holds.
  if (page.homeEcho === true) return { verdict: "rejected", reason: "soft_404" };
  if (page.contentType && !/html|xml/i.test(page.contentType))
    return documentLabelConfirms(page)
      ? { verdict: "confirmed", reason: "document_label" }
      : { verdict: "unreadable", reason: "not_html" };
  const at = page.finalUrl ?? page.url;
  let docs = page.category === "budget_finance" ? budgetDocumentLinks(page.body, at) : undefined;
  // A guard reject stands only if the rendered page links no budget document either. Only the
  // document count comes from it: the title, headings and text the content check reads stay the
  // fetched page's own.
  // Only links to files count there: a script-built site menu links pages named "Budget".
  if (docs === 0 && page.renderedBody)
    docs = budgetDocumentLinks(page.renderedBody, at, { documentsOnly: true });
  let outcome = judgeFeatures(page.category, at, features, docs);
  // pageFeatures drops every <select>, so a page that lists its documents in drop-downs reads as
  // holding none. Only that finding is overturned: a soft 404 or an empty page stands.
  if (
    page.category === "meetings" &&
    (outcome.reason === "no_category_content" || outcome.reason === "empty_page") &&
    listedMeetingDocuments(page.body) >= BODY_MATCH_MIN
  )
    outcome = { verdict: "confirmed", reason: "body_match" };
  if (outcome.verdict !== "confirmed") return outcome;
  if (EMPTY_BUILDER_RE.test(page.body)) return { verdict: "rejected", reason: "placeholder_page" };
  if (page.category === "permits_licensing") return permitsGuard(features, page.label) ?? outcome;
  if (page.category === "notices_news")
    return (
      noticesGuard(features, hostnameOf(at), page.hostKind, { url: at, body: page.body }) ?? outcome
    );
  return categoryGuard(page, at, features, outcome) ?? outcome;
}

/**
 * Dated agendas and minutes of the governing body offered as drop-down choices ("Sept 10, 2026
 * Agenda"): Schoharie County NY's document pages for its towns list them only that way. A choice
 * without a year is a filter or a menu, and one board's own minutes are not the government's.
 */
export function listedMeetingDocuments(html: string): number {
  const found = new Set<string>();
  for (const m of html.matchAll(/<option\b[^>]*>([^<]*)/gi)) {
    const label = (m[1] ?? "").replace(/\s+/g, " ").trim();
    if (
      /\b(agendas?|minutes)\b/i.test(label) &&
      /\b(19|20)\d\d\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d\d\b/.test(label) &&
      !NARROW_BOARD_RE.test(label)
    )
      found.add(label);
  }
  return found.size;
}

const SUBJECT_SPLIT_RE = /\s[|–—»:-]\s/;
/** A full date: "March 4, 2025", "3/4/2025", "2025-03-04", "4th of March". */
const FULL_DATE_RE =
  /\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\.? \d{1,2}(st|nd|rd|th)?\b|\b\d{1,2}[/.-]\d{1,2}[/.-](19|20)?\d\d\b|\b(19|20)\d\d-\d\d-\d\d\b/i;
/** The government's elections office, board or voter service named outright. */
const ELECTIONS_GENERAL_RE =
  /\b(elections?|voter|voters|voting) (office|department|division|board|commission|center|information|services?|registration|resources)|\b(supervisor|board|commission|registrar)s? of (elections?|voters|registrars)|\bregistrars?\b|\bvoter (registration|information)\b|\bvote\b|\bvoting\b|^\W*elections?\W*$/i;
const ELECTION_ITEM_RE =
  /\b(notice|results?|canvass|ballot (language|question)|referendum|special election|primary|runoff|general election|candidates?)\b/i;
const ELECTIONS_ITEM_PATH_RE =
  /\/([\w-]*-)?(news|notices?|posts?|blog|events?|calendar|press-?releases?|newsflash)(-[\w-]*)?\/[^/]+|\/(19|20)\d\d\/\d\d?\/|[?&](eid|event_?id|newsid|articleid|aid)=/i;
const MEETING_ITEM_PATH_RE =
  /\/(events?|calendar)\/(?!index\b|default\b|list\b|month\b|week\b|day\b|today\b)[^/?]*[a-z0-9][^/?]*\/?$|[?&](eid|event_?id)=/i;
const MEETING_WORDS_RE = /\b(agendas?|minutes|meetings?|packet|session)\b/i;
const MEETINGS_GENERAL_RE =
  /\b(city|town|village|borough|township|county)\b.{0,20}\b(council|board|commission)|\bcouncil\b|board of (supervisors|commissioners|trustees|selectmen|aldermen|directors)|\btrustees\b|select ?board|public meetings|meetings? (and|&) agendas|all (boards|committees|meetings)|boards?,? (and|&) commissions|\bcommissioners\b|\bsupervisors\b|\bselectmen\b/i;
const NARROW_BOARD_RE =
  /\b(planning (commission|board)|planning (and|&) zoning (commission|board)|zoning (board|commission)|board of zoning|zoning appeals|board of (adjustment|appeals|health|education)|historic(al)? (preservation )?(commission|district|board)|library (board|trustees)|parks?( (and|&) rec(reation)?)? (board|commission)|ethics (board|commission)|cemetery|airport|housing authority|school board|planning commission)\b/i;
/** Words that show a meetings page names the documents (or a vendor portal / recordings) it holds. */
const MEETING_DOCUMENT_WORDS_RE =
  /\b(agendas?|minutes|packets?|videos?|recordings?|live ?stream(ing)?|broadcasts?|youtube|granicus|legistar|civicclerk|boarddocs|novusagenda|swagit|escribe|municode meetings|agendacenter)\b/i;
const MEETING_DOCUMENT_HREF_RE =
  /<a\b[^>]*\bhref\s*=\s*["']?[^"'\s>]*(\.(pdf|docx?)(\?|#|["'\s>])|documentcenter\/view|archive\.aspx\?adid|weblink\/|docview\.aspx|drive\.google\.com|granicus|legistar|civicclerk|boarddocs|novusagenda|swagit|escribemeetings|agendacenter|youtube\.com|youtu\.be)/i;
const PLACEHOLDER_RE =
  /\b(under construction|coming soon|this page (is )?(currently )?(being|under) (updated|built|developed|construction)|page (is )?being (updated|built)|no (ordinances?|elections?|results|records|documents?|information|items?|meetings?) (found|available|to (display|show)|at this time|posted|yet))\b/i;
/**
 * A Revize page nobody has filled: the template prints "No pagebuilder data." as the page's main block
 * (Isle of Wight County VA's news release page, 2026-12-24). A full page can carry the same words in
 * another block (Decatur AL's finance page), so only the main one counts; menu and footer links
 * beside it say nothing. On the 7 stored pages with the words: 4 empty, 3 full, told apart.
 */
const EMPTY_BUILDER_RE =
  /<div class="post-content[^"]{0,200}">\s{0,200}(<!--[^>]{0,200}-->\s{0,200})?<span class="rz-builder-info rz-builder-empty-data">/;
const PLACEHOLDER_WINDOW = 800;
const PLACEHOLDER_MAX_TEXT = 2500;
/** Public-records request process named outright: it keeps an office page. */
const RECORDS_GENERAL_RE =
  /\b(public records?|open records?|records? requests?|foia|foil|freedom of (information|access)|right[- ]to[- ]know|opra|open government|sunshine|data practices)\b/i;
const RECORDS_NARROW_RE =
  /\b(police|sheriff'?s?|fire|court|clerk of (the )?court|probate|vital|birth|death|marriage|land|property|deed|recorder|register of deeds|assessor|tax|arrest|jail|inmate|accident|crash|incident|medical|student|personnel|inspection)\b.{0,30}\brecords?\b|\brecords? (division|unit|bureau)\b/i;

/**
 * One topic's ordinance: "Noise Ordinance", "Marihuana Ordinances & Resolution", "Ordinance
 * Regulating Dogs", "Fire Codes and Ordinances". Zoning, land use and subdivision are not topics here:
 * a zoning ordinance is a body of law of its own and still counts. No word for a kind of place may
 * stand between the topic and the ordinance ("Big Water Town Ordinances", "Fence Village Code").
 */
const ORDINANCE_TOPIC =
  "(?:mari[hj]uana|cannabis|cannabinoids?|dogs?|leash|animals?|livestock|chickens?|noise|burn(?:ing)?|fires?|fireworks?|signs?|(?:short[- ]term |vacation )?rentals?|fences?|weeds?|grass|nuisances?|sewers?|water|storm ?water|sidewalks?|skate ?boards?|junk|blight|flood ?plains?|flood|parking|snow(?: removal| plow| parking)?|snowplow|golf carts?|atvs?|utvs?|snowmobiles?|trash|garbage|solar|wind(?: energy)?|trees?|curfew|tobacco|vaping|smoking|panhandling|camping|solicit(?:ation|ors?|ing)|peddlers?|open containers?|alcohol)";
/** Places named with a topic's word: Lone Tree, Big Water, Wind Gap, Grass Lake, Snow Hill. */
const TOPIC = `(?<!\\b(?:lone|big|blue|sweet|white|clear|still|cold|red|green|black|deep|twin|three) )\\b${ORDINANCE_TOPIC}\\b(?! (?:gap|lake|hill|creek|river|springs?|valley|city|falls|island|point|mound|grove|beach|harbor|ridge)\\b)`;
const ORDINANCE_WORD = "(?:ordinances?|by-?laws?|local laws?|codes?)";
const PLACE_WORD =
  "(?:cit(?:y|ies)|towns?|villages?|townships?|boroughs?|count(?:y|ies)|municipal)";
const ONE_TOPIC_ORDINANCE_RE = new RegExp(
  `${TOPIC}(?:(?!\\b${PLACE_WORD}\\b)[^|.]){0,30}?\\b${ORDINANCE_WORD}\\b` +
    `|\\bordinances?\\s*(?:[-–—:]|regulating|on|for|concerning|prohibiting)\\s*(?:the |use of )?${TOPIC}`,
  "i",
);
const TOPIC_RE = new RegExp(TOPIC, "gi");
const ORDINANCE_WORD_RE = new RegExp(`\\b${ORDINANCE_WORD}\\b|\\bcharter\\b`, "i");
/** More than one topic's law, whatever topic it names too. */
const ORDINANCE_WHOLE_RE =
  /\b(zoning|subdivision|land (use|development)|charter|code of|codified|other ordinances|building,? (?:and |& ?)?\w+|(city|town|village|township|borough|county|municipal|general) (codes?|ordinances?|by-?laws?))\b/i;

/** The topics a title or heading names, one spelling each ("snow removal" and "snow" are one). */
function ordinanceTopics(text: string): string[] {
  return [...text.matchAll(TOPIC_RE)].map((m) =>
    m[0]
      .toLowerCase()
      .replace("marihuana", "marijuana")
      .replace("storm water", "stormwater")
      .replace(/^(snow|flood|wind|solicit|burn|vap|smok).*$/, "$1")
      .replace(/^.* rentals?$/, "rental")
      .replace(/s$/, ""),
  );
}

/** Whether a title or heading names one topic's ordinance and not the ordinances as a whole. */
function isTopicOrdinance(text: string): boolean {
  return !ORDINANCE_WHOLE_RE.test(text) && ONE_TOPIC_ORDINANCE_RE.test(text);
}

/**
 * Whether a page's own title or first heading names one topic's ordinance and nothing on the page
 * names the government's ordinances as a whole. Kept: any other part of the title or any heading that
 * speaks of ordinances without a topic, and titles or headings that name two topics ("Dog, Noise and
 * Blight Ordinances", or "Noise Ordinance" over sections "Dogs" and "Fireworks"): a list.
 */
export function namesOneTopicOrdinance(f: Pick<PageFeatures, "title" | "headings">): boolean {
  const titleParts = decodeDashes(f.title).split(/\s[|–—»:-]\s/);
  const headings = f.headings.map(decodeDashes);
  if (![titleParts[0] ?? "", headings[0] ?? ""].some(isTopicOrdinance)) return false;
  const topics = new Set<string>();
  for (const s of [...titleParts, ...headings]) {
    // A sentence set as a heading ("This ordinance takes effect ...") names no list.
    if (s.length > 60 && !isTopicOrdinance(s)) continue;
    if (ORDINANCE_WORD_RE.test(s) && !isTopicOrdinance(s)) return false;
    for (const topic of ordinanceTopics(s)) topics.add(topic);
  }
  return topics.size === 1;
}

/**
 * What the content check misses for elections, meetings, ordinances and records (2026-12-14
 * re-check on the strict standard). Runs on a page the content check confirmed; null keeps it.
 * Every rule leaves a page the government's own link labelled with the category's own words, a
 * vendor portal and a short script-built page alone where noted.
 *
 * - elections: `elections_state_portal` (a state host that is not the government's own site),
 *   `elections_single_item` (a news, notice, event or dated path, or a subject naming one election,
 *   notice or result with a date or year, and no elections office named).
 * - meetings: `meetings_single_item` (an event address, or a subject with one full date),
 *   `meetings_one_board` (one board named, no governing body), `meetings_no_documents` (text of 240+
 *   characters naming no agenda, minutes, packet or video, linking no document or portal).
 * - ordinances and records: `body_match_only` (confirmed by mentions alone: no category word in the
 *   title or headings, in the address or in the link's label); records also `records_narrow`.
 * - ordinances: `ordinances_one_topic` (`namesOneTopicOrdinance`).
 * - elections, meetings, ordinances, records: `placeholder_page` (a short page saying it is
 *   under construction, coming soon or holds nothing).
 */
export function categoryGuard(
  page: VerifyPage,
  at: string,
  f: PageFeatures,
  outcome: VerifyOutcome,
): VerifyOutcome | null {
  const category = page.category;
  const subject = [
    decodeDashes(f.title).split(SUBJECT_SPLIT_RE)[0] ?? "",
    decodeDashes(f.headings[0] ?? ""),
  ];
  const subjectText = subject.join(" | ");
  // A date sits after the site-name split ("City Council Agenda - March 4, 2025"): read the whole title.
  const fullSubject = f.title;
  // Item addresses are read from the path; only an item id in the query counts (a filtered listing
  // such as `/events/?category=meetings` is not one event).
  const path = pathnameOf(at);
  const itemQuery = /[?&](eid|event_?id|newsid|articleid|aid)=/i.test(safeSearch(at) ?? "");
  const own = page.hostKind === "own_site";
  if (
    (category === "elections" ||
      category === "meetings" ||
      category === "ordinances_code" ||
      category === "public_records") &&
    f.text.length < PLACEHOLDER_MAX_TEXT &&
    !MEETING_DOCUMENT_HREF_RE.test(page.body) &&
    PLACEHOLDER_RE.test(f.text.slice(0, PLACEHOLDER_WINDOW))
  )
    return { verdict: "rejected", reason: "placeholder_page" };
  if (category === "elections") {
    if (!own && STATE_HOST_RE.test(hostnameOf(at)))
      return { verdict: "rejected", reason: "elections_state_portal" };
    if (!subject.some((x) => ELECTIONS_GENERAL_RE.test(x))) {
      const dated = FULL_DATE_RE.test(fullSubject) || /\b(19|20)\d\d\b/.test(subjectText);
      if (
        ELECTIONS_ITEM_PATH_RE.test(path) ||
        itemQuery ||
        (dated && ELECTION_ITEM_RE.test(subjectText)) ||
        /\b(notice of|public notices?)\b/i.test(subjectText)
      )
        return { verdict: "rejected", reason: "elections_single_item" };
    }
  }
  if (category === "meetings") {
    if (
      MEETING_ITEM_PATH_RE.test(path) ||
      itemQuery ||
      (FULL_DATE_RE.test(f.title) && MEETING_WORDS_RE.test(f.title))
    )
      return { verdict: "rejected", reason: "meetings_single_item" };
    if (
      NARROW_BOARD_RE.test(subjectText) &&
      !MEETINGS_GENERAL_RE.test(subjectText.replace(new RegExp(NARROW_BOARD_RE.source, "gi"), " "))
    )
      return { verdict: "rejected", reason: "meetings_one_board" };
    if (
      f.text.length >= 2 * MIN_TEXT_CHARS &&
      !MEETING_DOCUMENT_WORDS_RE.test(f.text) &&
      !MEETING_DOCUMENT_HREF_RE.test(page.body)
    )
      return { verdict: "rejected", reason: "meetings_no_documents" };
  }
  if (category === "ordinances_code" || category === "public_records") {
    const rule = CATEGORY_RULES[category];
    if (category === "ordinances_code" && namesOneTopicOrdinance(f))
      return { verdict: "rejected", reason: "ordinances_one_topic" };
    if (
      category === "public_records" &&
      RECORDS_NARROW_RE.test(subjectText) &&
      !RECORDS_GENERAL_RE.test(subjectText) &&
      !RECORDS_GENERAL_RE.test(f.text.slice(0, 600))
    )
      return { verdict: "rejected", reason: "records_narrow" };
    if (outcome.reason === "body_match" && !rule.path.test(pathOf(at)))
      return { verdict: "rejected", reason: "body_match_only" };
  }
  return null;
}

function safeSearch(url: string): string | null {
  try {
    return new URL(url).search.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * "No posts found", "There are no current notices at this time": an empty template. Needs a closing
 * word, so "there is no public notice fee" is not one. Only a short page counts (an empty template
 * is short; a notices page with one empty section or filter has more).
 */
const NO_POSTS_RE =
  /\b(there (are|is) (currently )?)?(no|zero) (current |recent |new |active |open |pending |upcoming )?(public )?(posts?|notices?|news|announcements?|articles?|items?|press releases?|stories)( items?)? (found|available|to (display|show)|at this time|posted|yet|currently)\b|\bthere (are|is) (currently )?no (current |recent |new |active |upcoming |public )?(posts?|notices?|news|announcements?|articles?|items?)\s*[.!]|\bnothing (to (display|show)|has been posted)\b/i;
const NO_POSTS_WINDOW = 800;
/**
 * A CivicPlus News Flash page (CivicAlerts.aspx, /m/newsflash) and its items: the server builds the
 * list as links to each item. One with no item link is an empty template (2026-12-20 re-check:
 * 2 such pages confirmed, empty raw and rendered; every one judged right linked an item).
 */
/** The listing only: an item page (`?AID=`, `/home/detail/`) is one post, judged by the other checks. */
const NEWS_FLASH_URL_RE =
  /\/(civicalerts\.aspx(?![^#]*[?&]aid=)|m\/newsflash(?!\/home\/detail))\b/i;
const NEWS_FLASH_ITEM_RE =
  /href=["'][^"']*(\/newsflash\/home\/detail\/\d|civicalerts\.aspx\?(?:[^"']*&(?:amp;)?)?aid=\d)/i;
const NO_POSTS_MAX_TEXT = 2500;
/** A page about bids, proposals or forms: it names notices only as one more link. */
const BIDS_FORMS_SUBJECT_RE =
  /\b(bids?|bidding|rfps?|rfqs?|requests? for (proposals?|quotes?|qualifications?)|solicitations?|forms?( (and|&) (documents|applications))?)\b/i;
const NOTICES_SUBJECT_RE =
  /\b(notices?|news|announcements?|press releases?|alerts?|newsletters?|legals?|legal ads?|advertisements?|(public )?hearings?)\b/i;

/**
 * What the content check misses for notices (2026-12-14 re-check: state agency pages 2, empty
 * templates 3, a bids and forms page 1 among 26 wrong). Runs on a page the content check
 * confirmed; null keeps it.
 *
 * - `notices_state_agency`: the page is on a state's host and is not the government's own site.
 * - `notices_no_posts`: the page says near its top that it holds no posts or notices, or it is a
 *   CivicPlus News Flash page that links no item.
 * - `notices_off_topic`: its title and first heading name bids, proposals or forms and no notices.
 */
export function noticesGuard(
  f: PageFeatures,
  host: string,
  hostKind: string | undefined,
  page?: { url: string; body: string },
): VerifyOutcome | null {
  if (hostKind !== "own_site" && STATE_HOST_RE.test(host))
    return { verdict: "rejected", reason: "notices_state_agency" };
  if (f.text.length < NO_POSTS_MAX_TEXT && NO_POSTS_RE.test(f.text.slice(0, NO_POSTS_WINDOW)))
    return { verdict: "rejected", reason: "notices_no_posts" };
  if (page && NEWS_FLASH_URL_RE.test(page.url) && !NEWS_FLASH_ITEM_RE.test(page.body))
    return { verdict: "rejected", reason: "notices_no_posts" };
  const subject = [f.title.split(/\s[|–—»:-]\s/)[0] ?? "", f.headings[0] ?? ""];
  if (
    subject.some((s) => BIDS_FORMS_SUBJECT_RE.test(s)) &&
    !subject.some((s) => NOTICES_SUBJECT_RE.test(s))
  )
    return { verdict: "rejected", reason: "notices_off_topic" };
  return null;
}

/**
 * The government's permits office or process named outright: building, zoning, land use, business
 * or contractor permits, licenses or inspections; a building or code department; licenses and
 * permits together; forms and permits. A page leading with one of these is the category's page even
 * when it lists one kind of permit (a sign permit section) among its headings.
 */
const GENERAL_PERMITS_RE =
  /\b(building|construction|zoning|land[- ]use|development|business|contractors?|trade)s? (permits?|permitting|licen[sc](e|es|ing)|departments?|divisions?|inspections?|inspectors?|services|safety|codes?|offices?)\b|\bpermits?,? (and|&) (licen[sc]|inspections?|forms?|applications|fees)|\b(licen[sc]es?|forms?|applications?),? (and|&) permits?\b|\bcode (enforcement|compliance)\b|\b(building|zoning|code|permits?) (officials?|administrators?|officers?|technicians?)\b|\b(electrical|plumbing|mechanical)\b|\benvironmental health\b|\bbuilding,? (and|&) (zoning|codes?|planning|inspections?)\b|\bcommunity development\b|\bplanning,? (and|&) (zoning|development|building)\b/i;
/** Entities pageFeatures leaves in titles and headings: dashes and ampersands. */
function decodeDashes(s: string): string {
  return s.replace(/&(ndash|mdash|#821[12]);/gi, "–").replace(/&(amp|#038|#38);/gi, "&");
}
/** Anything a permits page says about getting one: the Mecosta check (`permits_no_permit_content`). */
const PERMIT_WORD_RE = /\b(permit\w*|licen[sc]\w*|inspect\w*|applications?|apply)\b/i;
/** Permit statistics: "Building Permit - Monthly Activity Reports", "Permits Issued 2025". */
const PERMIT_REPORTS_RE =
  /\bpermits?\b[^|]{0,40}\b(reports?|statistics|stats)\b|\b(monthly|weekly|quarterly) (building |construction )?permits?\b|\bpermits? issued\b|\bmonthly activity\b/i;

/**
 * What the content check misses for permits: any heading naming a permit confirmed the page
 * (2026-12-09 redetect hand check, 4 of 20 wrong, and the 20-location sample of confirmed permits
 * that followed, 3 wrong). Runs on a page the content check confirmed; null keeps it.
 *
 * - `single_permit`: the page's subject (title without the site name, first heading) names one kind
 *   of permit, or the link's label does and the subject names no permit at all (a fire department
 *   page reached by "How do I obtain a burn permit?"); unless its lead names the permits office or
 *   process outright (`GENERAL_PERMITS_RE`).
 * - `permit_reports`: the subject is permit statistics.
 * - `permits_no_permit_content`: no word about a permit, license, inspection or application.
 */
function permitsGuard(f: PageFeatures, label: string | null | undefined): VerifyOutcome | null {
  const fullTitle = decodeDashes(f.title);
  const title = fullTitle.split(/\s[|–—»:-]\s/)[0] ?? "";
  const subject = [title, decodeDashes(f.headings[0] ?? "")];
  const lead = [fullTitle, ...f.headings.slice(0, 3).map(decodeDashes)].join(" | ");
  const general = GENERAL_PERMITS_RE.test(lead);
  // The whole title: "Town of X - Permits" names permits after the site name.
  const permitsSubject = [fullTitle, subject[1] ?? ""].some((s) =>
    CATEGORY_RULES.permits_licensing.strong.test(s),
  );
  // Sections for several kinds ("Burn Permits", "Driveway Permits"): a list of the town's permits.
  const kinds = new Set(f.headings.map(permitKind).filter((k) => k !== null));
  if (
    !general &&
    kinds.size < 2 &&
    (subject.some(namesOnePermitKind) ||
      (!permitsSubject && namesOnePermitKind(decodeDashes(label ?? ""))))
  )
    return { verdict: "rejected", reason: "single_permit" };
  if (subject.some((s) => PERMIT_REPORTS_RE.test(s)))
    return { verdict: "rejected", reason: "permit_reports" };
  if (!PERMIT_WORD_RE.test(f.text))
    return { verdict: "rejected", reason: "permits_no_permit_content" };
  return null;
}

/** The guards that reject a budget page for linking no budget document (`judgeFeatures`). */
export const BUDGET_GUARD_REASONS = [
  "budget_office_no_documents",
  "budget_no_documents",
] as const satisfies readonly VerifyReason[];

/**
 * Whether the verify script should render this page in a headless browser before posting it: a
 * budget page that a guard would reject on its fetched HTML, not yet rendered. Pure.
 */
export function needsRenderedCheck(page: VerifyPage): boolean {
  if (page.category !== "budget_finance" || page.renderedBody !== undefined) return false;
  const { reason } = checkPage(page);
  return (BUDGET_GUARD_REASONS as readonly string[]).includes(reason);
}

/**
 * A link to a budget or financial document, or to the page that lists them: its text or address
 * names a budget, an audit, an annual or financial report or statement, or a fiscal year.
 */
const BUDGET_DOCUMENT_LINK_RE =
  /\b(budgets?|presupuestos?|audits?|audited|acfr|cafr|annual (financial )?reports?|financial (reports?|statements?|documents?|transparency|records?|information)|auditor'?s? reports?|independent auditor|(county|city|town|township|village|borough|parish|municipal|government) finances|fiscal years?)\b/i;
/** A link whose own label says nothing ("Archive Center", "here"): the sentence before it does. */
const GENERIC_LINK_TEXT_RE =
  /^\W*(archive( center)?|here|click here|view( here| online)?|download( here)?|this link|link)\W*$/i;
/**
 * Links that name a budget, a report or an audit but are not the government's budget documents:
 * a hearing notice, an agenda or minutes about the budget, tax lists, bills, rates and abatements, campaign finance reports, a payment, an energy audit or
 * the audit committee, another body's report (police, fire, water and sewer), "budget-friendly",
 * and the share buttons of an event page (their address carries the page's own). A bare "FY26"
 * label is not counted at all: treasurers label tax lists and holiday schedules that way.
 */
const NOT_BUDGET_DOCUMENT_RE =
  /\b(pay (your )?(bill|taxes)|utility billing|tax (sale|payments?|lists?|bills?|rolls?|rates?|calendar)|delinquent|abatements?|campaign|(home|energy|security|safety) audits?|audit committee|police|fire|water|sewer|holidays?|friendly|share (on|this|via))\b/i;
/**
 * A link to a hearing notice, an agenda, minutes or a workshop about the budget, unless it also
 * names the budget document itself ("2026 Adopted Budget" filed under /public-notices/).
 */
const BUDGET_EVENT_DOCUMENT_RE = /\b(hearings?|notices?|minutes|agendas?|workshops?)\b/i;
const BUDGET_BOOK_RE =
  /\b(adopted|proposed|approved|final|annual|recommended|operating) budgets?\b|\bbudget (books?|documents?)\b/i;
const SHARE_HOST_RE = /(^|\.)(twitter|x|facebook|linkedin|pinterest|reddit)\.com$/i;

/** The address without a trailing slash, a fragment or a query's order: one key per page. */
function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return (
      x.hostname.replace(/^www\./i, "") === y.hostname.replace(/^www\./i, "") &&
      x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, "") &&
      x.search === y.search
    );
  } catch {
    return false;
  }
}

/**
 * A budget committee's own folder ("/boards_commissions/service_budget_committee/"): every page in it
 * has "budget" in its address, its forms and minutes too, so what a page there is about is read from the
 * rest of the address. A file there is read by its whole address ("budget_committee/fy2026.pdf"). Null when the page is not a committee's.
 */
function committeeFolder(baseUrl: string): string | null {
  const path = pathnameOf(baseUrl).replace(/\/[^/]*\.[a-z]{2,5}$/i, "/");
  const last = path.split("/").filter(Boolean).pop() ?? "";
  if (!/committee/i.test(last)) return null;
  return path.endsWith("/") ? path : `${path}/`;
}

/**
 * How many links on a page lead to a budget or financial document, or to the page that lists them:
 * the link's text or address names a budget, an audit, an annual or financial report or
 * statement, or a fiscal year. The 2026-12 ruling: a finance, treasurer or auditor office page is
 * the budget location only if it holds budget documents or links to them one hop away (Hidalgo
 * County TX's "2027 Budget Process"). Its 13 sampled office pages split 6 with such links, 7 with
 * only tax lists, election notices or job forms.
 *
 * Links in <nav> and <aside> count: CivicPlus lists a department's own sub-pages ("Budget
 * Resources", "Annual Comprehensive Financial Report") there, and dropping them lost 8 of 73
 * correct pages in the audit's sample (2026-12-01 replay). The <header> and <footer>, which carry
 * the site-wide menu, do not; nor do links to the page itself, scripts and share buttons. A site
 * whose menu sits outside a <header> still links "Budget" from every page, so the guard catches
 * office pages on sites without one in the menu: a known gap. Pure.
 */
export function budgetDocumentLinks(
  html: string,
  baseUrl: string,
  { documentsOnly = false }: { documentsOnly?: boolean } = {},
): number {
  const content = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template)\b[\s\S]*?(<\/\1>|$)/gi, " ")
    // The site-wide menu in the header and the footer link "Budget" from every page; a
    // department's own sub-pages sit in <nav> or <aside> beside the content (CivicPlus) and count.
    .replace(/<(header|footer)\b[\s\S]*?<\/\1>/gi, " ");
  const folder = committeeFolder(baseUrl);
  const links = extractOutboundLinksWithText(content, baseUrl).filter(({ url, text }) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (!/^https?:$/.test(u.protocol) || SHARE_HOST_RE.test(u.hostname)) return false;
    if (samePage(url, baseUrl)) return false;
    if (documentsOnly && !isDocumentAddress(u)) return false;
    // The site editor's sign-in link carries this page's own address, "budget" and all.
    if (folder !== null && u.search.toLowerCase().includes(folder)) return false;
    let path =
      folder !== null && !isDocumentAddress(u) && u.pathname.toLowerCase().startsWith(folder)
        ? u.pathname.slice(folder.length) + u.search
        : u.pathname + u.search;
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep it encoded
    }
    // "2026budget.pdf": a digit run glued to a word hides the word from \b.
    const address = path
      .replace(/[-_/.+=&?%]+/g, " ")
      .replace(/(\d)([a-z])/gi, "$1 $2")
      .replace(/([a-z])(\d)/gi, "$1 $2");
    // "AUDITOR_REPORT FY2024.pdf": an underscore joins words for \b too.
    return isBudgetDocumentWords(`${text.replace(/_+/g, " ")} ${address}`);
  }).length;
  return (
    links +
    genericBudgetLinks(content, baseUrl, documentsOnly) +
    scriptDownloadLinks(content) +
    fileWidgets(content) +
    embeddedDocuments(content, baseUrl)
  );
}

/**
 * A link that downloads a file by script: the function it calls is named for a download, a file
 * or a document (`javascript:DownloadFile(10276);`, `openDoc(…)`), not a tab or a window.
 */
const SCRIPT_DOWNLOAD_HREF_RE =
  /^\s*javascript:\s*(?:[\w$]+\.)*[\w$]*(download|file|doc)[\w$]*\s*\(/i;

/**
 * A file's address, not a page's: a document extension, or a document center's or download
 * handler's path (CivicPlus `/DocumentCenter/View/123`). In a rendered copy only these count: a
 * site menu or "quick links" widget built by script links pages named "Budget", not files.
 */
const DOCUMENT_PATH_RE =
  /\/(documentcenter\/view|document_center|archivecenter\/viewfile|filestorage|wp-content\/uploads|uploads|files?|docs?|documents?|download|downloads|getfile|showdocument|viewfile)\//i;
function isDocumentAddress(u: URL): boolean {
  return (
    isDocumentUrl(u.pathname) ||
    DOCUMENT_PATH_RE.test(`${u.pathname}/`) ||
    /\b(download|getfile|viewfile|showdocument)\b/i.test(u.search)
  );
}

/**
 * Script download links whose label names a budget document: Tattnall County GA's document
 * center lists "FY 2026 Budget Resolution" as `javascript:DownloadFile(10276);`. Menu toggles
 * (`javascript:void(0)`) do not count.
 */
function scriptDownloadLinks(content: string): number {
  let n = 0;
  for (const m of content.matchAll(ANCHOR_RE)) {
    const href = (m[1] ?? "").replace(/&amp;/gi, "&").replace(/&quot;|&#39;/gi, "'");
    if (!SCRIPT_DOWNLOAD_HREF_RE.test(href)) continue;
    if (isBudgetDocumentWords(textOfHtml(m[2] ?? "").replace(/_+/g, " "))) n++;
  }
  return n;
}

/** A Wix file widget's file name: a button, not a link, that downloads the file. */
const FILE_WIDGET_RE =
  /<[a-z]+\b[^>]{0,300}\bdata-hook\s*=\s*["']file-upload-name["'][^>]{0,300}>([^<]{1,300})</gi;

function fileWidgets(content: string): number {
  let n = 0;
  for (const m of content.matchAll(FILE_WIDGET_RE))
    if (isBudgetDocumentWords(textOfHtml(m[1] ?? "").replace(/[_-]+/g, " "))) n++;
  return n;
}

/** A document shown in the page itself: `<iframe src="…budget.pdf">`, `<embed>`, `<object data>`. */
const EMBED_RE =
  /<(?:iframe|embed|object)\b[^>]{0,2000}?\b(?:src|data)\s*=\s*["']?([^"'\s>]{1,2000})/gi;

function embeddedDocuments(content: string, baseUrl: string): number {
  let n = 0;
  for (const m of content.matchAll(EMBED_RE)) {
    let u: URL;
    try {
      u = new URL((m[1] ?? "").replace(/&amp;/gi, "&"), baseUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || !isDocumentUrl(u.pathname)) continue;
    let path = u.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep it encoded
    }
    const words = path
      .replace(/[-_/.+=&?%]+/g, " ")
      .replace(/(\d)([a-z])/gi, "$1 $2")
      .replace(/([a-z])(\d)/gi, "$1 $2");
    if (isBudgetDocumentWords(words)) n++;
  }
  return n;
}

function isBudgetDocumentWords(words: string): boolean {
  return (
    BUDGET_DOCUMENT_LINK_RE.test(words) &&
    !NOT_BUDGET_DOCUMENT_RE.test(words) &&
    (!BUDGET_EVENT_DOCUMENT_RE.test(words) || BUDGET_BOOK_RE.test(words)) &&
    CATEGORY_RULES.budget_finance.exclude?.test(words) !== true
  );
}

const ANCHOR_RE =
  /<a\b[^>]{0,2000}?\bhref\s*=\s*["']?([^"'\s>]{0,2000})[^>]{0,2000}>([\s\S]{0,200}?)<\/a>/gi;
const textOfHtml = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Links labelled only "Archive Center" or "here" whose sentence names the document: Sibley County
 * MN's "View the Annual Budget in the Archive Center." Only the sentence just before the link.
 */
function genericBudgetLinks(content: string, baseUrl: string, documentsOnly = false): number {
  let n = 0;
  for (const m of content.matchAll(ANCHOR_RE)) {
    if (!GENERIC_LINK_TEXT_RE.test(textOfHtml(m[2] ?? ""))) continue;
    // Only a real link to another page: not mailto:, javascript:, "#" or the page itself.
    let target: URL;
    try {
      target = new URL((m[1] ?? "").replace(/&amp;/gi, "&"), baseUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(target.protocol) || samePage(target.href, baseUrl)) continue;
    if (documentsOnly && !isDocumentAddress(target)) continue;
    // The sentence just before the link, cut at the end of a paragraph, item, heading or line too.
    const before = textOfHtml(
      content
        .slice(Math.max(0, m.index - 400), m.index)
        .replace(/<\/(p|li|h[1-6]|div|td|tr|dd|dt)>|<br\s*\/?>/gi, ". "),
    );
    const sentence = before.split(/[.!?:]\s/).pop() ?? "";
    if (isBudgetDocumentWords(sentence.slice(-160))) n++;
  }
  return n;
}

/**
 * The content check on a page already reduced to its features. Pure. `budgetDocuments`: for a
 * budget page, how many budget document links it has (`budgetDocumentLinks`). An office page —
 * one whose title and first three headings do not name the budget or a financial report ("Treasurer",
 * "Finance Department", "Auditor") — with none is not the budget, whatever its body says.
 * A page that names the budget in its title is left to the content check: in the audit's sample,
 * 8 such correct pages showed no document link in their HTML (documents loaded by script, or
 * links labelled "May 2026 Report"). Omitted (features alone, no links), nothing is checked.
 */
/**
 * A page about one budget event rather than the budget: a notice, hearing, workshop, meeting,
 * agenda or minutes, a news post or a committee's page. By its title and first headings, or by an
 * address in a news, notices, events or blog section or dated like a post (`/2025/08/`).
 */
const BUDGET_EVENT_LEAD_RE =
  /\b(notices?|hearings?|workshops?|meetings?|agendas?|minutes|events?|press releases?|committees?)\b/i;
const BUDGET_EVENT_PATH_RE =
  /\/([\w-]*-)?(news|notices?|events?|calendar|posts?|blog|minutes|agendas?)(-[\w-]*)?(\/|$)|\/(19|20)\d\d\/\d\d?\/(\d\d?\/)?[\w-]*[a-z][\w-]*/i;
/** A budget page that says it has nothing on it yet. */
const NO_DOCUMENTS_RE =
  /\b(no (documents?|files?) (were |have been )?(found|available|posted|uploaded)|will be (added|posted) (as|when) (it|they) (becomes?|are) available)\b/i;
/** How much of the page's text, from its start, the no-documents phrase is looked for in. */
const NO_DOCUMENTS_WINDOW = 400;

/**
 * The page's own subject: its title without the site name ("Budget | Newport News, VA", "Budget -
 * Kanawha County Commission") and its first heading. Lower headings are sections of a real budget
 * page ("Budget Calendar & Public Hearings").
 */
function subjectOf(f: PageFeatures): string {
  const title = f.title.split(/\s[|–—-]\s/)[0] ?? "";
  return [title, f.headings[0] ?? ""].join(" | ");
}

export function judgeFeatures(
  category: VendorCategory,
  url: string,
  f: PageFeatures,
  budgetDocuments?: number,
): VerifyOutcome {
  const outcome = judgeContent(category, url, f);
  const lead = [f.title, ...f.headings.slice(0, 3)].join(" | ");
  // A notice, event, minutes, committee or empty page is the budget only if it links the document
  // (2026-12-02 sample: 10 notices/events/minutes, 8 empty pages, 3 committees among 33 wrong).
  if (
    category === "budget_finance" &&
    budgetDocuments === 0 &&
    outcome.verdict === "confirmed" &&
    (BUDGET_EVENT_LEAD_RE.test(subjectOf(f)) ||
      BUDGET_EVENT_PATH_RE.test(pathnameOf(url)) ||
      NO_DOCUMENTS_RE.test(f.text.slice(0, NO_DOCUMENTS_WINDOW)))
  )
    return { verdict: "rejected", reason: "budget_no_documents" };
  if (
    category === "budget_finance" &&
    budgetDocuments === 0 &&
    outcome.verdict === "confirmed" &&
    // The same lead the soft-404 check reads: a logo <h1> with the site's name comes first.
    !CATEGORY_RULES.budget_finance.strong.test(lead)
  ) {
    // Nothing to read (a script-built page): no answer, never a rejection.
    if (
      f.text.length < MIN_TEXT_CHARS ||
      (f.text.length < JS_SHELL_MAX_CHARS && JS_SHELL_RE.test(f.text))
    )
      return { verdict: "unreadable", reason: "empty_page" };
    return { verdict: "rejected", reason: "budget_office_no_documents" };
  }
  return outcome;
}

function judgeContent(category: VendorCategory, url: string, f: PageFeatures): VerifyOutcome {
  const lead = [f.title, ...f.headings.slice(0, 3)].join(" | ");
  if (SOFT_404_RE.test(lead) && f.text.length < 1500)
    return { verdict: "rejected", reason: "soft_404" };
  const rule = CATEGORY_RULES[category];
  // The page's own title or headings name the category (a scripted page still has its title).
  if (rule.strong.test([f.title, ...f.headings].join(" | ")))
    return { verdict: "confirmed", reason: "heading_match" };
  if (
    f.text.length < MIN_TEXT_CHARS ||
    (f.text.length < JS_SHELL_MAX_CHARS && JS_SHELL_RE.test(f.text))
  )
    return { verdict: "unreadable", reason: "empty_page" };
  const mentions = countMatches(rule.strong, f.text);
  if (mentions >= BODY_MATCH_MIN) return { verdict: "confirmed", reason: "body_match" };
  // The address names the category and the page mentions it: /page/Budgets saying "Adopted Budget".
  if (mentions >= 1 && rule.path.test(pathOf(url)))
    return { verdict: "confirmed", reason: "url_and_body" };
  return { verdict: "rejected", reason: "no_category_content" };
}

// ---------------------------------------------------------------------------------------------
// Recording

export interface VerifyReport {
  /** Settled by the site's earlier refusal, nothing fetched. */
  notAsked?: true;
  locationId: number;
  access: VerifyAccess;
  fetchedAt: string;
  status: number;
  finalUrl: string;
  contentType: string | null;
  body: string;
  /**
   * What a site we call blocked answered, to be able to prove the block later. Kept in R2 and named
   * in the log row only (`wall_r2_key`): never the location's evidence, which says a page was read.
   */
  wallBody?: string | undefined;
  /** `wallBody` was served for robots.txt, with this status: the page itself was not asked for. */
  wallRobotsStatus?: number | undefined;
  /** See VerifyPage.tenantFound; null or absent when not probed. */
  tenantFound?: boolean | null | undefined;
  /** See VerifyPage.homeEcho; null or absent when not compared. */
  homeEcho?: boolean | null | undefined;
  /** See VerifyPage.renderedBody; null or absent when the page was not rendered. */
  renderedBody?: string | null | undefined;
}

type ParseResult =
  | { ok: true; via: string; reports: VerifyReport[] }
  | { ok: false; error: string };

/** Validates POST /admin/essentials/verify: {via, reports: [...]}. */
export function parseVerifyReports(body: unknown): ParseResult {
  if (!isObj(body)) return { ok: false, error: "body must be an object" };
  const via = body["via"];
  const raw = body["reports"];
  if (typeof via !== "string" || !/^[a-z0-9_-]{1,32}$/.test(via))
    return { ok: false, error: "via (short slug) is required" };
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_VERIFY_REPORTS)
    return { ok: false, error: `reports must be an array of 1–${MAX_VERIFY_REPORTS}` };
  const reports: VerifyReport[] = [];
  for (const [i, r] of raw.entries()) {
    if (!isObj(r)) return { ok: false, error: `reports[${i}] must be an object` };
    const id = r["location_id"];
    const access = r["access"];
    const at = r["fetched_at"];
    const status = r["status"];
    const finalUrl = r["final_url"];
    const text = r["body"];
    const type = r["content_type"] ?? null;
    const asked = r["asked"] ?? true;
    if (typeof asked !== "boolean" || (!asked && access !== "blocked_waf"))
      return { ok: false, error: `reports[${i}].asked is false only for a site that refused us` };
    const tenant = r["tenant_found"] ?? null;
    if (tenant !== null && typeof tenant !== "boolean")
      return { ok: false, error: `reports[${i}].tenant_found must be a boolean` };
    const echo = r["home_echo"] ?? null;
    if (echo !== null && typeof echo !== "boolean")
      return { ok: false, error: `reports[${i}].home_echo must be a boolean` };
    const wall = r["wall_body"] ?? null;
    if (wall !== null && (typeof wall !== "string" || access !== "blocked_waf" || !asked))
      return { ok: false, error: `reports[${i}].wall_body is the page of a site that refused us` };
    const robotsStatus = r["wall_robots_status"] ?? null;
    if (robotsStatus !== null && (!Number.isInteger(robotsStatus) || wall === null))
      return { ok: false, error: `reports[${i}].wall_robots_status goes with wall_body, a number` };
    const rendered = r["rendered_body"] ?? null;
    if (rendered !== null && typeof rendered !== "string")
      return { ok: false, error: `reports[${i}].rendered_body must be a string` };
    if (typeof id !== "number" || !Number.isInteger(id))
      return { ok: false, error: `reports[${i}].location_id must be an integer` };
    if (typeof access !== "string" || !(VERIFY_ACCESS as readonly string[]).includes(access))
      return {
        ok: false,
        error: `reports[${i}].access must be one of ${VERIFY_ACCESS.join(", ")}`,
      };
    if (typeof at !== "string" || Number.isNaN(Date.parse(at)))
      return { ok: false, error: `reports[${i}].fetched_at must be an ISO time` };
    if (typeof status !== "number" || typeof finalUrl !== "string" || typeof text !== "string")
      return { ok: false, error: `reports[${i}] needs status, final_url and body` };
    if (type !== null && typeof type !== "string")
      return { ok: false, error: `reports[${i}].content_type must be a string` };
    reports.push({
      locationId: id,
      access: access as VerifyAccess,
      fetchedAt: new Date(at).toISOString(),
      status,
      finalUrl,
      contentType: type,
      body: text.slice(0, MAX_VERIFY_PAGE_CHARS),
      ...(wall === null ? {} : { wallBody: wall }),
      ...(robotsStatus === null ? {} : { wallRobotsStatus: robotsStatus as number }),
      tenantFound: tenant,
      homeEcho: echo,
      renderedBody: rendered === null ? null : rendered.slice(0, MAX_VERIFY_PAGE_CHARS),
      ...(asked ? {} : { notAsked: true as const }),
    });
  }
  return { ok: true, via, reports };
}

export interface EssentialsVerifySummary {
  checked: number;
  /** Reports for locations that are gone, already judged, or of a website no longer current. */
  skipped: number;
  confirmed: number;
  rejected: number;
  unreadable: number;
  /** Fetches that got no answer, logged as attempts (the location stays pending until the last). */
  noAnswer: number;
}

interface PendingRow {
  id: number;
  /** `pending`, or `confirmed` for a recheck (verified_at cleared by requeueLocations). */
  verdict?: string;
  method: string;
  label: string | null;
  host_kind: string;
  government_id: string;
  website_candidate_id: number;
  category: string;
  url: string;
  gov_name: string;
  gov_type: string;
  state: string;
  website_url: string | null;
}

/**
 * Categories the wrong-government guard holds: budget and code, where the 2026-12 audit measured
 * it (88% of its hits were another government's page). Not elections or records: a county's
 * elections office or records request legitimately serves its towns.
 */
export const OTHER_GOVERNMENT_CATEGORIES: readonly VendorCategory[] = [
  "budget_finance",
  "ordinances_code",
];

/** A person's review of a held location (`releaseHeldLocations`): confirmed despite the guard. */
export const ESSENTIALS_REVIEW_FLOW = "essentials_review";

/** One state's governments for the guard, read once per state per call. */
async function stateIndex(
  db: D1Database,
  state: string,
  cache: Map<string, NameIndex>,
): Promise<NameIndex> {
  const hit = cache.get(state);
  if (hit) return hit;
  const { results } = await db
    .prepare(
      `SELECT id, name, gov_type AS govType FROM governments WHERE state = ? AND is_active = 1`,
    )
    .bind(state)
    .all<GovName>();
  const index = new NameIndex(results);
  cache.set(state, index);
  return index;
}

/**
 * Whether a page that passed the content check names another government (other-government.ts),
 * as the guard's `kind:detail`, or null. A location a person already reviewed and released is
 * never held again.
 */
async function otherGovernmentHold(
  db: D1Database,
  loc: PendingRow,
  r: VerifyReport,
  cache: Map<string, NameIndex>,
): Promise<string | null> {
  if (!(OTHER_GOVERNMENT_CATEGORIES as readonly string[]).includes(loc.category)) return null;
  const isHtml = !r.contentType || /html|xml/i.test(r.contentType);
  const f = isHtml && r.access === "ok" ? pageFeatures(r.body) : null;
  const lead = f ? [f.title, ...f.headings.slice(0, 3)].join(" | ") : "";
  const signal = otherGovernment({
    gov: { id: loc.government_id, name: loc.gov_name, govType: loc.gov_type },
    url: loc.url,
    websiteUrl: loc.website_url,
    lead,
    label: loc.label,
    index: await stateIndex(db, loc.state, cache),
  });
  if (signal === null) return null;
  const reviewed = await db
    .prepare(
      `SELECT 1 AS ok FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND status = 'confirmed'
         AND json_extract(detail, '$.location_id') = ? LIMIT 1`,
    )
    .bind(ESSENTIALS_REVIEW_FLOW, loc.government_id, loc.id)
    .first<{ ok: number }>();
  return reviewed ? null : signal;
}

/** Whether a town's meetings page that passed is its county's own (countyMeetingsPage). */
async function countyMeetings(db: D1Database, loc: PendingRow, r: VerifyReport): Promise<boolean> {
  if (loc.category !== "meetings" || loc.gov_type === "county" || r.access !== "ok") return false;
  const county = await db
    .prepare(
      `SELECT w.website_url FROM governments g
       JOIN governments c ON c.state = g.state AND c.gov_type = 'county' AND c.is_active = 1
         AND c.county_name = g.county_name
       JOIN government_websites w ON w.government_id = c.id AND w.status = 'found'
       WHERE g.id = ? LIMIT 1`,
    )
    .bind(loc.government_id)
    .first<{ website_url: string | null }>();
  if (!county?.website_url) return false;
  const f = pageFeatures(r.body);
  return countyMeetingsPage({
    gov: { id: loc.government_id, name: loc.gov_name, govType: loc.gov_type },
    url: r.finalUrl || loc.url,
    websiteUrl: loc.website_url,
    countyUrl: county.website_url,
    text: [f.title, ...f.headings, f.text].join(" | "),
  });
}

/**
 * Records verification reports: the target page raw to R2, the verdict on the location, then
 * the derived government_essentials. A location whose website lane A has since changed is
 * skipped (its rows are stale by construction); so is one already judged.
 */
export async function recordVerifications(
  db: D1Database,
  bucket: R2Bucket,
  reports: readonly VerifyReport[],
  via: string,
  now: () => Date = () => new Date(),
): Promise<EssentialsVerifySummary> {
  const summary: EssentialsVerifySummary = {
    checked: 0,
    skipped: 0,
    confirmed: 0,
    rejected: 0,
    unreadable: 0,
    noAnswer: 0,
  };
  const indexes = new Map<string, NameIndex>();
  for (const r of reports) {
    const loc = await db
      .prepare(
        `SELECT l.id, l.government_id, l.website_candidate_id, l.category, l.url, l.method,
                l.label, l.host_kind, l.verdict, g.name AS gov_name, g.gov_type, g.state,
                w.website_url
         FROM essential_locations l
         JOIN government_websites w ON w.government_id = l.government_id
         JOIN governments g ON g.id = l.government_id
         WHERE l.id = ? AND ${awaitingVerificationSql("l")} AND w.status = 'found'
           AND w.candidate_id = l.website_candidate_id`,
      )
      .bind(r.locationId)
      .first<PendingRow>();
    if (!loc || !(ESSENTIAL_CATEGORIES as readonly string[]).includes(loc.category)) {
      summary.skipped++;
      continue;
    }
    const recheck = loc.verdict === "confirmed";
    if (r.access === "no_answer" && recheck) {
      await recheckAttempt(db, loc, via, "no_answer", 0, summary, now);
      continue;
    }
    if (r.access === "no_answer") {
      const prior = await db
        .prepare(
          `SELECT COUNT(*) n FROM flow_runs
           WHERE flow = ? AND subject_id = ? AND status = 'no_answer'
             AND json_extract(detail, '$.location_id') = ?`,
        )
        .bind(ESSENTIALS_VERIFY_FLOW, loc.government_id, loc.id)
        .first<{ n: number }>();
      const attempt = (prior?.n ?? 0) + 1;
      await recordFlowRun(db, {
        flow: ESSENTIALS_VERIFY_FLOW,
        subjectId: loc.government_id,
        status: "no_answer",
        method: via,
        detail: {
          website_candidate_id: loc.website_candidate_id,
          location_id: loc.id,
          category: loc.category,
          attempt,
        },
      });
      summary.noAnswer++;
      if (attempt >= MAX_VERIFY_TRIES) {
        const at = now().toISOString();
        await db
          .prepare(
            `UPDATE essential_locations SET verdict = 'unreadable', verified_at = ?
             WHERE id = ? AND verdict = 'pending'`,
          )
          .bind(r.fetchedAt, loc.id)
          .run();
        await refreshEssentials(db, loc.government_id, loc.website_candidate_id, at);
        await recordFlowRun(db, {
          flow: ESSENTIALS_VERIFY_FLOW,
          subjectId: loc.government_id,
          status: "unreadable",
          method: via,
          detail: {
            website_candidate_id: loc.website_candidate_id,
            location_id: loc.id,
            category: loc.category,
            reason: "no_answer",
            http_status: 0,
          },
        });
        summary.unreadable++;
      }
      continue;
    }
    const refused = r.access === "blocked_waf" || (r.access === "ok" && isRefusalStatus(r.status));
    // A page that cannot be kept stops the run as before, once the refusal is written down.
    let lost: { error: unknown } | null = null;
    const wallKey = await keepWallPage(bucket, loc, r, via).catch((error: unknown) => {
      lost = { error };
      return null;
    });
    if (!r.notAsked && (refused || (r.access === "ok" && r.status < 500)))
      await noteSiteAnswer(db, {
        url: r.finalUrl || loc.url,
        reader: via === "cron" ? "worker" : "outside",
        refused,
        at: r.fetchedAt,
        status: r.wallRobotsStatus ?? r.status,
        wallKey,
      });
    if (lost !== null) throw (lost as { error: unknown }).error;
    let outcome = checkPage({
      notAsked: r.notAsked,
      category: loc.category as VendorCategory,
      url: loc.url,
      access: r.access,
      status: r.status,
      finalUrl: r.finalUrl,
      contentType: r.contentType ?? undefined,
      body: r.body,
      ownSiteLink: loc.method === "vendor_link",
      method: loc.method,
      label: loc.label,
      hostKind: loc.host_kind,
      tenantFound: r.tenantFound ?? undefined,
      homeEcho: r.homeEcho ?? undefined,
      renderedBody: r.renderedBody ?? undefined,
    });
    // What the rendered page added to the budget guard's count (only sent for a would-be reject).
    const rendered =
      r.renderedBody && loc.category === "budget_finance"
        ? budgetDocumentLinks(r.renderedBody, r.finalUrl || loc.url, { documentsOnly: true })
        : null;
    // A recheck that met the wall learned nothing new: the earlier check stands (recheckWaits).
    if (recheck && outcome.reason === "vendor_page_blocked")
      outcome = { verdict: "unreadable", reason: walledReason(r.access) };
    // A page that passed but is another government's is held for a person (heldLocations).
    const held =
      outcome.verdict === "confirmed" ? await otherGovernmentHold(db, loc, r, indexes) : null;
    if (held !== null) outcome = { verdict: "unreadable", reason: "other_government" };
    else if (outcome.verdict === "confirmed" && (await countyMeetings(db, loc, r)))
      outcome = { verdict: "rejected", reason: "meetings_county_page" };
    const owners = outcome.verdict === "confirmed" ? await ownerPortal(db, bucket, loc) : null;
    if (owners !== null) outcome = { verdict: "rejected", reason: "site_owner_portal" };
    let link: LinkEvidence | null = null;
    if (outcome.reason === "vendor_page_blocked") {
      link = await storedLinkTo(db, bucket, loc.id);
      if (link === null) outcome = { verdict: "unreadable", reason: walledReason(r.access) };
    }
    if (recheck && (await recheckWaits(db, loc, outcome))) {
      await recheckAttempt(db, loc, via, outcome.reason, r.status, summary, now, {
        ...r,
        wallKey,
      });
      await noteForward(db, loc, r, via);
      continue;
    }
    let key: string | null = null;
    // An address carrying an email or a token is not kept, not even in the evidence's metadata
    // (the proposed one, or where a sign-in redirect ended: `?login_hint=<email>`).
    // Nor is a wall's page: `evidence_r2_key` is the location's own page (unopenedSql).
    if (r.body && link === null && !isPrivateUrl(loc.url) && !isPrivateUrl(r.finalUrl)) {
      key = await verifyKey(loc, r.fetchedAt, r.body);
      await bucket.put(key, r.body, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: {
          government_id: loc.government_id,
          website_candidate_id: String(loc.website_candidate_id),
          location_id: String(loc.id),
          category: loc.category,
          url: loc.url,
          final_url: r.finalUrl,
          http_status: String(r.status),
          fetched_at: r.fetchedAt,
          via,
          // The vendor API's answer this verdict rests on, beside the page it could not judge.
          ...(typeof r.tenantFound === "boolean" ? { tenant_found: String(r.tenantFound) } : {}),
          ...(typeof r.homeEcho === "boolean" ? { home_echo: String(r.homeEcho) } : {}),
          ...(r.renderedBody ? { rendered_r2_key: renderedKey(key) } : {}),
        },
      });
      // The rendered copy the verdict also rests on, beside the raw page (never in place of it).
      if (r.renderedBody)
        await bucket.put(renderedKey(key), r.renderedBody, {
          httpMetadata: { contentType: "text/html; charset=utf-8" },
          customMetadata: {
            government_id: loc.government_id,
            location_id: String(loc.id),
            url: loc.url,
            rendered_from: key,
            fetched_at: r.fetchedAt,
            via,
          },
        });
    }
    const at = now().toISOString();
    await db
      .prepare(
        `UPDATE essential_locations SET verdict = ?, verified_at = ?, evidence_r2_key = ?
         WHERE id = ? AND ${awaitingVerificationSql("essential_locations")}`,
      )
      .bind(outcome.verdict, link?.readAt ?? r.fetchedAt, key, loc.id)
      .run();
    await refreshEssentials(db, loc.government_id, loc.website_candidate_id, at);
    await recordFlowRun(db, {
      flow: ESSENTIALS_VERIFY_FLOW,
      subjectId: loc.government_id,
      status: outcome.verdict,
      method: via,
      detail: {
        website_candidate_id: loc.website_candidate_id,
        location_id: loc.id,
        category: loc.category,
        reason: outcome.reason,
        http_status: r.status,
        ...asked(r),
        ...wallLog(r, wallKey),
        ...elsewhere(loc, r.finalUrl),
        ...linkedFrom(link),
        ...(typeof r.tenantFound === "boolean" ? { tenant_found: r.tenantFound } : {}),
        ...(typeof r.homeEcho === "boolean" ? { home_echo: r.homeEcho } : {}),
        ...(rendered !== null ? { rendered_documents: rendered } : {}),
        // Where a redirect led that robots.txt closes, unless its address is one we do not keep.
        ...(r.access === "blocked_robots" && r.finalUrl !== loc.url
          ? { closed_url: isPrivateUrl(r.finalUrl) ? "private" : r.finalUrl }
          : {}),
        ...(held !== null ? { other_government: held } : {}),
        ...(owners !== null ? { site_owner: owners } : {}),
      },
    });
    await noteForward(db, loc, r, via);
    summary.checked++;
    summary[outcome.verdict]++;
  }
  return summary;
}

/**
 * Whether a recheck's answer leaves the confirmed location as it is for now: anything but a
 * rejection on a readable page or the other-government hold; a 404/410 until it has been seen
 * RECHECK_NOT_FOUND_TIMES.
 */
async function recheckWaits(
  db: D1Database,
  loc: PendingRow,
  outcome: VerifyOutcome,
): Promise<boolean> {
  if (outcome.verdict === "confirmed") return false;
  if (outcome.verdict === "unreadable") return outcome.reason !== "other_government";
  if (outcome.reason !== "not_found") return false;
  const seen = await db
    .prepare(
      `SELECT COUNT(*) n FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND status = ?
         AND json_extract(detail, '$.location_id') = ? AND json_extract(detail, '$.reason') = 'not_found'
         AND id > coalesce((SELECT MAX(id) FROM flow_runs
                            WHERE flow = ? AND subject_id = ? AND status = 'requeued'
                              AND json_extract(detail, '$.location_id') = ?), 0)`,
    )
    .bind(
      ESSENTIALS_VERIFY_FLOW,
      loc.government_id,
      RECHECK_RETRY_STATUS,
      loc.id,
      ESSENTIALS_REQUEUE_FLOW,
      loc.government_id,
      loc.id,
    )
    .first<{ n: number }>();
  return (seen?.n ?? 0) + 1 < RECHECK_NOT_FOUND_TIMES;
}

/**
 * One failed attempt at rechecking a confirmed location: logged, the location stays confirmed and
 * queued; after a refusal, or MAX_VERIFY_TRIES attempts since its requeue, it leaves the queue still confirmed,
 * with the verified_at of its last real verification (`kept`).
 */
async function recheckAttempt(
  db: D1Database,
  loc: PendingRow,
  via: string,
  reason: string,
  httpStatus: number,
  summary: EssentialsVerifySummary,
  now: () => Date,
  report: Partial<Pick<VerifyReport, "notAsked" | "finalUrl" | "wallRobotsStatus">> & {
    wallKey?: string | null;
  } = {},
): Promise<void> {
  const prior = await db
    .prepare(
      `SELECT COUNT(*) n FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND status = ?
         AND json_extract(detail, '$.location_id') = ?
         AND id > coalesce((SELECT MAX(id) FROM flow_runs
                            WHERE flow = ? AND subject_id = ? AND status = 'requeued'
                              AND json_extract(detail, '$.location_id') = ?), 0)`,
    )
    .bind(
      ESSENTIALS_VERIFY_FLOW,
      loc.government_id,
      RECHECK_RETRY_STATUS,
      loc.id,
      ESSENTIALS_REQUEUE_FLOW,
      loc.government_id,
      loc.id,
    )
    .first<{ n: number }>();
  const attempt = (prior?.n ?? 0) + 1;
  const detail = {
    website_candidate_id: loc.website_candidate_id,
    location_id: loc.id,
    category: loc.category,
    reason,
    http_status: httpStatus,
    attempt,
    ...asked(report),
    ...wallLog(report, report.wallKey ?? null),
    ...elsewhere(loc, report.finalUrl),
  };
  await recordFlowRun(db, {
    flow: ESSENTIALS_VERIFY_FLOW,
    subjectId: loc.government_id,
    status: RECHECK_RETRY_STATUS,
    method: via,
    detail,
  });
  summary.noAnswer++;
  if (attempt < MAX_VERIFY_TRIES && reason !== "blocked") return;
  // The verified_at the requeue cleared (requeueLocations logs it).
  const last = await db
    .prepare(
      `SELECT json_extract(detail, '$.verified_at') at FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND status = 'requeued'
         AND json_extract(detail, '$.location_id') = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(ESSENTIALS_REQUEUE_FLOW, loc.government_id, loc.id)
    .first<{ at: string | null }>();
  await db
    .prepare(
      `UPDATE essential_locations SET verified_at = ?
       WHERE id = ? AND verdict = 'confirmed' AND verified_at IS NULL`,
    )
    .bind(last?.at ?? now().toISOString(), loc.id)
    .run();
  await recordFlowRun(db, {
    flow: ESSENTIALS_VERIFY_FLOW,
    subjectId: loc.government_id,
    status: RECHECK_KEPT_STATUS,
    method: via,
    detail,
  });
}

/** The log's mark on a page settled by the site's earlier refusal: no request was made. */
const asked = (r: Pick<VerifyReport, "notAsked">): { asked?: false } =>
  r.notAsked ? { asked: false } : {};
/** What a location's unopened page was before its link was looked for. */
const walledReason = (access: VerifyAccess): "blocked_robots" | "blocked" =>
  access === "blocked_robots" ? "blocked_robots" : "blocked";
/** The log's pointer to the stored page of the government's website that has the link. */
const linkedFrom = (link: LinkEvidence | null): { link_page?: LinkEvidence } =>
  link ? { link_page: link } : {};
/** Logs a page of the website's own host that was forwarded to another: maybe the site moved. */
async function noteForward(
  db: D1Database,
  loc: PendingRow,
  r: Pick<VerifyReport, "finalUrl" | "notAsked">,
  via: string,
): Promise<void> {
  const hosts = r.notAsked ? null : forwardedHosts(loc.website_url, loc.url, r.finalUrl);
  if (hosts === null) return;
  await recordFlowRun(db, {
    flow: FORWARDED_FLOW,
    subjectId: loc.government_id,
    status: "page",
    method: via,
    detail: { ...hosts, website_candidate_id: loc.website_candidate_id, location_id: loc.id },
  });
}
/** Where the answer came from, when a redirect led to another site: that one gave it. */
const elsewhere = (loc: PendingRow, finalUrl: string | undefined): { final_url?: string } =>
  finalUrl && siteHostOf(finalUrl) !== siteHostOf(loc.url) && !isPrivateUrl(finalUrl)
    ? { final_url: finalUrl }
    : {};

/** Where the rendered copy of a verified page is kept: beside the raw page's key. */
export function renderedKey(rawKey: string): string {
  return rawKey.replace(/\.html$/, "-rendered.html");
}

/** What the log row says of a block: the kept page, and robots.txt's status when that was refused. */
const wallLog = (r: Pick<VerifyReport, "wallRobotsStatus">, key: string | null) => ({
  ...(key === null ? {} : { wall_r2_key: key }),
  ...(r.wallRobotsStatus === undefined ? {} : { wall_robots_status: r.wallRobotsStatus }),
});

/** Keeps the page a check called a block, apart from any page read; its key, or null for none. */
async function keepWallPage(
  bucket: R2Bucket,
  loc: PendingRow,
  r: VerifyReport,
  via: string,
): Promise<string | null> {
  if (r.access !== "blocked_waf" || r.notAsked || !r.wallBody) return null;
  if (isPrivateUrl(loc.url) || isPrivateUrl(r.finalUrl)) return null;
  const body = r.wallBody.slice(0, MAX_WALL_BODY_CHARS);
  const key = (await verifyKey(loc, r.fetchedAt, body)).replace(/\.html$/, ".wall.html");
  await bucket.put(key, body, {
    httpMetadata: { contentType: "text/html; charset=utf-8" },
    customMetadata: {
      government_id: loc.government_id,
      location_id: String(loc.id),
      url: loc.url,
      final_url: r.finalUrl,
      http_status: String(r.wallRobotsStatus ?? r.status),
      ...(r.wallRobotsStatus === undefined ? {} : { served_for: "robots.txt" }),
      fetched_at: r.fetchedAt,
      via,
    },
  });
  return key;
}

async function verifyKey(loc: PendingRow, fetchedAt: string, body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hex = [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const stamp = fetchedAt.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
  return `essentials/${loc.government_id}/${loc.website_candidate_id}/verify/${stamp}/${loc.id}-${hex}.html`;
}

// ---------------------------------------------------------------------------------------------
// Queue

export interface VerifyQueueItem {
  location_id: number;
  government_id: string;
  website_candidate_id: number;
  category: string;
  url: string;
  /** The government's website (its homepage), for the verify script's homepage-echo check. */
  website_url: string | null;
  /** For the cron only: the site refused us, so the page is settled without asking for it. */
  refused?: true;
}

/**
 * Pending locations of the websites lane A currently stands behind, most populous governments
 * first (the milestones count population too), optionally one state or category at a time.
 * Always the first page: judged locations leave the queue, so no offset is needed. A location
 * that has had no-answer attempts sorts after every fresh one, so dead hosts sink instead of
 * filling the top of every page.
 *
 * `reader` is who will ask. A session (the default) never gets a page of a site or a vendor that
 * refused us; the cron gets them marked `refused` and settles them without asking.
 *
 * Pages on a server that asks for a longer Crawl-delay than a pass can wait go only to a session that
 * asks for them (`slowSites`), and it gets nothing else: anyone else would call them unreadable.
 */
export async function verifyQueue(
  db: D1Database,
  opts: {
    limit?: number;
    state?: string | null;
    category?: string | null;
    /** Leave out budget pages the cron held for the browser (`render_held`, last 7 days): it cannot judge them. */
    skipRenderHeld?: boolean;
    reader?: SiteReader;
    /** Only the pages of a vendor that asks for a long Crawl-delay (slowSiteDelayMs); else none. */
    slowSites?: boolean;
    now?: Date;
  } = {},
): Promise<VerifyQueueItem[]> {
  const reader = opts.reader ?? "outside";
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), MAX_VERIFY_QUEUE);
  // Never handed out for fetching: a sign-in page or an address carrying an email or a token
  // (refusedUrl; such a pending row predates the rule: reject it with essentials-requeue --reject).
  // They are skipped page by page, so rows behind them are still served and an empty answer means
  // nothing is left to fetch (the wave reads an empty pass as done).
  const held = opts.skipRenderHeld
    ? `AND NOT EXISTS (SELECT 1 FROM flow_runs h
                WHERE h.flow = 'essentials_verify' AND h.subject_id = l.government_id
                  AND h.status = 'render_held' AND json_extract(h.detail, '$.location_id') = l.id
                  AND h.ran_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days'))`
    : "";
  const out: VerifyQueueItem[] = [];
  // The cron settles what it may not ask for, so its first rows are enough.
  const page = reader === "outside" ? Math.max(limit, QUEUE_PAGE) : limit;
  let into: SiteAnswers | undefined;
  for (let offset = 0; out.length < limit; offset += page) {
    const { results } = await db
      .prepare(
        `SELECT l.id AS location_id, l.government_id, l.website_candidate_id, l.category, l.url,
                w.website_url
         FROM essential_locations l
         CROSS JOIN government_websites w ON w.government_id = l.government_id
         CROSS JOIN governments g ON g.id = l.government_id
         WHERE ${awaitingVerificationSql("l")} AND w.status = 'found'
           AND w.candidate_id = l.website_candidate_id
           AND g.is_active = 1 AND (?1 IS NULL OR g.state = ?1) AND (?2 IS NULL OR l.category = ?2)
           ${held}
         ORDER BY (SELECT COUNT(*) FROM flow_runs f
                   WHERE f.flow = 'essentials_verify' AND f.subject_id = l.government_id
                     AND f.status IN ('no_answer', '${RECHECK_RETRY_STATUS}')
                     AND json_extract(f.detail, '$.location_id') = l.id),
                  g.population DESC, l.government_id, l.id
         LIMIT ?3 OFFSET ?4`,
      )
      .bind(opts.state ?? null, opts.category ?? null, page, offset)
      .all<VerifyQueueItem>();
    const answers = await loadSiteAnswers(
      db,
      results.map((r) => r.government_id),
      into ? { into } : { everywhere: reader === "outside" },
    );
    into = answers;
    for (const r of results) {
      if (out.length === limit) break;
      if (refusedUrl(r.url) !== null) continue;
      if ((slowSiteDelayMs(r.url) !== null) !== (opts.slowSites ?? false)) continue;
      const refused = isWorkerBlocked(r.url) || answers.refusal(r.url, reader, now) !== null;
      if (!refused) out.push(r);
      else if (reader === "worker") out.push({ ...r, refused: true });
    }
    if (results.length < page) break;
  }
  return out;
}

/** Most locations one page of `locationsOnHost` returns. */
export const MAX_HOST_LOCATIONS = 500;
const MAX_HOST_SCANS = 20;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export interface HostLocation {
  location_id: number;
  government_id: string;
  website_candidate_id: number;
  category: string;
  url: string;
  method: string;
  label: string | null;
  host_kind: string;
  verdict: string;
  verified_at: string | null;
  /** 1 when the location's website is the government's current found one (it counts). */
  current: number;
}

type HostQueryParse =
  | { ok: true; host: string; verdict: EssentialVerdict | null; afterId: number; limit: number }
  | { ok: false; error: string };

const LOCATION_VERDICTS: readonly EssentialVerdict[] = [
  "pending",
  "confirmed",
  "rejected",
  "unreadable",
];

/** Validates GET /admin/essentials/locations?host=legistar.com&verdict=confirmed&after_id&limit. */
export function parseHostQuery(q: Record<string, string | undefined>): HostQueryParse {
  const host = q["host"]?.toLowerCase() ?? "";
  if (!HOST_RE.test(host) || host.length > 253)
    return { ok: false, error: "host must be a domain name such as legistar.com" };
  const verdict = q["verdict"] ?? null;
  if (verdict !== null && !(LOCATION_VERDICTS as readonly string[]).includes(verdict))
    return { ok: false, error: `verdict must be one of ${LOCATION_VERDICTS.join(", ")}` };
  const afterId = Number(q["after_id"] ?? "0");
  const limit = Number(q["limit"] ?? String(MAX_HOST_LOCATIONS));
  if (!Number.isInteger(afterId) || afterId < 0 || !Number.isInteger(limit) || limit < 1)
    return { ok: false, error: "after_id and limit must be non-negative integers" };
  return {
    ok: true,
    host,
    verdict: verdict as EssentialVerdict | null,
    afterId,
    limit: Math.min(limit, MAX_HOST_LOCATIONS),
  };
}

/**
 * Read-only: the locations whose address is on `host` or one of its subdomains (an audit after a
 * rule change, e.g. every confirmed Legistar page), in id order. Paged: pass `next` back as
 * `afterId` until it is null.
 */
export async function locationsOnHost(
  db: D1Database,
  opts: { host: string; verdict?: EssentialVerdict | null; afterId?: number; limit?: number },
): Promise<{ items: HostLocation[]; next: number | null }> {
  const limit = Math.min(Math.max(opts.limit ?? MAX_HOST_LOCATIONS, 1), MAX_HOST_LOCATIONS);
  const host = opts.host.toLowerCase();
  // A coarse text match narrows the scan; the exact host test below drops "notlegistar.com" and
  // addresses that only carry the name in a path or query.
  const out: HostLocation[] = [];
  let after = opts.afterId ?? 0;
  // A broad host's text match can hit many other rows: at most MAX_HOST_SCANS queries a request,
  // then `next` hands the scan back to the caller.
  for (let scans = 1; ; scans++) {
    const { results } = await db
      .prepare(
        `SELECT l.id AS location_id, l.government_id, l.website_candidate_id, l.category, l.url,
                l.method, l.label, l.host_kind, l.verdict, l.verified_at,
                CASE WHEN w.status = 'found' AND w.candidate_id = l.website_candidate_id
                     THEN 1 ELSE 0 END AS current
         FROM essential_locations l
         LEFT JOIN government_websites w ON w.government_id = l.government_id
         WHERE l.id > ?1 AND instr(lower(l.url), ?2) > 0 AND (?3 IS NULL OR l.verdict = ?3)
         ORDER BY l.id
         LIMIT ?4`,
      )
      .bind(after, host, opts.verdict ?? null, limit)
      .all<HostLocation>();
    for (const r of results) {
      after = r.location_id;
      let h = "";
      try {
        h = new URL(r.url).hostname.toLowerCase();
      } catch {
        // not an address: never on the host
      }
      if (h === host || h.endsWith(`.${host}`)) out.push(r);
      if (out.length === limit) break;
    }
    // The scan is done when a page comes back short; otherwise `next` resumes after the last row
    // read (a page can hold fewer than `limit` items when the text match also hit other hosts).
    if (out.length === limit) return { items: out, next: after };
    if (results.length < limit) return { items: out, next: null };
    if (scans >= MAX_HOST_SCANS) return { items: out, next: after };
  }
}

// ---------------------------------------------------------------------------------------------
// Re-judging

/** Most locations one requeue or reject request may name. */
export const MAX_REQUEUE_LOCATIONS = 200;
export const ESSENTIALS_REQUEUE_FLOW = "essentials_requeue";
const REQUEUE_REASON_RE = /^[a-z0-9][a-z0-9_:.-]{0,79}$/;

type RequeueParse =
  | { ok: true; reason: string; locationIds: number[] }
  | { ok: false; error: string };

/** Validates POST /admin/essentials/{requeue,reject}: {reason, location_ids}. */
export function parseRequeue(body: unknown): RequeueParse {
  if (!isObj(body)) return { ok: false, error: "body must be an object" };
  const reason = body["reason"];
  const ids = body["location_ids"];
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason))
    return { ok: false, error: "reason (short slug) is required" };
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_REQUEUE_LOCATIONS ||
    !ids.every((i) => typeof i === "number" && Number.isInteger(i))
  )
    return { ok: false, error: `location_ids must be 1–${MAX_REQUEUE_LOCATIONS} integers` };
  return { ok: true, reason, locationIds: [...new Set(ids as number[])] };
}

/**
 * Sends judged locations back to pending so the next verification re-judges them (the rules
 * changed, a site was fixed). The raw page stays in R2; the log keeps why. A location of a
 * website lane A has since changed is left alone.
 */
export async function requeueLocations(
  db: D1Database,
  locationIds: readonly number[],
  reason: string,
  now: () => Date = () => new Date(),
): Promise<{ requeued: number; skipped: number }> {
  let requeued = 0;
  for (const id of locationIds) {
    const loc = await db
      .prepare(
        `SELECT l.government_id, l.website_candidate_id, l.verdict, l.url, l.verified_at
         FROM essential_locations l
         JOIN government_websites w ON w.government_id = l.government_id
         WHERE l.id = ? AND w.status = 'found' AND w.candidate_id = l.website_candidate_id`,
      )
      .bind(id)
      .first<{
        government_id: string;
        website_candidate_id: number;
        verdict: string;
        url: string;
        verified_at: string | null;
      }>();
    // A refused address goes nowhere near a fetch again: reject it instead (--reject).
    if (
      !loc ||
      loc.verdict === "pending" ||
      loc.verified_at === null ||
      refusedUrl(loc.url) !== null
    )
      continue;
    if (loc.verdict === "confirmed") {
      // A recheck: still confirmed and published while it waits (awaitingVerificationSql); only a
      // definite answer changes it (recordVerifications).
      await db
        .prepare(
          `UPDATE essential_locations SET verified_at = NULL WHERE id = ? AND verdict = 'confirmed'`,
        )
        .bind(id)
        .run();
    } else {
      await db
        .prepare(
          `UPDATE essential_locations SET verdict = 'pending', verified_at = NULL,
             evidence_r2_key = NULL WHERE id = ?`,
        )
        .bind(id)
        .run();
      await refreshEssentials(db, loc.government_id, loc.website_candidate_id, now().toISOString());
    }
    await recordFlowRun(db, {
      flow: ESSENTIALS_REQUEUE_FLOW,
      subjectId: loc.government_id,
      status: "requeued",
      method: reason,
      detail: {
        location_id: id,
        was: loc.verdict,
        ...(loc.verified_at ? { verified_at: loc.verified_at } : {}),
      },
    });
    requeued++;
  }
  return { requeued, skipped: locationIds.length - requeued };
}

export const ESSENTIALS_REJECT_FLOW = "essentials_reject";

/**
 * An audit found a judged location wrong (a stronger model or a hand check): set it `rejected`
 * so it stops counting, keep the row and its page, log why. Like requeue, a location of a website
 * lane A has since changed is left alone, and an already-rejected one is skipped.
 */
export async function rejectLocations(
  db: D1Database,
  locationIds: readonly number[],
  reason: string,
  now: () => Date = () => new Date(),
): Promise<{ rejected: number; skipped: number }> {
  let rejected = 0;
  for (const id of locationIds) {
    const loc = await db
      .prepare(
        `SELECT l.government_id, l.website_candidate_id, l.verdict
         FROM essential_locations l
         JOIN government_websites w ON w.government_id = l.government_id
         WHERE l.id = ? AND w.status = 'found' AND w.candidate_id = l.website_candidate_id`,
      )
      .bind(id)
      .first<{ government_id: string; website_candidate_id: number; verdict: string }>();
    if (!loc || loc.verdict === "rejected") continue;
    const at = now().toISOString();
    await db
      .prepare(`UPDATE essential_locations SET verdict = 'rejected', verified_at = ? WHERE id = ?`)
      .bind(at, id)
      .run();
    await refreshEssentials(db, loc.government_id, loc.website_candidate_id, at);
    await recordFlowRun(db, {
      flow: ESSENTIALS_REJECT_FLOW,
      subjectId: loc.government_id,
      status: "rejected",
      method: reason,
      detail: { location_id: id, was: loc.verdict },
    });
    rejected++;
  }
  return { rejected, skipped: locationIds.length - rejected };
}

/** Each one may read every stored page of a crawl. */
export const MAX_REJUDGE_LOCATIONS = 50;

/**
 * Rejudge for locations left `unreadable` behind a vendor's wall before the rule in `checkPage`
 * (vendor_page_blocked) covered them: the government's own site links to a portal that names it and
 * the vendor walled us, then or on an earlier visit. No re-fetch is needed (the stored reason says it
 * was a wall); each whose stored page has the link is confirmed with the same reason a fresh
 * verification would give, and logged. Paged by `afterId`
 * (the ones that do not qualify stay unreadable and must not be offered again). `dryRun` only counts.
 */
export async function rejudgeWalledVendorLocations(
  db: D1Database,
  bucket: R2Bucket,
  opts: { afterId?: number; limit?: number; reason: string; dryRun?: boolean },
  now: () => Date = () => new Date(),
): Promise<{ confirmed: number; skipped: number; next: number | null }> {
  const limit = Math.min(Math.max(opts.limit ?? MAX_REJUDGE_LOCATIONS, 1), MAX_REJUDGE_LOCATIONS);
  const { results } = await db
    .prepare(
      `SELECT l.id, l.government_id, l.website_candidate_id, l.category, l.url, l.label,
              g.name AS gov_name, g.gov_type, g.state, w.website_url
       FROM essential_locations l
       JOIN government_websites w ON w.government_id = l.government_id
         AND w.status = 'found' AND w.candidate_id = l.website_candidate_id
       JOIN governments g ON g.id = l.government_id
       WHERE l.id > ? AND l.verdict = 'unreadable' AND l.method = 'vendor_link'
         -- Its last check: a page we could read since is no walled one.
         AND EXISTS (SELECT 1 FROM flow_runs f
                     WHERE f.id = (SELECT MAX(v.id) FROM flow_runs v
                                   WHERE v.flow = ? AND v.subject_id = l.government_id
                                     AND json_extract(v.detail, '$.location_id') = l.id)
                       AND f.status = 'unreadable'
                       AND json_extract(f.detail, '$.reason') IN ('blocked', 'blocked_robots')
                       -- Closed where a redirect led, not at the vendor's own address (checkPage).
                       AND json_extract(f.detail, '$.closed_url') IS NULL
                       AND json_extract(f.detail, '$.final_url') IS NULL)
       ORDER BY l.id LIMIT ?`,
    )
    .bind(opts.afterId ?? 0, ESSENTIALS_VERIFY_FLOW, limit)
    .all<{
      id: number;
      government_id: string;
      website_candidate_id: number;
      category: string;
      url: string;
      label: string | null;
      gov_name: string;
      gov_type: string;
      state: string;
      website_url: string | null;
    }>();
  let confirmed = 0;
  const indexes = new Map<string, NameIndex>();
  for (const loc of results) {
    if (
      !(ESSENTIAL_CATEGORIES as readonly string[]).includes(loc.category) ||
      vendorStanding(loc.category as VendorCategory, loc.url) !== "portal" ||
      // A walled sign-in page (an ecode360 login link) is no portal, as in checkPage.
      refusedUrl(loc.url) !== null
    )
      continue;
    // Another government's tenant stays unreadable: verify it again to have it held for review.
    if (
      (OTHER_GOVERNMENT_CATEGORIES as readonly string[]).includes(loc.category) &&
      otherGovernment({
        gov: { id: loc.government_id, name: loc.gov_name, govType: loc.gov_type },
        url: loc.url,
        websiteUrl: loc.website_url,
        lead: "",
        label: loc.label,
        index: await stateIndex(db, loc.state, indexes),
      }) !== null
    )
      continue;
    if (await ownerPortal(db, bucket, { ...loc, method: "vendor_link" })) continue;
    const link = await storedLinkTo(db, bucket, loc.id);
    if (link === null) continue;
    confirmed++;
    if (opts.dryRun) continue;
    const at = now().toISOString();
    await db
      .prepare(
        `UPDATE essential_locations SET verdict = 'confirmed', verified_at = ?, evidence_r2_key = NULL
         WHERE id = ? AND verdict = 'unreadable'`,
      )
      .bind(link.readAt, loc.id)
      .run();
    await refreshEssentials(db, loc.government_id, loc.website_candidate_id, at);
    await recordFlowRun(db, {
      flow: ESSENTIALS_VERIFY_FLOW,
      subjectId: loc.government_id,
      status: "confirmed",
      method: opts.reason,
      detail: {
        website_candidate_id: loc.website_candidate_id,
        location_id: loc.id,
        category: loc.category,
        reason: "vendor_page_blocked",
        was: "unreadable",
        asked: false,
        ...linkedFrom(link),
      },
    });
  }
  const last = results[results.length - 1];
  return {
    confirmed,
    skipped: results.length - confirmed,
    next: results.length === limit && last ? last.id : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Held for review (the wrong-government guard)

export const MAX_HELD_LOCATIONS = 200;

export interface HeldLocation {
  location_id: number;
  government_id: string;
  name: string;
  state: string;
  category: string;
  url: string;
  label: string | null;
  /** The guard's `kind:detail` (other-government.ts), from the verification's log. */
  signal: string | null;
}

/** The latest verify log entry of a location, as a correlated subquery on `l`. */
const LAST_VERIFY = (field: string) =>
  `(SELECT json_extract(f.detail, '$.${field}') FROM flow_runs f
    WHERE f.flow = '${ESSENTIALS_VERIFY_FLOW}' AND f.subject_id = l.government_id
      AND json_extract(f.detail, '$.location_id') = l.id
    ORDER BY f.id DESC LIMIT 1)`;

/**
 * Locations the wrong-government guard held (unreadable, reason other_government) on current
 * websites, in id order, for a person to review: release the right ones (releaseHeldLocations),
 * reject the rest (rejectLocations). Paged by `afterId`; `next` is null on the last page.
 */
export async function heldLocations(
  db: D1Database,
  opts: { afterId?: number; limit?: number } = {},
): Promise<{ items: HeldLocation[]; next: number | null }> {
  const limit = Math.min(Math.max(opts.limit ?? MAX_HELD_LOCATIONS, 1), MAX_HELD_LOCATIONS);
  const { results } = await db
    .prepare(
      `SELECT l.id AS location_id, l.government_id, g.name, g.state, l.category, l.url, l.label,
              ${LAST_VERIFY("other_government")} AS signal
       FROM essential_locations l
       JOIN government_websites w ON w.government_id = l.government_id
         AND w.status = 'found' AND w.candidate_id = l.website_candidate_id
       JOIN governments g ON g.id = l.government_id
       WHERE l.id > ? AND l.verdict = 'unreadable' AND ${LAST_VERIFY("reason")} = 'other_government'
       ORDER BY l.id LIMIT ?`,
    )
    .bind(opts.afterId ?? 0, limit)
    .all<HeldLocation>();
  const last = results[results.length - 1];
  return { items: results, next: results.length === limit && last ? last.location_id : null };
}

/**
 * A person read a held page and found it the government's own (the owner side of a shared
 * address, a joint town-and-village page): confirm it, and log the review so a later
 * re-verification does not hold it again. Only locations the guard held are touched.
 */
export async function releaseHeldLocations(
  db: D1Database,
  locationIds: readonly number[],
  reason: string,
  now: () => Date = () => new Date(),
): Promise<{ released: number; skipped: number }> {
  let released = 0;
  for (const id of locationIds) {
    const loc = await db
      .prepare(
        `SELECT l.government_id, l.website_candidate_id, l.category
         FROM essential_locations l
         JOIN government_websites w ON w.government_id = l.government_id
         WHERE l.id = ? AND l.verdict = 'unreadable' AND w.status = 'found'
           AND w.candidate_id = l.website_candidate_id
           AND ${LAST_VERIFY("reason")} = 'other_government'`,
      )
      .bind(id)
      .first<{ government_id: string; website_candidate_id: number; category: string }>();
    if (!loc) continue;
    const at = now().toISOString();
    await db
      .prepare(
        `UPDATE essential_locations SET verdict = 'confirmed', verified_at = ?
         WHERE id = ? AND verdict = 'unreadable'`,
      )
      .bind(at, id)
      .run();
    await refreshEssentials(db, loc.government_id, loc.website_candidate_id, at);
    await recordFlowRun(db, {
      flow: ESSENTIALS_REVIEW_FLOW,
      subjectId: loc.government_id,
      status: "confirmed",
      method: reason,
      detail: { location_id: id, category: loc.category, was: "unreadable" },
    });
    released++;
  }
  return { released, skipped: locationIds.length - released };
}
