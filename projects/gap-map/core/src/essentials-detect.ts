/**
 * Where does each civic essential live on a government's website? The cheap layers, from
 * links already in hand: a vendor link (VENDOR_FINGERPRINTS), a recognisable link label
 * ("Agendas & Minutes"), a telling URL path (/agendacenter), or a sitemap path. Pure: the
 * caller fetches pages (robots-checked) and passes their links; this only reads them.
 *
 * Calibrated on the lane-B pilot (docs/lanes/civic-essentials.md): a hand-checked sample of
 * 50 governments is the fixture in `__tests__/essentials-pilot.test.ts`.
 * @module
 */
import type { OutboundLink } from "./html.js";
import { refusedUrl } from "./refused-urls.js";
import { VENDOR_FINGERPRINTS, VENDOR_PATTERNS, vendorStanding } from "./vendors.js";
import type { VendorCategory } from "./vendors.js";

export const ESSENTIAL_CATEGORIES = Object.keys(VENDOR_FINGERPRINTS) as VendorCategory[];

/** How a location was detected, strongest first. */
export const DETECT_METHODS = [
  "vendor_link",
  "module_path",
  "strong_label",
  "weak_label",
  "url_path",
  "sitemap_path",
] as const;
export type DetectMethod = (typeof DETECT_METHODS)[number];

export const METHOD_SCORE: Record<DetectMethod, number> = {
  vendor_link: 0.9,
  module_path: 0.88,
  strong_label: 0.85,
  weak_label: 0.6,
  url_path: 0.55,
  sitemap_path: 0.5,
};

/** A link to one item (a PDF, one agenda, one event, one post) is not the category's page. */
const ITEM_PENALTY = 0.35;
const ITEM_URL_RE =
  /\.(pdf|docx?|xlsx?|csv|jpe?g|png)(\?|$)|\/documentcenter\/view\/|\/wp-content\/uploads\/|\/uploads\/|\/event\/|\/events?\/\d|\/calendar\.aspx\?eid=|\/(19|20)\d\d[/-]\d\d?[/-]|\/blog\/|\/post\/|[?&](aid|did|eid|rid|newsid|articleid)=\d+/i;

/** A link to a narrower page than the category's own (a year, one permit, a news post, a state portal). */
const NARROW_PENALTY = 0.25;
const STATE_PORTAL_PENALTY = 0.35;

/** `/news/some-post`, `/announcements/…`: a post inside a news section, not the section's listing. */
/**
 * Inside a code vendor: ecode360's numeric ids (`/11767308`) name one chapter or document, the
 * code itself is `/BU1237`; Municode's `munidocs` are common documents, not the code.
 */
const VENDOR_ITEM_RE = /ecode360\.com\/\d+(\/|$)|municode\.com\/[^/]+\/[^/]+\/munidocs/i;
const NEWS_POST_RE =
  /^\/(news[\w-]*|announcements?|articles?|press[-_]?releases?|blog|posts?|events?|stories)\/[^/]+/;
/** A year in the label or the last path segment: one year's budget, one election, one set of minutes. */
const YEAR_RE = /(^|[^\d])(19|20)\d\d([^\d]|$)/;
/**
 * One kind of permit or license among many: the building / permitting page is the category's page.
 * Verification rejects a page about one of them (`namesOnePermitKind`, reason `single_permit`):
 * the 2026-12-09 redetect hand check confirmed parking, commercial vehicle, manure storage, heavy
 * load and dumpster permit pages as towns' permits locations.
 */
const NARROW_PERMIT_RE =
  /\b(burn|hvac|dog|fireworks?|sign(?! ?up\b)|tent|parade|special event|liquor|alcohol|well|septic|fence|pool|solicit\w*|peddler|garage sale|yard sale|film|encroachment|excavation|water meter|firearm|concealed|marriage|fishing|hunting|cemetery|parking|vehicles?|manure|heavy load|oversized?|overweight|dumpsters?|roll[- ]?off|raffles?|bingo|taxi\w*|food trucks?|block party|golf carts?|alarms?|noise|driveways?|culverts?|street (opening|cut)|road cut|curb cut|dock|mooring|shellfish|clamming|hawkers?|door[- ]to[- ]door|kennels?|chickens?|livestock|blasting|open fires?|recreational fires?|(?<!(&|and|\/|,) )fire(?= permits?\b)|burial|interment|pistol|handguns?|dredge|dredge (and|&) fill)\b[^.]{0,30}\b(permits?|licen[sc]es?)\b/i;

/**
 * Kinds only verification knows (blind read of 2026-12-24: a burning and a stormwater permit page passed
 * as the permits page). Not in `NARROW_PERMIT_RE`, which also steers the crawl's choice of link: the
 * hand-checked pilot counts one village's open-burning page as its permits page, and that floor
 * stays. In a list ("Building and Burning Permits", "Stormwater, Grading and Driveway Permits") it is
 * one of several.
 */
const NARROW_PERMIT_VERIFY_RE =
  /(?<![&,/] ?|\b(?:and|or) )\b(burning|storm ?water)\b(?! ?[,/]| ?(?:&|and|or) (?!permit))[^.]{0,30}\b(?:permit(?:s|ting)?|licen[sc]es?)\b/i;

/**
 * Whether a label, title or heading names one kind of permit or license (`NARROW_PERMIT_RE`,
 * `NARROW_PERMIT_VERIFY_RE`).
 */
export function namesOnePermitKind(text: string): boolean {
  return NARROW_PERMIT_RE.test(text) || NARROW_PERMIT_VERIFY_RE.test(text);
}

/** The kind of permit a label, title or heading names ("parking"), lowercased; null if none. */
export function permitKind(text: string): string | null {
  const m = NARROW_PERMIT_RE.exec(text) ?? NARROW_PERMIT_VERIFY_RE.exec(text);
  return (
    m?.[1]
      ?.toLowerCase()
      .replace(/^burning$/, "burn")
      .replace(/^storm water$/, "stormwater")
      .replace(/s$/, "") ?? null
  );
}

/**
 * Part of a code, not the code: the zoning title alone, one topic's ordinance ("Dog Ordinance"), or
 * a hearing notice about an amendment. A small penalty: the code of ordinances wins when the page
 * links both (Hampton links Municode's zoning title and its code of ordinances); alone, it still
 * stands.
 */
const PART_OF_CODE_PENALTY = 0.05;
const PART_OF_CODE_RE =
  /\bzoning\b|\b(public hearing|notice|amendments?|proposed|draft)\b|^(?!.*\b(code|codified|general|zoning)\b).*\b[a-z]+ ordinance\b(?!s)/i;
/**
 * Budget: a committee or board's page (its meetings) and the treasurer's office (taxes and staff)
 * are less likely the budget than a finance or budget page. Graded on production verdicts
 * (2026-11-26): "Treasurer" weak picks confirmed 311 / rejected 649, "Finance" 1,042 / 269.
 */
/** Below a finance department's weak label, even with a path bonus (0.88 - 0.3 < 0.63). */
const BUDGET_BODY_PENALTY = 0.3;
const BUDGET_BODY_RE = /\b(committees?|commissions?|board)\b/i;
/** The body that holds the budget: Oregon's budget committee, a Connecticut board of finance. */
const BUDGET_OWN_BODY_RE = /\bbudgets?\b|\bboard of finance\b/i;
/** An office, not its budget: the treasurer's or a fiscal officer's page is mostly taxes and staff. */
const TREASURER_RE = /\b(treasurer|fiscal offic(e|er))/i;
const BUDGET_WORD_RE = /\b(budgets?|financ\w*|audits?)\b/i;

/** A records page about the people or the fees, not the request: "FOIA Officers", "FOIA Fee Schedule". */
const RECORDS_SIDE_RE =
  /\b(officers?|coordinators?|contacts?|fees?|fee schedule|summary|summaries)\b/i;

const STATE_NAMES = [
  "alabama",
  "alaska",
  "arizona",
  "arkansas",
  "california",
  "colorado",
  "connecticut",
  "delaware",
  "florida",
  "georgia",
  "hawaii",
  "idaho",
  "illinois",
  "indiana",
  "iowa",
  "kansas",
  "kentucky",
  "louisiana",
  "maine",
  "maryland",
  "massachusetts",
  "michigan",
  "minnesota",
  "mississippi",
  "missouri",
  "montana",
  "nebraska",
  "nevada",
  "newhampshire",
  "newjersey",
  "newmexico",
  "newyork",
  "northcarolina",
  "northdakota",
  "ohio",
  "oklahoma",
  "oregon",
  "pennsylvania",
  "rhodeisland",
  "southcarolina",
  "southdakota",
  "tennessee",
  "texas",
  "utah",
  "vermont",
  "virginia",
  "washington",
  "westvirginia",
  "wisconsin",
  "wyoming",
];
/** USPS codes of the states and DC: `registertovotenv.gov` names Nevada. */
export const STATE_CODES =
  "al|ak|az|ar|ca|co|ct|de|dc|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy";
/** michigan.gov, pavoterservices.pa.gov, myvote.wi.gov, sos.state.tx.us: a state, not a local office. */
export const STATE_HOST_RE = new RegExp(
  `(^|\\.)(${STATE_NAMES.join("|")}|[a-z]{2})\\.gov$|(^|\\.)state\\.[a-z]{2}\\.us$|(^|\\.)sos\\.` +
    // voteidaho.gov, registertovotenv.gov, govotecolorado.gov, ohiovotes.gov: a state's voter portal
    // (anchored, so a county board such as voteloraincountyohio.gov is not one).
    `|(^|\\.)(go|my|register(to)?)?vote(${STATE_NAMES.join("|")}|${STATE_CODES})\\.gov$` +
    `|(^|\\.)(${STATE_NAMES.join("|")})(votes|elections)\\.gov$`,
  "i",
);

/**
 * How much less a link is likely to be the category's own page than another link would be.
 * Graded on the audit of the 646-site run (`__tests__/fixtures/essentials-audit.json`): its
 * "weak" locations were single news posts, one year's page, one permit among many, and state
 * voter portals. `siteHost` is the government's own host (a site that is itself a state's is
 * not penalised for linking to it).
 */
export function linkPenalty(
  category: VendorCategory,
  url: string,
  text: string,
  siteHost?: string,
): number {
  const u = parse(url);
  if (!u) return 0;
  const path = pathOf(u);
  const label = text.trim();
  let penalty = 0;
  if (ITEM_URL_RE.test(path) || VENDOR_ITEM_RE.test(`${u.hostname}${u.pathname}`))
    penalty = Math.max(penalty, ITEM_PENALTY);
  if (NEWS_POST_RE.test(u.pathname.toLowerCase())) penalty = Math.max(penalty, ITEM_PENALTY);
  const lastSegment = decodeURIComponentSafe(u.pathname.split("/").filter(Boolean).pop() ?? "");
  if (YEAR_RE.test(label) || YEAR_RE.test(lastSegment)) penalty = Math.max(penalty, NARROW_PENALTY);
  if (
    category === "permits_licensing" &&
    (NARROW_PERMIT_RE.test(label) || NARROW_PERMIT_RE.test(lastSegment.replace(/[-_]+/g, " ")))
  )
    penalty = Math.max(penalty, NARROW_PENALTY);
  const words = `${label} ${lastSegment.replace(/[-_]+/g, " ")}`;
  // The label alone: "Ordinances" at /ordinance must not read as "<topic> ordinance".
  if (
    category === "ordinances_code" &&
    (PART_OF_CODE_RE.test(label) || /\bzoning\b/i.test(lastSegment.replace(/[-_]+/g, " ")))
  )
    penalty = Math.max(penalty, PART_OF_CODE_PENALTY);
  if (
    category === "budget_finance" &&
    BUDGET_BODY_RE.test(label) &&
    !BUDGET_OWN_BODY_RE.test(label)
  )
    penalty = Math.max(penalty, BUDGET_BODY_PENALTY);
  if (category === "budget_finance" && TREASURER_RE.test(label) && !BUDGET_WORD_RE.test(label))
    penalty = Math.max(penalty, PART_OF_CODE_PENALTY);
  if (category === "public_records" && RECORDS_SIDE_RE.test(words))
    penalty = Math.max(penalty, PART_OF_CODE_PENALTY);
  // A state's page is not the local office: its voter portal for elections, its licensing or
  // permit pages for permits (2026-12-09 hand check). It still wins when it is all there is.
  if (
    category === "elections" &&
    STATE_HOST_RE.test(u.hostname) &&
    !(siteHost && STATE_HOST_RE.test(siteHost))
  )
    penalty = Math.max(penalty, STATE_PORTAL_PENALTY);
  // Permits: only a link off the government's own host (a sitemap's URLs, with no siteHost, are
  // the site's own; auburn.ky.gov's own pages are on a state's domain).
  if (
    category === "permits_licensing" &&
    siteHost !== undefined &&
    !onSite(u.hostname, siteHost) &&
    STATE_HOST_RE.test(u.hostname)
  )
    penalty = Math.max(penalty, STATE_PORTAL_PENALTY);
  return penalty;
}

/**
 * Burn-permit services run for a whole state: every page on them is that one permit
 * (nh.burnsafeamerica.com, app.georgiaburnpermits.com, tn.firesponse.com).
 */
export const STATE_PERMIT_SERVICE_HOSTS = [
  "burnsafeamerica.com",
  "georgiaburnpermits.com",
  "firesponse.com",
] as const;
/**
 * State agencies and platforms off the state's `.gov` name that also host a burn permit: one of
 * them is a single-permit service only where its address or label names burning.
 */
const STATE_PLATFORM_HOSTS = [
  "gatrees.org",
  "egovmt.com",
  "michigandnr.com",
  "ncforestservice.gov",
] as const;
/**
 * Burning, open burning, forest fire: the permit a state forestry or fire office issues. Whole
 * words only: Burnsville, Burnham and Burnett are places.
 */
const BURN_PERMIT_RE = /\b(burn(ing|s)?|burnpermits?|forest ?fires?|forestfire|fire permits?)\b/i;

function onHost(host: string, list: readonly string[]): boolean {
  return list.some((h) => host === h || host.endsWith(`.${h}`));
}

/** The link is on the government's own host (or a subdomain of it). */
function onSite(host: string, siteHost: string): boolean {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "");
  return onHost(bare(host), [bare(siteHost)]);
}

/**
 * A state's single-permit service (Maine's burn-permit portal, a state DNR's burn-permit page,
 * New Hampshire's online fire permits): one permit, run by the state, so never a government's
 * permits page. Hand check r4-r6 (2026-12-09): 118 confirmed permits locations on 41 hosts were
 * burn-permit pages, Patten ME's being apps1.web.maine.gov/burnpermit. `label` is the link's text;
 * `siteHost` is the government's own host: its own pages are never one, even on a state's domain
 * (auburn.ky.gov), but a state agency it links (forestry.ky.gov) still is.
 */
export function isStateSinglePermitService(
  url: string,
  label: string | null | undefined,
  siteHost?: string,
): boolean {
  const u = parse(url);
  if (!u) return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (siteHost !== undefined && onSite(host, siteHost)) return false;
  if (onHost(host, STATE_PERMIT_SERVICE_HOSTS)) return true;
  if (!STATE_HOST_RE.test(host) && !onHost(host, STATE_PLATFORM_HOSTS)) return false;
  const words = `${label ?? ""} ${decodeURIComponentSafe(u.pathname).replace(/[-_/.]+/g, " ")}`;
  return BURN_PERMIT_RE.test(words);
}

interface CategoryRule {
  /** Anchor text that names the category itself ("Agendas & Minutes", "Annual Budget"). */
  strong: RegExp;
  /** Anchor text for a page that usually holds it ("Finance", "Clerk"): a fallback. */
  weak?: RegExp;
  /** URL path that names the category (matched against pathname + search, lowercased). */
  path: RegExp;
  /** Anchor text or path that looks like a match but is not (e.g. "code enforcement"). */
  exclude?: RegExp;
  /**
   * Anchor text that is not the category unless it also names it outright: kept from weak labels
   * and paths, not from a strong label ("Planning Board & Building Permits" is still permits).
   */
  weakExclude?: RegExp;
}

/**
 * Known CMS module paths that ARE the category's page on every site that runs the CMS
 * (CivicPlus AgendaCenter, CivicAlerts, Archive Center).
 */
export const MODULE_PATHS: Partial<Record<VendorCategory, RegExp>> = {
  meetings: /^\/(agendacenter|archive\.aspx)/,
  notices_news: /^\/civicalerts\.aspx/,
};

export const CATEGORY_RULES: Record<VendorCategory, CategoryRule> = {
  meetings: {
    strong:
      /\b(agendas?( (and|&) minutes)?|minutes|meeting (agendas|minutes|portal|videos?|center|documents)|agenda center|board ?docs|public meetings|(council|board|commission|committee|trustee)s? meetings?)\b/i,
    weak: /\b(meetings?|city council|town council|board of (supervisors|commissioners|trustees)|commission(ers)? court|selectboard)\b/i,
    path: /(agenda|minutes|meetings?\b|meeting-|boarddocs|legistar|civicclerk)/,
    exclude: /\b(meeting rooms?|room rental|zoom|lepc)\b/i,
  },
  budget_finance: {
    strong:
      /\b(budgets?|financial (reports?|statements?|transparency|information|documents)|annual (financial )?report|audits?|acfr|cafr|financial transparency|open checkbook)\b/i,
    // An Ohio township's "Fiscal Officer" keeps its budget (2026-11-30 research: 6 of 26 fiscal
    // links confirmed, 5 of them OH townships). Not "Fiscal Court", Kentucky's county legislature.
    weak: /\b(finance( department)?|treasurer|auditor|comptroller|transparency|fiscal offic(e|er)s?)\b/i,
    path: /(budget|financ|transparency|audit|acfr|cafr|treasur)/,
    exclude:
      /\b(pay (your )?(bill|taxes)|utility billing|tax (sale|payments?)|(home|energy|security|safety) audits?)\b/i,
  },
  ordinances_code: {
    strong:
      /\b(ordinances?|municipal code|city code|county code|town code|village code|code of ordinances|codified ordinances|local laws?|(city|town|village|county|borough|home rule|municipal) charter|^\W*charter\W*$|(town|city|village|county|borough|general|zoning) by-?laws?|unified development (ordinance|code)|land (use|development) (ordinance|code|regulations)|zoning resolution|codes? of (the )?(city|town|village|county|borough|township)|zoning (ordinance|code|regulations)|code book|(city|town|county) codes?)\b/i,
    weak: /\b(resolutions|codes)\b/i,
    path: /(ordinance|municode|ecode360|amlegal|codepublishing|local-?laws?|\/laws(\/|$|\.)|code-of|city-?code|town-?code|county-?code|zoning-?(resolution|code))/,
    exclude: /\bcodes? (enforcement|red|compliance)\b|\bcreative ?commons\b/i,
  },
  elections: {
    strong:
      /\b(elections?|voting|voter (registration|information)|supervisor of elections|polling (places?|locations?)|election (results|information|commission|board|office|department|division)|registrars? of voters|voter registrars?( office)?|board of (elections|registrars))\b/i,
    weak: /\b(vote|voters?|ballots?)\b/i,
    path: /(election|voting|voter|ballot|\bvote\b)/,
    exclude: /\b(elected officials?|corporations?|business)\b/i,
  },
  permits_licensing: {
    strong:
      /\b(permits?|permitting|building (department|inspections?|services|safety|codes?|permits?)|building (and|&) (zoning|codes?|inspections?)|zoning (and|&) building|business licens(e|es|ing)|licenses? (and|&) permits?|permits? (and|&) (licenses?|inspections?))\b/i,
    weak: /\b(licens(e|es|ing)|inspections?|code enforcement|planning (and|&) zoning|zoning|planning)\b/i,
    path: /(permit|licens|building-?(department|inspection|services|safety)|inspection|zoning|code-?enforcement)/,
    exclude:
      /\b(fishing|hunting|marriage|dog|pet|driver'?s?|gun|firearms?|carry|creative ?commons|zoning board)\b/i,
    // Boards and maps are not where a permit is applied for: production verdicts (2026-11-26) of
    // weak picks "Planning Commission/Board" confirmed 28 / rejected 283, zoning boards and maps
    // 43 / 127. "Start planning your trip" is a tourism link; "Family Planning" a health service.
    // Plurals too: "Zoning Boards & Commissions" slipped through to the round-2 redetect.
    weakExclude:
      /\b(zoning (boards?|commissions?|hearings?|appeals?|maps?)|boards? of (zoning|adjustment)|planning (commissions?|boards?)|planning your|family planning)\b/i,
  },
  public_records: {
    strong:
      /\b(public records?( requests?)?|open records?|records? requests?|foia|foil|freedom of (information|access)|right[- ]to[- ]know|opra|data practices|sunshine (law|act|request)|public information (act|requests?)|request(ing)? (a |for )?(public )?(records?|information))\b/i,
    // Ambiguous alone: the press office is also "public information".
    weak: /\b(public information|information (and|&) records|records)\b/i,
    path: /(public-?records?|open-?records?|records?-?request|request(ing)?-?(public-?)?records?|foia|foil\b|right-?to-?know|opra|data-?practices|public-?information|freedom-?of-?(information|access)|sunshine|nextrequest|govqa|justfoia|mycusthelp)/,
    // The press office is not the request process; court, land and vital records are other
    // offices' searches, not a request for the government's records.
    exclude:
      /\b(public information officers?|pio|(judicial|court|criminal|land|property|vital|official public|recorded) records?|records? search)\b/i,
  },
  notices_news: {
    strong:
      /\b(public notices?|legal notices?|notices|news( (and|&) (announcements|events|notices))?|announcements?|press releases?|hearing notices?|news ?flash)\b/i,
    weak: /\b(notice|alerts?|newsletters?|bids?)\b/i,
    path: /(news|notice|announcement|press-?release|newsletter|civicalerts)/,
    exclude: /\b(privacy notice|notice of privacy|ada notice|non-?discrimination|subscribe)\b/i,
  },
};

/** Links that never locate a category: social media, maps, share widgets, CMS vendor ads. */
const IGNORE_HOST_RE =
  /(^|\.)((facebook|twitter|x|instagram|linkedin|youtube|youtu|tiktok|pinterest|nextdoor|google|apple|bing|flickr|vimeo|addthis|sharethis)\.(com|be)|(www|connect)\.civicplus\.com|creativecommons\.org|revize\.com|granicus\.com\/?$)$/i;

export interface EssentialHit {
  category: VendorCategory;
  url: string;
  method: DetectMethod;
  score: number;
  /** Vendor label from VENDOR_FINGERPRINTS (vendor_link only). */
  vendor: string | null;
  /** The anchor text, when the hit came from a link. */
  label: string | null;
}

function pathOf(url: URL): string {
  return decodeURIComponentSafe(url.pathname + url.search).toLowerCase();
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function parse(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

/** Every hit for every category among one page's links, best first per category. */
export function detectFromLinks(
  links: readonly OutboundLink[],
  opts: { siteHost?: string } = {},
): EssentialHit[] {
  const hits: EssentialHit[] = [];
  for (const link of links) {
    const u = parse(link.url);
    if (!u || IGNORE_HOST_RE.test(u.hostname) || u.pathname.startsWith("/cdn-cgi/")) continue;
    // A sign-in page, or an address carrying an email or a token, never locates a category.
    if (refusedUrl(link.url) !== null) continue;
    const text = link.text.trim().slice(0, 120);
    const path = pathOf(u);
    for (const category of ESSENTIAL_CATEGORIES) {
      const rule = CATEGORY_RULES[category];
      if (rule.exclude?.test(text) === true || rule.exclude?.test(path) === true) continue;
      // A link verification always rejects (a tax/utility lookup such as BS&A Online, a vendor's
      // bare homepage) would crowd out the category's real page: 1,100 such picks were rejected
      // by 2026-11-26. It never locates the category.
      if (vendorStanding(category, link.url) === "not_portal") continue;
      // A state's burn-permit service is one permit, not the government's permits page, and
      // verification rejects it (state_single_permit): it never locates the category.
      if (
        category === "permits_licensing" &&
        isStateSinglePermitService(link.url, text, opts.siteHost)
      )
        continue;
      const vendor = VENDOR_PATTERNS[category].find((p) => p.re.test(link.url));
      let method: DetectMethod | null = null;
      if (vendor) method = "vendor_link";
      else if (MODULE_PATHS[category]?.test(path) === true) method = "module_path";
      else if (text && rule.strong.test(text)) method = "strong_label";
      else if (text && rule.weak?.test(text) === true) method = "weak_label";
      else if (rule.path.test(path)) method = "url_path";
      if (!method) continue;
      if (
        method !== "vendor_link" &&
        method !== "module_path" &&
        method !== "strong_label" &&
        rule.weakExclude?.test(text) === true
      )
        continue;
      // A label that also names the category in its path is more specific; a link to one
      // document or post is weaker than the page that lists them.
      const bonus = method.endsWith("_label") && rule.path.test(path) ? 0.03 : 0;
      hits.push({
        category,
        url: link.url,
        method,
        score: METHOD_SCORE[method] + bonus - linkPenalty(category, link.url, text, opts.siteHost),
        vendor: vendor?.label ?? null,
        label: text || null,
      });
    }
  }
  return rank(hits);
}

/** Hits from a sitemap's URL list (no anchor text; path only). */
export function detectFromSitemap(urls: readonly string[]): EssentialHit[] {
  const hits: EssentialHit[] = [];
  for (const url of urls) {
    const u = parse(url);
    if (!u || refusedUrl(url) !== null) continue;
    const path = pathOf(u);
    for (const category of ESSENTIAL_CATEGORIES) {
      const rule = CATEGORY_RULES[category];
      const module = MODULE_PATHS[category]?.test(path) === true;
      if ((!module && !rule.path.test(path)) || rule.exclude?.test(path) === true) continue;
      if (vendorStanding(category, url) === "not_portal") continue;
      // Shallow paths are landing pages; deep ones are single documents or posts.
      const depth = u.pathname.split("/").filter(Boolean).length;
      hits.push({
        category,
        url,
        method: "sitemap_path",
        score:
          METHOD_SCORE.sitemap_path -
          Math.min(Math.max(depth - 1, 0), 4) * 0.02 -
          linkPenalty(category, url, ""),
        vendor: null,
        label: null,
      });
    }
  }
  return rank(hits);
}

function rank(hits: EssentialHit[]): EssentialHit[] {
  return hits.sort(
    (a, b) =>
      ESSENTIAL_CATEGORIES.indexOf(a.category) - ESSENTIAL_CATEGORIES.indexOf(b.category) ||
      b.score - a.score ||
      a.url.length - b.url.length,
  );
}

/** The best hit per category across any number of hit lists (homepage, level-2, sitemap). */
export function bestPerCategory<T extends EssentialHit>(
  ...lists: readonly T[][]
): Partial<Record<VendorCategory, T>> {
  const best: Partial<Record<VendorCategory, T>> = {};
  for (const hit of lists.flat()) {
    const cur = best[hit.category];
    if (
      !cur ||
      hit.score > cur.score ||
      (hit.score === cur.score && hit.url.length < cur.url.length)
    )
      best[hit.category] = hit;
  }
  return best;
}

/** Labels of hub pages worth one more fetch when categories are still missing. */
const HUB_LABEL_RE =
  /\b(government|departments?|documents?|document center|clerk|administration|services|residents?|how do i|forms|transparency|town hall|city hall|county offices|boards?( &| and) commissions|about)\b/i;

/** Same-site links from the homepage whose label suggests a hub, most promising first. */
export function hubLinks(homeUrl: string, links: readonly OutboundLink[], max = 5): string[] {
  const home = parse(homeUrl);
  if (!home) return [];
  const seen = new Set<string>();
  const out: { url: string; rank: number }[] = [];
  for (const link of links) {
    const u = parse(link.url);
    if (!u || u.hostname.replace(/^www\./, "") !== home.hostname.replace(/^www\./, "")) continue;
    // Not crawled (nor stored) either: an "Administration" link to /admin/login?token=…
    if (refusedUrl(link.url) !== null) continue;
    const m = HUB_LABEL_RE.exec(link.text);
    if (!m) continue;
    u.hash = "";
    const key = u.toString();
    if (seen.has(key) || key === home.toString()) continue;
    seen.add(key);
    out.push({ url: key, rank: m.index + link.text.length / 100 });
  }
  return out
    .sort((a, b) => a.rank - b.rank)
    .slice(0, max)
    .map((x) => x.url);
}
