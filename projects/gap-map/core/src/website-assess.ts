/**
 * Decides, from one fetched homepage, whether a candidate URL is a government's official
 * website. Pure and deterministic: the job (website-verify.ts) does the fetching and the
 * writes; this module only reads a page and explains its verdict.
 *
 * The question is identity, not quality: "is this the site of the CITY OF X in state Y?".
 * Census-listed URLs are self-reported leads, often years old, so the failure modes are a
 * dead domain, a parked or resold domain, a hijacked domain serving spam, a WAF block that
 * hides the page, and a URL that belongs to someone else (a chamber of commerce, a county
 * page, a state agency). Every verdict carries machine-readable reasons so rejections can be
 * reviewed and the rules tuned (ops query 08-rejections).
 * @module
 */
import { FIREWALL_PAGE_RE, challengeMark, withoutRecaptchaLoader } from "./bot-wall.js";
import { pageBaseUrl } from "./html.js";

/** Every verdict a website_candidates row can hold. Owned by code, not a CHECK constraint. */
export const CANDIDATE_VERDICTS = [
  "pending", // not yet checked
  "checking", // claimed by a running job (reclaimed if the job dies)
  "accepted", // verified: this is the government's website
  "rejected", // reached, and it is not (parked, spam, someone else's site, no match)
  "unreachable", // no usable answer: DNS/connection failure or an HTTP error page
  "inconclusive", // reached, but blocked or ambiguous — needs another method (AI, a person)
] as const;
export type CandidateVerdict = (typeof CANDIDATE_VERDICTS)[number];

/** The verdicts a check can produce (the other two are job states, not outcomes). */
export type CheckVerdict = Exclude<CandidateVerdict, "pending" | "checking">;

export interface GovernmentIdentity {
  name: string; // Census UNIT_NAME, e.g. "CITY OF ST JOSEPH"
  gov_type: string;
  state: string; // USPS code
}

export interface FetchedPage {
  /** HTTP status of the final response, or null when no response arrived. */
  status: number | null;
  /** URL after redirects (the listed URL when there was no response). */
  finalUrl: string;
  contentType: string | null;
  /** Body text (possibly truncated); null when there was no response. */
  body: string | null;
  /** Why no response arrived (status null): dns | tls | timeout | connection | cf_routing. */
  networkError?: string | null;
  /**
   * The site answers 200 with the same page for any address under it (a single-page app shell,
   * a catch-all route): this address is no page of its own. Set by fetchCandidate.
   */
  /**
   * The listed host's own failure, when this page is its `www.` twin's (fetchCandidate): a twin
   * can answer for the listed address, never against it.
   */
  twinFor?: FetchedPage;
  soft404?: boolean;
  /** Never fetched: robots.txt closes this address (or a redirect hop's) to us. */
  robots?: { reason: string; blockedUrl: string; status?: number };
  /** Never fetched: the run's time was up before this site's turn. Nothing is known. */
  outOfTime?: boolean;
  /** Never fetched: the site refused one of our readers (site-refusals.ts); the status is that answer's. */
  notAsked?: { at: string; until: string | null };
  /** The other site its robots.txt is kept on, when that refused us just now. */
  refusedNow?: string;
  /** A refusal met on the way at an address whose page is not this one (fetchCandidate). */
  refusedToo?: { url: string; status: number };
}

export interface Assessment {
  verdict: CheckVerdict;
  /** 0..1 identity score (see SIGNALS); 0 for hard failures. */
  score: number;
  /** Stable, low-cardinality reason codes, most important first. */
  reasons: string[];
  title: string | null;
}

/** Score contributions. The acceptance rule is in assessHomepage; tests pin both. */
export const SIGNALS = {
  title_phrase: 0.5, // "City of Foo" / "Foo County" in the title or site name
  title_name: 0.35, // the bare name in the title
  host_name: 0.3, // the name in the hostname (cityoffoo.org, co.foo.ia.us)
  text_phrase: 0.3, // "City of Foo" in the visible text
  text_name: 0.1, // the bare name in the visible text
  civic_words: 0.2, // 3+ civic words (agenda, minutes, council, clerk, ...)
  civic_word: 0.1, // 1-2 civic words
  state: 0.1, // the state's name appears
  gov_domain: 0.15, // .gov, or a state-locality .us domain (ci.foo.mn.us)
} as const;

export const ACCEPT_SCORE = 0.6;
export const REJECT_SCORE = 0.3;

export const STATE_NAMES: Readonly<Record<string, string>> = {
  AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california",
  CO: "colorado", CT: "connecticut", DE: "delaware", DC: "district of columbia",
  FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana",
  IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland",
  MA: "massachusetts", MI: "michigan", MN: "minnesota", MS: "mississippi", MO: "missouri",
  MT: "montana", NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey",
  NM: "new mexico", NY: "new york", NC: "north carolina", ND: "north dakota", OH: "ohio",
  OK: "oklahoma", OR: "oregon", PA: "pennsylvania", RI: "rhode island",
  SC: "south carolina", SD: "south dakota", TN: "tennessee", TX: "texas", UT: "utah",
  VT: "vermont", VA: "virginia", WA: "washington", WV: "west virginia", WI: "wisconsin",
  WY: "wyoming",
}; // prettier-ignore

/** Words a government homepage almost always carries somewhere in its navigation. */
const CIVIC_WORDS = [
  "agenda", "agendas", "minutes", "council", "mayor", "clerk", "ordinance", "ordinances",
  "commissioners", "commission", "trustees", "supervisors", "selectboard", "select board",
  "selectmen", "board of", "town hall", "city hall", "village hall", "township hall",
  "municipal", "treasurer", "assessor", "zoning", "public notice", "public notices",
  "permits", "departments", "government", "elected officials", "board meeting",
]; // prettier-ignore

/**
 * Why a state directory's listing cannot vouch for a page that shows no government evidence
 * (acceptOnSource). A directory lists a URL once; years later the domain serves the town's
 * festival, tourism board, community club, a reference page about the place or a placeholder.
 * In the 2026-11-28 audit 13 of 30 such acceptances were junk; every real one among them
 * carried a municipal-service word (pay a bill, utilities, council, trustees, minutes, ...).
 *
 * - `place_org_title`: the title is a place-named organisation's, a reference page's or a
 *   placeholder's ("Hartsburg Pumpkin Festival", "Visit Brownville", "mapsof.net", "Coming Soon").
 * - `no_civic_service`: a page with enough text to judge (LISTING_TEXT_MIN) and not one
 *   municipal-service word. Thinner pages (script-rendered builders) are not judged on it, nor a
 *   county's page devoted to the place ("Pine Hill - Wilcox County Alabama").
 */
export const PLACE_ORG_TITLE = "place_org_title";
export const NO_CIVIC_SERVICE = "no_civic_service";
/**
 * `other_operator`: the page names another operator as its owner or only contact: every mailbox
 * on it is an association's, chamber's, club's or foundation's (CementCommunityAssociation@,
 * cementoklahoma.com, the 2026-12-19 check: a festival and tourism site on a town's listed URL),
 * or its copyright line is such an organisation's. Read on the whole page, so it holds on pages
 * too thin for NO_CIVIC_SERVICE.
 */
export const OTHER_OPERATOR = "other_operator";
const OPERATOR_WORD =
  "(?:association|assn|assoc|chamber|club|foundation|society|committee|festival|tourism|historical)";
/**
 * An organisation's mailbox: the operator word alone or ending the local part after a real word
 * (cementcommunityassociation@, festival@, info.chamber@), never a surname inside it
 * (dchambers@, jchamberlain@, clubb@).
 */
const OPERATOR_MAILBOX_RE = new RegExp(
  `(?:^|[a-z0-9]{3}|[._+-])(?:${OPERATOR_WORD}|chamberofcommerce|commerce)$`,
  "i",
);
/** An organisation word in a copyright owner's name ("Cement Chamber of Commerce"). */
const OPERATOR_IN_NAME_RE = new RegExp(`\\b${OPERATOR_WORD}\\b`, "i");
/** A copyright mark and the rest of its own text node (never the menu after it). */
const COPYRIGHT_NODE_RE =
  /([^<>]{0,40})(?:\u00a9|&copy;|&#169;|&#xa9;|\bcopyright\b)([^<>]{0,120})/gi;
/** Content or photo credits name who wrote or shot something, not who runs the site. */
const CREDIT_BEFORE_RE =
  /\b(?:photos?|photograph\w*|images?|pictures?|content|text|articles?|maps?|courtesy)\b/i;
const GOVERNMENT_OF_RE = /\b(?:city|town|village|township|borough|county|parish) of\b/i;
const PAGE_EMAIL_RE = /\b([a-z0-9][a-z0-9._%+-]{0,63})@[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi;

/**
 * Mailbox local parts with the government's own names (compacted) cut out, as separate pieces:
 * "townofsocietyhill" -> ["townof"], "cementcommunityassociation" -> ["communityassociation"].
 */
function mailboxPieces(local: string, ownCompacts: readonly string[]): string[] {
  let out = local.toLowerCase();
  for (const c of ownCompacts) if (c.length >= 3) out = out.split(c).join(" ");
  return out.split(" ").filter(Boolean);
}

/** A copyright owner's name with the government's own names cut out ("Country Club Hills"). */
function withoutOwnNameWords(owner: string, ownNames: readonly string[]): string {
  let out = normalizeText(owner);
  for (const n of ownNames) if (n.trim().length >= 3) out = out.split(n).join(" ");
  return out;
}

/** The page without its scripts, styles and comments, whole (a builder's footer sits past 300 KB). */
const withoutCode = (html: string): string =>
  html
    .slice(0, VISIBLE_TEXT_INPUT_MAX)
    .replace(/<script[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<style[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ");

/** Each copyright mark that is not a photo or content credit: its owner's name ("" when none). */
function copyrightLines(tagged: string): { owner: string; dated: boolean }[] {
  const lines: { owner: string; dated: boolean }[] = [];
  for (const m of decodeEntities(tagged).matchAll(COPYRIGHT_NODE_RE)) {
    if (CREDIT_BEFORE_RE.test(m[1] ?? "")) continue;
    const owner = (m[2] ?? "")
      .replace(/^[\s:|•·–-]*(?:\d{4}\s*(?:[-–]\s*\d{4})?)?[\s,:|•·–-]*(?:by\s+)?(?:the\s+)?/i, "")
      .split(/[.,|•·;:]|\s[-–]\s|\ball rights\b/i)[0]!
      .trim();
    lines.push({ owner, dated: /\b(?:19|20)\d\d\b|\ball rights reserved\b/i.test(m[0]) });
  }
  return lines;
}

/**
 * The organisations a page's copyright lines name as owner (" cement lions club "), normalized,
 * without the government's own name words; never an owner that is itself a "City of".
 */
function copyrightOwners(tagged: string, ownNames: readonly string[]): string[] {
  const named = ownNames.map((n) => ` ${n.trim()} `);
  return copyrightLines(tagged)
    .map((l) => l.owner)
    .filter((owner) => owner !== "" && !GOVERNMENT_OF_RE.test(owner))
    .map((owner) => withoutOwnNameWords(owner, named));
}

/**
 * `other_operator_site`: the copyright line says a chamber of commerce, tourism body or
 * historical society owns the site. The 2026-12-22 sweep found nine such sites accepted as a
 * town's or county's (ashlandks.com, mellenwi.com, jeffdavishazlehurst.com): a chamber's site with a
 * page about city services is the chamber's (Desk ruling recheck-wave-stop). Narrower than
 * OTHER_OPERATOR, which only weakens a listing: a club's or an association's mark, or a page
 * whose only mailbox is the chamber's, can sit on a joint site (northbendne.com). Every mark on
 * the page must be such a body's, one of them dated like a footer: a historical society's photo
 * caption, a plain "(c) 2026 All rights reserved" beside it or a joint line ("Smithville Village &
 * Chamber of Commerce") leaves the site alone, and so does the government's own business on it
 * (warrencountyga.com: ordinances, procurement).
 */
export const OTHER_OPERATOR_SITE = "other_operator_site";
const SITE_OWNER_RE = /\b(?:chamber of commerce|tourism|historical society)\b/;
/** A government's word in a copyright line: "City of", "Village & Chamber", "and Government". */
const GOVERNMENT_IN_OWNER_RE =
  /\b(?:city|town|village|township|borough|county|parish) (?:of|and)\b|\band (?:the )?(?:city|town|village|township|borough|county|parish)\b|\b(?:government|municipality)\b/;
/** Business only a government does; a chamber's page about city services seldom has three. */
const OWN_BUSINESS = [
  /\bordinances?\b/,
  /\b(?:public|legal) notices?\b/,
  /\b(?:public|open) records\b/,
  /\bprocurement\b|\bbids?\b/,
  /\bagendas?\b/,
  /\bzoning\b/,
  /\btax (?:commissioner|assessor|collector)\b/,
];
const OWN_BUSINESS_MIN = 3;
export function operatorOwnsSite(
  html: string,
  /** The page's normalized text, when the caller has it. */
  text = normalizeText(visibleText(html)),
): boolean {
  // The cheap test first: most pages never write one of these words.
  if (!SITE_OWNER_RE.test(text)) return false;
  if (OWN_BUSINESS.filter((re) => re.test(text)).length >= OWN_BUSINESS_MIN) return false;
  const lines = copyrightLines(withoutCode(html));
  return (
    lines.some((l) => l.dated) &&
    lines.every(({ owner }) => {
      const name = normalizeText(owner);
      return SITE_OWNER_RE.test(name) && !GOVERNMENT_IN_OWNER_RE.test(name);
    })
  );
}

/**
 * Whether the page names another operator as its owner or only contact (OTHER_OPERATOR): every
 * mailbox on it is an organisation's, or its copyright line names an organisation as owner.
 * `ownNames` are the government's name forms (nameForms(gov).names); words of its own name
 * never count (Country Club Hills, Society Hill, chamberlaincityhall@).
 */
export function otherOperator(html: string, ownNames: readonly string[] = []): boolean {
  const ownCompacts = ownNames.map((n) => n.replace(/[^a-z0-9]+/gi, "").toLowerCase());
  const tagged = withoutCode(html);
  // A town named like an organisation ("Country Club, Missouri"): its own name is not one.
  if (copyrightOwners(tagged, ownNames).some((o) => OPERATOR_IN_NAME_RE.test(o))) return true;
  const flat = decodeEntities(visibleText(tagged)).replace(/\s+/g, " ");
  const boxes = [...flat.matchAll(PAGE_EMAIL_RE)].map((m) => m[1] ?? "");
  return (
    boxes.length > 0 &&
    boxes.every((b) => mailboxPieces(b, ownCompacts).some((p) => OPERATOR_MAILBOX_RE.test(p)))
  );
}
export const LISTING_TEXT_MIN = 1_000;
const PLACE_ORG_TITLE_RE =
  /\b(?:visit|cable|internet|historic|history|tourist|tourism|festival|days 20\d\d|handbook|ghost towns?|geographic facts|state directory|foundation|recreation center|park district|state park|community club|commercial club|coming soon|under construction|under development|small town america|leisure and sport)\b/;
const CIVIC_SERVICE_RE =
  /\b(?:pay (?:your |my |a )?(?:water |utility |utilities |sewer )?bills?|utilities|utility billing|sewer|trash|garbage|court fines|municipal court|permits?|elections?|elected officials|city officials|town officials|staff|council|trustees|aldermen|alderman|ordinances?|mayor|clerk|minutes|agendas?|city hall|town hall|village hall|township hall|village board|town board|board of trustees|fire department|police department|budget|property tax|zoning|public notices?)\b/;

/** The listing doubt a page without government evidence raises, if any (see PLACE_ORG_TITLE). */
function listingDoubt(
  titleNorm: string,
  textNorm: string,
  html: string,
  ownNames: readonly string[],
): string | null {
  if (PLACE_ORG_TITLE_RE.test(titleNorm)) return PLACE_ORG_TITLE;
  if (otherOperator(html, ownNames)) return OTHER_OPERATOR;
  if (textNorm.length < LISTING_TEXT_MIN || /\bcounty\b/.test(titleNorm)) return null;
  return CIVIC_SERVICE_RE.test(textNorm) ? null : NO_CIVIC_SERVICE;
}

/**
 * A listing doubt is not the last word: a small town's homepage is often history and events,
 * with the clerk, the board and the water rates one click away (arrowrock.org's "Residents",
 * claycenterne.com's "Government", 2026-11-28). The verifier follows one same-site link named
 * like a government section (civicLinkFor) and clears the doubt when that page reads as the
 * government's own (linkedCivicService): reason `linked_civic:<path>`.
 */
export const LISTING_DOUBTS: readonly string[] = [
  PLACE_ORG_TITLE,
  NO_CIVIC_SERVICE,
  OTHER_OPERATOR,
];
export const LINKED_CIVIC = "linked_civic:";
/** Distinct municipal-service words the linked page needs (a tourism blurb has one or two). */
export const LINKED_SERVICE_MIN = 3;
const CIVIC_LINK_TEXT_RE =
  /^ (?:(?:(?:our|city|town|village|borough|township|local|municipal) )?(?:government|gov|govt|city hall|town hall|village hall|borough hall|township hall|residents?|council|departments?)(?: (?:info|information))?|(?:city|town|village|borough|township)(?: of [a-z0-9 ]{2,40}| (?:info|information|office|offices|officials))?) $/;
const ANCHOR_RE = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
const HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i;

/** The page's closed links. Cut at the last `</a`: past it, each unclosed `<a>` scans to the end. */
const anchorTags = (html: string) =>
  html.slice(0, html.toLowerCase().lastIndexOf("</a") + 100).matchAll(ANCHOR_RE);

const bareHostOf = (url: string) => hostOf(url)?.replace(/^www\./, "") ?? null;

/** Absolute http(s) URLs of a page's links, with their visible text (normalized). */
function anchors(html: string, baseUrl: string, maxChars = 300_000): { url: URL; text: string }[] {
  const out: { url: URL; text: string }[] = [];
  const base = pageBaseUrl(html, null, baseUrl);
  for (const m of anchorTags(html.slice(0, maxChars))) {
    const h = HREF_RE.exec(m[1] ?? "");
    const href = decodeEntities((h?.[1] ?? h?.[2] ?? h?.[3] ?? "").trim());
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    out.push({ url, text: normalizeText(visibleText(m[2] ?? "")) });
  }
  return out;
}

/**
 * A page that sells ads (Google AdSense, an "Advertise" link) is a private publisher's, however
 * much of the town's government it lists: pawneerock.org, a resident's blog, has a "City" page
 * with the mayor, council and clerk (2026-11-29). A government's own site does not sell ads.
 */
const AD_SCRIPT_RE = /googlesyndication\.com|adsbygoogle/i;
const ADVERTISE_LINK_RE = /^ advertis(?:e|ing)(?: (?:with us|here|on [a-z0-9 ]{2,40}))? $/;

export function carriesAds(html: string, pageUrl: string): boolean {
  const h = html.slice(0, 300_000);
  if (AD_SCRIPT_RE.test(h)) return true;
  return anchors(h, pageUrl).some(({ text }) => ADVERTISE_LINK_RE.test(text));
}

/**
 * An office's mailbox on the site's own domain (Clerk@lexingtonga.org, mayor@, cityhall@,
 * citytreasurer@) is a government's: a festival, tourism board or content farm on a town's name
 * lists contact@ / info@ or a personal address, never the town clerk's at its own domain
 * (lexingtonga.org, 2026-11-29: a "historic village" homepage whose Contact page lists
 * Clerk@ and Mayor@). Generic mailboxes (info, contact, admin, office, webmaster) never count.
 *
 * - bare offices: the local part, separators and digits removed, is exactly one of OFFICE_WORDS
 *   (clerk, mayor, cityhall, recorder, selectboard, zoning, utilitybilling, ...). Whole words
 *   only: dmayorga@, boardclerk@ and lodgeclerk@ are a person's, a district's or a lodge's.
 *   A bare townhall@ is a venue's as often as a town's ("Lexington Town Hall Events");
 * - typed offices: city|town|village|township|twp|borough|county + admin / administrator /
 *   manager / office / hall / finance / utilities / water / treasurer / council / trustees /
 *   supervisor / commissioners / board ("cityoffice", "townadmin", "villagetreasurer").
 *   A bare treasurer@, council@, trustees@ or board@ is a club's, a foundation's or an arts
 *   council's as often as a town's (hartsburgcommunityclub.org's treasurer@), so it needs the type.
 *
 * Own domain: the address's domain is the page's host (www. dropped) or a subdomain of it, so a
 * shared host's mail domain (clerk@wixsite.com under town.wixsite.com) does not count.
 */
export const OFFICER_EMAIL = "officer_email";
/** Titles of organisations that keep a clerk of their own (see judgeHomepage's officerEmail). */
export function orgTitle(title: string): boolean {
  return ORG_TITLE_RE.test(normalizeText(decodeEntities(title)));
}
const ORG_TITLE_RE =
  /\b(?:cemetery|lodge|masonic|association|district|fire|church|club|society|museum|foundation|festival|chamber|events?|venue|theat(?:er|re)|company|inc|llc)\b/;
const OFFICE_WORDS_RE =
  /^(?:clerk|clerks|clerksoffice|clerkoffice|deputyclerk|mayor|mayors|mayorsoffice|mayoroffice|recorder|selectboard|selectmen|aldermen|assessor|zoning|zoningadmin|codeenforcement|publicworks|utilitybilling|waterbilling|cityhall|villagehall|townshiphall|boroughhall|municipalcourt)$/;
const TYPED_OFFICE_RE =
  /^(?:city|town|village|township|twp|borough|county)(?:clerk|clerks|clerksoffice|recorder|admin|administrator|manager|office|offices|finance|utilities|water|treasurer|council|trustees?|supervisor|commissioners?|board)$/;
const EMAIL_RE =
  /\b([a-z0-9][a-z0-9._%+-]{0,63})@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\b/gi;
const CFEMAIL_RE =
  /data-cfemail\s*=\s*["']([0-9a-f]+)["']|\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi;

/** Cloudflare's email obfuscation: the first byte is the XOR key for the rest. */
function decodeCfEmail(hex: string): string {
  if (hex.length < 4 || hex.length % 2 !== 0) return "";
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2)
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

/** Whether a mailbox name is an office's (see OFFICER_EMAIL). */
export function isOfficeMailbox(local: string): boolean {
  const l = local.toLowerCase().replace(/[^a-z]/g, "");
  return OFFICE_WORDS_RE.test(l) || TYPED_OFFICE_RE.test(l);
}

/**
 * A site at its host's root: "/", an index file or a language root ("/en"). A page under a path
 * of a shared host is someone's corner of it (cyberlodg.com/mlcity/, an ISP's page on Medicine
 * Lodge KS with cityclerk@cyberlodg.com, 2026-11-29: the ISP's domain, not the city's).
 */
const SITE_ROOT_PATH_RE =
  /^\/(?:(?:index|default|home)\.[a-z]{2,5}|(?:en|es|fr|de|it|pt|ru|zh|ja|ko|vi|ar|ht|tl|pl|so|hmn)(?:-[a-z]{2})?\/?)?$/i;
export function atSiteRoot(url: string): boolean {
  return SITE_ROOT_PATH_RE.test(pathOf(url));
}

/**
 * The first office address on the site's own domain (OFFICER_EMAIL), lowercased, or null.
 * `siteUrl` is the site's homepage (the page itself unless it is a page linked from there); only
 * a site at its host's root (atSiteRoot) owns the host's mail domain.
 */
export function officerEmailOn(html: string, pageUrl: string, siteUrl = pageUrl): string | null {
  // The mail domain must be the site's own (the homepage's host), not that of a page the
  // contact link landed on (a subdomain site whose Contact link lands on its host's page).
  const host = bareHostOf(siteUrl);
  const pageHost = bareHostOf(pageUrl);
  if (!host || !pageHost || !atSiteRoot(siteUrl)) return null;
  if (pageHost !== host && !pageHost.endsWith(`.${host}`)) return null;
  const h = decodeEntities(html.slice(0, 500_000)).replace(/%40/g, "@");
  const decoded = [...h.matchAll(CFEMAIL_RE)].map((m) => decodeCfEmail(m[1] ?? m[2] ?? ""));
  for (const source of [h, decoded.join(" ")]) {
    for (const m of source.matchAll(EMAIL_RE)) {
      const local = m[1] ?? "";
      const domain = (m[2] ?? "").toLowerCase().replace(/^www\./, "");
      if (domain !== host && !domain.endsWith(`.${host}`)) continue;
      if (isOfficeMailbox(local)) return `${local}@${domain}`.toLowerCase();
    }
  }
  return null;
}

/**
 * A site's contact page, by its link text ("Contact Us", "City Directory": lexingtonga.org's
 * /contact/) or its path (/contact, /contact-us.html). Never a "Business Directory".
 */
const CONTACT_LINK_TEXT_RE =
  /^ (?:contacts?(?: us| info| information)?|(?:city|town|village|township|borough|staff) directory) $/;
const CONTACT_PATH_RE = /^\/(?:[^/]+\/)?contact(?:-?us|s)?(?:\.(?:html?|php|aspx?))?\/?$/i;

/**
 * The page's first same-site link whose text names a government section ("Government",
 * "City Hall", "Residents", "Council", "Departments"), or null. Never the page itself.
 */
export function civicLinkFor(html: string, pageUrl: string): string | null {
  return (
    sameSiteLinks(html, pageUrl)
      .find(({ text }) => CIVIC_LINK_TEXT_RE.test(text))
      ?.url.toString() ?? null
  );
}

/**
 * The page's first same-site contact link (CONTACT_LINK_TEXT_RE, CONTACT_PATH_RE), or null: where a small town lists
 * its clerk's and mayor's addresses (lexingtonga.org/contact/). Followed only when the page has
 * no government-section link, and it clears a doubt only with an office address (OFFICER_EMAIL).
 */
export function contactLinkFor(html: string, pageUrl: string): string | null {
  return (
    sameSiteLinks(html, pageUrl)
      .find(
        ({ url, text }) => CONTACT_LINK_TEXT_RE.test(text) || CONTACT_PATH_RE.test(url.pathname),
      )
      ?.url.toString() ?? null
  );
}

/** The page's links to other pages of the same site (www. ignored, fragments dropped). */
function sameSiteLinks(html: string, pageUrl: string): { url: URL; text: string }[] {
  const host = bareHostOf(pageUrl);
  if (!host) return [];
  const here = new URL(pageUrl);
  return anchors(html, pageUrl).filter(({ url }) => {
    if (url.hostname.toLowerCase().replace(/^www\./, "") !== host) return false;
    url.hash = "";
    return !(url.pathname === here.pathname && url.search === here.search);
  });
}

/**
 * Whether the page a civic link led to reads as the government's own section: at least
 * LINKED_SERVICE_MIN distinct municipal-service words, and no link handing the reader to another
 * site that carries the place's name as a government's (amesvilleohio.org's Government page
 * lists the council and then sends readers to amesvilleohiogov.weebly.com: a community site
 * about the village, not the village's). A friends group or a state agency is no such site.
 */
export function linkedCivicService(
  gov: GovernmentIdentity,
  html: string,
  pageUrl: string,
  /**
   * Where the link was found (its URL and title), and whether it was the contact-page fallback
   * (contactLinkFor). An organisation's homepage (orgTitle) lends no office address its weight.
   */
  from: { homeUrl: string; homeTitle?: string | null; contactPage: boolean } = {
    homeUrl: pageUrl,
    contactPage: false,
  },
): { cleared: boolean; reason: string } {
  const host = bareHostOf(pageUrl) ?? "";
  const forms = nameForms(gov);
  for (const { url } of anchors(html, pageUrl)) {
    const other = url.hostname.toLowerCase().replace(/^www\./, "");
    // The site's own subdomains, and the county or state the place sits in, are no rival.
    if (other === host || other.endsWith(`.${host}`) || host.endsWith(`.${other}`)) continue;
    const c = compact(other);
    if (/county|parish|state/.test(c)) continue;
    const named = forms.compacts.some((n) => c.includes(n));
    const asGovernment =
      /(?:^|\.)[a-z0-9-]*gov[a-z0-9-]*\./.test(other) ||
      /\.gov$/.test(other) ||
      /^(?:cityof|townof|villageof|townshipof|boroughof)/.test(c);
    if (named && asGovernment) return { cleared: false, reason: `defers_to:${other}` };
  }
  // An office's address on the site's own domain is the government's (OFFICER_EMAIL); a contact
  // page clears on nothing else (a tourism board's contact page names the city hall too).
  if (!orgTitle(from.homeTitle ?? "") && officerEmailOn(html, pageUrl, from.homeUrl))
    return { cleared: true, reason: "linked_officer_email" };
  if (from.contactPage) return { cleared: false, reason: "linked_no_officer_email" };
  const text = normalizeText(visibleText(html));
  // One word per service: "permit" and "permits" count once. "staff" and a bare "minutes"
  // ("five minutes from the museum") say nothing about a government on their own.
  const words = new Set(
    [...text.matchAll(new RegExp(CIVIC_SERVICE_RE.source, "g"))]
      .map((m) => m[0].replace(/s$/, ""))
      .filter((w) => w !== "staff" && w !== "minute"),
  );
  if (/\b(?:council|board|meeting) minutes\b/.test(text)) words.add("meeting minutes");
  return words.size >= LINKED_SERVICE_MIN
    ? { cleared: true, reason: "linked_service_words" }
    : { cleared: false, reason: "linked_no_service" };
}

/** Hard negatives: the domain no longer belongs to a government. */
const PARKED_RE =
  /domain (?:name )?(?:is|may be) for sale|buy this domain|this domain (?:is parked|has expired|name has expired)|parked free|sedoparking|hugedomains|afternic|dan\.com\/buy|domain has expired|domain registration has\s+expired|parkingcrew|bodis\.com|this webpage was generated by the domain owner|related searches|location(?:\.href)?\s*=\s*["']\/lander["']|parked domain name on|active domain connection for this domain not found|<title>\s*domain not valid\s*<\/title>/i;
/** Title-only negatives: a parking or for-sale page, or the host's own error page. */
const PARKED_TITLE_RE = /\bparking\b|\bparked domain\b|for sale|domain (?:name )?expired/i;
const ERROR_TITLE_RE =
  /\b(?:404|page not found|file not found|not found|website (?:has been )?stopped|page cannot be displayed|site (?:is )?(?:not available|unavailable|disabled))\b/i;
/**
 * A host's own suspension notice. Read only in the title, a heading or a short page: a live
 * homepage's news can say "the yard waste site is suspended", and a script can carry
 * "bandwidth limit exceeded".
 */
const SUSPENDED_RE =
  /\bsuspended(?: page)?\s*$|\b(?:web)?site (?:has been|is) (?:temporarily )?(?:suspended|disabled)|\b(?:website|domain) (?:has been )?suspended|bandwidth limit exceeded/i;
const SUSPENDED_PAGE_MAX_TEXT = 600;
/**
 * WordPress's own first post and sample page. casetownship.org was accepted on its name alone and
 * held nothing else (2026-12-22). A real site can keep the first post, so the page counts as a
 * starter only when almost nothing is left once WordPress's words and the title's are taken out.
 */
const CMS_STARTER_RE =
  /welcome to wordpress\.\s+this is your first post\.(?:\s+edit or delete it, then start writing!?)?|this is an example page\.\s+it.{1,8}s different from a blog post(?:[\s\S]{0,1500}?have fun!)?/gi;
const CMS_FURNITURE_RE =
  /\b(?:hello world|sample page|skip to content|a wordpress commenter|uncategorized|recent (?:posts|comments)|no comments|search|menu|home|blog|about|faqs?|authors|events|shop|patterns|themes|archives|categories|log in|(?:proudly )?(?:designed|powered) (?:with|by) wordpress|twenty twenty(?:-\w+)?|(?:january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}, \d{4})\b/gi;
const CMS_STARTER_MAX_LEFT = 25;
function isCmsStarter(text: string, title: string): boolean {
  const without = text.replace(CMS_STARTER_RE, " ");
  if (without === text) return false;
  const named = new Set(title.toLowerCase().match(/[a-z]+/g) ?? []);
  const left = (
    without
      .replace(CMS_FURNITURE_RE, " ")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  )
    .filter((w) => !named.has(w))
    .join("");
  return left.length <= CMS_STARTER_MAX_LEFT;
}
const HEADING_RE = /<h[1-2][^>]*>([\s\S]{0,300}?)<\/h[1-2]>/gi;
/**
 * A host's or site builder's own starter page: nothing of the government's is on it yet
 * (2026-12-22: a control panel's "You have successfully set up your website!", Doteasy,
 * DreamHost, aaPanel, and Wix's template with its sample address and phone still in place).
 */
const STARTER_PAGE_RE =
  /congratulations! you have successfully set up your website|the site is created successfully! ?this is the default index\.html|website owner, log in here to start building your website|is almost here! upload your website to get started/i;
/** Wix's sample phone and address: a tiny town may leave them under its own real page. */
const WIX_SAMPLE_RE = /123-456-7890 500 terry francois/i;
/** Longer pages can still carry a template's sample address in a corner of a real site. */
const STARTER_PAGE_MAX_TEXT = 1_000;
const PLACEHOLDER_RE =
  /welcome to nginx!|<title>\s*u\.s\.next new domain|apache2 (?:ubuntu|debian) default page|<title>\s*index of \/|iis windows server|account (?:has been )?suspended|this account has been suspended|default web site page|web server's default page|<title>\s*it works!\s*<\/title>/i;
/**
 * Cloudflare's own page for a host it fronts that no longer resolves (error 1001 "DNS resolution
 * error", served as 409; 530 "Origin DNS error"). Its markup reads like a challenge page, so 18
 * directory-listed sites with a dead www. or http host (www.ci.brule.ne.us, maconcountymo.gov)
 * stayed accepted as "blocked" (Nov 2026). The host is gone: unreachable, re-checked later.
 */
const CF_DEAD_HOST_TITLE_RE =
  /^\s*(?:dns resolution error|origin dns error)\s*\|[^|]*\|\s*cloudflare\b/i;
/** Words a hijacked government domain serves; matched on visible text only (CSS says "slot"). */
const SPAM_WORDS_RE =
  /\b(?:casino|slot (?:gacor|online|machines?)|poker|viagra|cialis|porn|escorts?|togel|judi|bokep|payday loans?|sportsbook|baccarat|betting|gambling|bet\d+|soft2bet|1win|apostas|crypto betting|bitcoin sportsbooks?)\b/gi;
/**
 * Marks of a content farm on a lapsed government domain: SEO link selling and paid posts
 * (poconotownship.org's "seo reseller melbourne" links, shermanct.com's "Write for us").
 * A town's own site does not sell SEO or ask for guest posts.
 */
const CONTENT_FARM_RE =
  /\b(?:seo (?:agency|agencies|company|companies|reseller|services|melbourne|brisbane)|guest posts?|write for us|sponsored posts?|soft2bet)\b/i;
/**
 * Blog and listicle furniture: what a lapsed domain republished as a content site shows instead
 * of civic navigation ("Posted on", "Read More", "6 min read", "Travel Blog", "Things to Do",
 * "Health & Wellness"). Counted, never decisive alone: see FARM_MARKS_NO_CIVIC.
 */
const BLOG_FURNITURE_RE =
  /\b(?:posted (?:on|in|by)|read more|\d+ min(?:ute)? read|our blog|travel blog|recent posts|latest (?:posts|stories|articles)|archives|categories|tourist attractions|things to do|travel (?:guide|destination)|hidden (?:gem|treasures)|getaways?|health (?:&|and) wellness|fashion|beauty|lifestyle|business finance|leadership corner)\b/g;
/** Blog marks that reject a page with no civic word at all; a page with one needs many more. */
export const FARM_MARKS_NO_CIVIC = 4;
export const FARM_MARKS_ONE_CIVIC = 12;
/** Distinct kinds of blog mark a content site shows; one mark repeated is a news list. */
export const FARM_KINDS_MIN = 3;
/** Commercial titles that are never a government's, even when they carry its name. */
const COMMERCIAL_TITLE_RE =
  /\b(?:lawyers|law firm|hotels? (?:in|deals)|hotel deals|host (?:software )?reviews?|personal injury)\b/;
/**
 * A commercial venue's title (weddings, a hotel, lodging, a resort) that carries the place's
 * name: Unity Village MO's listed unityvillage.org is "Unity Village: Weddings, Meetings, Hotel"
 * (the 2026-12-19 check). With no civic word on the page, the name match alone does not make it
 * the village's: inconclusive (VENUE_TITLE), back to research, and a listing cannot vouch for it.
 * A title that calls itself official or "Village of ..." is the government's own.
 */
export const VENUE_TITLE = "venue_title";
const VENUE_TITLE_RE =
  /\b(?:weddings?|wedding venue|hotels?|lodging|lodge and|resort|banquets?|bed and breakfast|event (?:venue|center|centre)|retreat center|conference center)\b/;
/**
 * A church's or ministry's title that carries the place's name: unityvillagechapel.org, "Unity
 * Village Chapel | A Spiritual CommUnity" (2026-12-20, promoted as Unity Village MO's website
 * when its venue site was withdrawn). Read on the title with the government's own names removed,
 * so Chapel Hill, Church Point or Church Hill keep their titles; a title that calls itself
 * official or "<Type> of" is the government's own. Not "parish": Louisiana's counties are
 * parishes, and towns there title their sites with their parish.
 */
export const RELIGIOUS_TITLE = "religious_title";
const RELIGIOUS_TITLE_RE =
  /\b(?:chapels?|churche?s?|ministry|ministries|spiritual|congregations?)\b/;
const GOVERNMENT_SELF_TITLE_RE =
  /\bofficial\b|\b(?:city|town|village|township|borough|county|parish) of\b/;
/**
 * A lapsed government domain resold to a commercial topic site that kept the place's name in its
 * title: warrencountygov.com became "Warren County Gov - Substance Abuse Treatment Services"
 * (rehab SEO), adamscounty.com a "Local Business Directory" for another state's Adams County
 * (2026-11-28 audit). Matched on the title: a government's homepage is never titled with a
 * rehab service or a business listing, though its pages may link one.
 */
const TOPIC_FARM_TITLE_RE =
  /\b(?:substance abuse treatment|addiction treatment|drug (?:and alcohol )?rehab|alcohol rehab|rehab(?:ilitation)? (?:centers?|facilit(?:y|ies))|detox (?:centers?|programs?)|treatment services|local business directory|business directory|list your business)\b/;
/**
 * A web host's or registrar's page in place of a site: the domain resolves but nobody publishes
 * on it. ci.dearborn-heights.mi.us served "Welcome ci.dearborn-heights.mi.us - BlueHost.com";
 * seneca.ny.us a .us community registrar's page ("This is the community Internet domain for
 * Seneca NY") (2026-11-28 audit).
 */
const HOST_PLACEHOLDER_RE =
  /<title>\s*welcome [^<]{0,80}- bluehost\.com\s*<\/title>|web hosting - courtesy of|this is the community internet domain for|community (?:internet )?registrar/i;
/**
 * A short page saying the site has moved ("We are now hosted on a new server. Visit us @ CITY OF
 * EMINENCE", eminencekentucky.com; "Mason County Website Has Moved. Please update your
 * bookmarks", co.mason.wa.us): the government lives at the address it links. Only a page this
 * short counts: a full homepage may announce "Welcome to our new website!".
 */
const MOVED_RE =
  /\b(?:now\s+hosted\s+on\s+a\s+new\s+server|(?:web\s?site|site|page)\s+has\s+(?:been\s+)?moved|we(?:'ve|\s+have)\s+moved|please\s+update\s+your\s+bookmarks)\b/i;
const MOVED_MAX_TEXT = 3_000;
/**
 * A site that says it is not the government's: "Unofficial Website" (rosstownship.org), "An
 * independent history ... the official site is haslet.org" (haslet.net), "Independent guide"
 * (santaannatex.org), "We are not a County Government site" (a genealogy page). Never "this is
 * not the official Town website": a town's own link notices say that of other sites.
 */
const UNOFFICIAL_RE =
  /\bunofficial (?:web ?site|site|guide|page)\b|\bindependent (?:history|guide|local guide|site|website)\b|\bthe official (?:web ?)?site (?:is|for city services)\b|\bwe are not (?:an? |the )?(?:official )?(?:city|county|town|village|township|municipal|borough) (?:government )?(?:web ?)?site\b|\bnot affiliated with the (?:city|town|village|county|township|borough)\b/i;
/** Soft negatives: something stands between us and the page. */
const CHALLENGE_RE =
  /sgcaptcha|cf-browser-verification|attention required! \| cloudflare|request unsuccessful\. incapsula|_incapsula_resource|sucuri website firewall|the requested url was rejected/i;
/**
 * Words a wall uses that a real homepage uses too, so they are a wall only on a page too small to
 * be a site: a challenge page is a few KB. On a real homepage "captcha" is a form's spam guard:
 * Weebly's `_W.recaptchaUrl` config line (jaytownship.com, yorktwp.com, villageofsidney.com,
 * 15-19 KB), a CivicLive `RecaptchaSiteKey`; challenges.cloudflare.com is a contact form's
 * Turnstile widget (crestonwa.gov, 11 KB); "access denied", "please enable cookies", "just a
 * moment..." and "DDoS protection by" are a login notice, a cookie banner, a spinner, a footer.
 * Read as walls, these left real sites inconclusive as `blocked:challenge_page` (2026-11-28;
 * the crawler had the captcha flaw, scripts/lib/polite.mjs, #199; its own phrases are
 * `<title>`-anchored). Vendor marks (CHALLENGE_RE) stay walls at any size under
 * CHALLENGE_PAGE_CHARS, and Cloudflare's and Akamai's real pages are a few KB, often a 403.
 *
 * Between SMALL_PAGE_CHARS and CHALLENGE_PAGE_CHARS such a mark alone is ambiguous: such a page is
 * judged as read, and that verdict stands only if it is `accepted`. Anything else stays the wall
 * it was before (`blocked:challenge_page`), so a real wall of that size (an AWS WAF captcha on a
 * 405, an Imunify splash on a CISA .gov, the ~10 KB proof-of-work gate on laurelpark.org that
 * answers HTTP 511) is never withdrawn, rejected or denied the source rescue
 * that `blocked:` reasons get (acceptOnSource).
 */
const SMALL_CHALLENGE_RE =
  /captcha|challenges\.cloudflare\.com|access denied|please enable (?:javascript and )?cookies|just a moment\.\.\.|ddos protection by/i;
const SMALL_PAGE_CHARS = 10_000;
const CHALLENGE_PAGE_CHARS = 20_000;
/** 405: no site refuses a homepage GET but a firewall (swancreektwp.org, 200 from elsewhere). */
const BLOCKED_STATUSES = new Set([401, 403, 405, 406, 429, 451, 503]);
/**
 * A visitor stopped for where they are, by a service that answers 200 on its own host
 * (springfieldsd.gov sends Cloudflare's network to geoblocked.im).
 */
const GEO_BLOCK_HOST_RE = /^(?:www\.)?geoblocked\.im$/i;
export function isGeoBlockPage(page: Pick<FetchedPage, "finalUrl">): boolean {
  try {
    return GEO_BLOCK_HOST_RE.test(new URL(page.finalUrl).hostname);
  } catch {
    return false;
  }
}
const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;

/** Titles of organizations that share a town's name but are not its government. */
const NON_GOVERNMENT_TITLE_RE =
  /\b(?:librar(?:y|ies)|utilit(?:y|ies)|electric|chamber|tourism|visitors?|convention|schools?|school district|newspaper|news,|forum|blog|advocacy|consulting|attorneys?|law|realty|real estate|church|hospital|historical society|museum|your guide)\b/;
/** The utility words of NON_GOVERNMENT_TITLE_RE ("Humboldt Utilities", "Electric Department"). */
const UTILITY_TITLE_RE = /\b(?:utilit(?:y|ies)|electric)\b/;
const UTILITY_WORDS_RE = /\b(?:utilit(?:y|ies)|electric)\b/g;
/**
 * An economic or industrial development organisation (an EDC, a development authority) that
 * carries the county's or city's name in its title: "Rooks County Economic Development",
 * "Lewis County Economic Development Authority". Not the government, even though it names it.
 */
const DEV_ORG_TITLE_RE =
  /\b(?:(?:economic|industrial|community) development (?:corporation|corp|authority|district|partnership|council|commission|foundation|alliance|association|strategy)|development authority|edc|eda|ida)\b/;
/**
 * Organisations that carry a place's name but are not its government — economic development,
 * tourism ("Rockcastle County Tourism"), visitors bureaus — unless the title says it is the
 * government.
 */
const ECON_DEV_RE =
  /\b(?:economic development|county tourism|tourism (?:board|bureau|commission|council|office|department|association)|visitors? (?:bureau|center|centre|guide)|convention and visitors)\b|^ visit\b/;
const GOVERNMENT_TITLE_RE =
  /\b(?:city|town|village|borough|township|county|parish) of\b|\bgovernment\b|\bofficial\b/;

/** A CMS menu heading in a government's og:title (Chisholm MN), not a visitors bureau. */
const RESIDENTS_VISITORS_RE = /\bresidents and visitors\b/g;
/** Words a later title segment needs to be a sentence about the place, not a name. */
const TITLE_SENTENCE_WORDS = 12;

/** A typed government name in a title: "gallia county", "city of westhope". */
const TYPED_NAME_RE =
  /\b(?:(?:city|town|village|borough|township|county|parish) of ([a-z0-9]+)|([a-z0-9]+) (?:county|parish|township)\b)/g;
const NOT_A_PLACE = new Set(["the", "our", "your", "a", "this", "charter", "civil", "metro"]);
/** Type words by level: a title naming us at another level is another government. */
const LEVEL_WORDS: Readonly<Record<string, readonly string[]>> = {
  county: ["county", "parish"],
  municipal: ["city", "village", "borough"],
  township: ["township", "twp"],
};

/** Hosts that are never one government's own website. */
const SOCIAL_HOSTS = /(?:^|\.)(?:facebook|fb|twitter|x|instagram|linkedin|youtube|nextdoor)\.com$/i;
/**
 * Reference and directory sites that describe a government but are not its website: encyclopedia
 * articles, web-archive snapshots, place-lookup sites. A listing that links one (the Iowa and
 * Tennessee directories linked Wikipedia articles) cannot vouch for it.
 */
const REFERENCE_HOSTS =
  /(?:^|\.)(?:wikipedia\.org|wikimedia\.org|archive\.org|archive\.today|hometownlocator\.com)$/i;
/**
 * A state portal's directory entry for a county (portal.arkansas.gov/counties/drew/: contact
 * numbers and state-wide links, no county-run site) is not the county's website.
 */
const STATE_PORTAL_ENTRY_RE = /^portal\.[a-z]+\.gov$/i;
const STATE_PORTAL_PATH_RE = /^\/counties\/[^/]+\/?$/i;
/**
 * A page that lands on a search engine (a directory listed a Google search as a town's site; a
 * site redirected us to google.com/sorry) or a marketplace for lapsed domains is not the
 * government's site, whatever its source vouches for.
 */
// The search engines' own hosts only: Google Sites (sites.google.com) hosts real town sites.
const SEARCH_HOSTS =
  /^(?:www\.)?(?:google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})|bing\.com|duckduckgo\.com)$|^search\.yahoo\.com$/i;
const DOMAIN_MARKET_HOSTS =
  /(?:^|\.)(?:expireddomains\.(?:com|net)|hugedomains\.com|afternic\.com|sedo\.com|dan\.com|godaddy\.com|namecheap\.com|domainmarket\.com|undeveloped\.com)$/i;

/**
 * A county's own host: a "county" label (adamscounty.gov, countyofadams.org) or a state-style
 * county domain (co.mason.wa.us, adams.co.us-style hosts under co.<name>.<st>.us).
 */
const COUNTY_HOST_RE =
  /(?:^|[.-])(?:[a-z0-9-]*county[a-z0-9-]*|co\.[a-z0-9-]+\.[a-z]{2}\.us)(?:\.|$)/i;
const OFFICE_LIST_WORDS = [
  "clerk",
  "treasurer",
  "supervisor",
  "trustee",
  "assessor",
  "recorder",
  "mayor",
  "commissioner",
  "chairman",
  "chairperson",
  "auditor",
  "sheriff",
  "magistrate",
];
const PHONE_RE = /\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/;
/**
 * Generators that write a whole site from a prompt (v0, Lovable, Bolt). A town may build its own
 * site with one; a site that also claims a government web vendor in its footer imitates that
 * vendor's product (GENERATED_LOOKALIKE).
 */
// "Bolt" alone is also Bolt CMS, a real content system: only bolt.new is the AI builder.
const AI_BUILDER_GENERATOR_RE = /^(?:v0(?:\.app|\.dev)?|lovable(?:\.dev|\.app)?|bolt\.new)\b/i;
/** A footer credit to a government web vendor: "Government Websites by CivicPlus®". */
const VENDOR_CLAIM_RE =
  /\b(?:government websites?|powered|website|site|designed|built|hosted) by\s+(civicplus|revize|granicus|govoffice|civiclive|catalis|vision internet|municipal impact|townweb)\b/i;
export const GENERATED_LOOKALIKE = "generated_lookalike";
export const COUNTY_HOST_CONTACT = "county_host_contact_page";
export const CONTACT_CARD_MAX_TEXT = 3_000;
export const OFFICE_LIST_MIN = 3;

/** The page's URL path carries the bare name (/township/dover/): a county page about it. */
function urlNamesGovernment(names: readonly string[], url: string): boolean {
  return pathNamesGovernment(names, pathOf(url));
}

/** A URL path (decoded) carries the bare name: see urlNamesGovernment. */
function pathNamesGovernment(names: readonly string[], rawPath: string): boolean {
  const path = ` ${normalizeText(rawPath)} `;
  return names.some((n) => {
    const bare = n
      .replace(/\b(?:charter|civil|metro|township|twp|city|town|village|borough)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return bare.length >= 3 && path.includes(` ${bare} `);
  });
}

/**
 * A county's page that only lists a town's officers or contact details and never names the
 * town: a directory row on the county site, not the town's website. Short text, a phone or an
 * email, and either a contact path or several office titles.
 */
export function countyContactCard(
  gov: GovernmentIdentity,
  host: string,
  pageUrl: string,
  text: string,
): boolean {
  if (gov.gov_type === "county" || !COUNTY_HOST_RE.test(host)) return false;
  if (text.length > CONTACT_CARD_MAX_TEXT) return false;
  if (!PHONE_RE.test(text) && !/\b[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}\b/i.test(text)) return false;
  const lower = text.toLowerCase();
  const offices = OFFICE_LIST_WORDS.filter((w) => new RegExp(`\\b${w}s?\\b`).test(lower)).length;
  return CONTACT_PATH_RE.test(pathOf(pageUrl)) || offices >= OFFICE_LIST_MIN;
}

/**
 * Business a government's page carries: its agendas, minutes, budgets, ordinances, forms,
 * permits and notices, as words or as documents (a PDF or Word link). A county page about a
 * town that carries none of them is the county's card about the town, however it lists the
 * town's officers or meeting time. Not counted (the 2026-12-19 check, Coates MN on Dakota
 * County's site): a meeting schedule line ("Council Meetings: Second Monday, 6:30 p.m."), a
 * roster of the mayor, council and clerk, a tax or election line. An officer list or contact card
 * alone does not make a website (Desk ruling `odw-essentials-standard-strict`).
 */
const GOVERNMENT_BUSINESS_RE =
  /\b(?:pay (?:your |my |a )?(?:[a-z]+ ){0,3}bills?|utility bill(?:s|ing)?|agendas?|(?<!\d )minutes|packets?|budgets?|ordinances?|resolutions?|forms|permits?|notices?|hearings?|tax levy|levies|(?:19|20)\d\d levy|levy (?:certified|certification|hearing|rate)|documents|newsletters?|annual reports?|financial (?:reports?|statements?)|audits?)\b/i;
/** A document's address: a file (spaces allowed in the name) or a CMS document center. */
const DOCUMENT_HREF_RE =
  /\.(?:pdf|docx?|xlsx?)(?:[?#]|$)|\/(?:DocumentCenter|ArchiveCenter|AgendaCenter)\b|\/Archive\.aspx\b/i;
const CARD_EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9-]+\.[a-z]{2,}\b/i;
export const NO_GOVERNMENT_BUSINESS = "no_government_business";
/** Bound for the county card's own-content read (as judgeHomepage's). */
const OWN_CONTENT_INPUT_MAX = 300_000;
/** A page's main column: `<main>`, or the ARIA role CivicPlus and most themes put on a div. */
const MAIN_OPEN_RE = /<(main)(?=[\s>])[^<>]{0,2000}>/i;
const ROLE_MAIN_RE =
  /<(div|section|article|td)\s(?:[^<>]{0,2000}\s)?role\s*=\s*["']?main\b[^<>]{0,2000}>/i;
/** Tags that can hold a site's chrome. */
const BLOCK_TAG_RE =
  /<(\/?)(nav|header|footer|div|ul|table|section|aside)(?=[\s>/])([^<>]{0,2000})>/gi;
/**
 * What marks a plain element as the host's menu, banner or footer: its ARIA role, or an id the
 * site templates use for one (CivicLive's `menubar`, `header`, `footer` and `pubWrapper`; Revize's
 * and CivicPlus's containers). Ids only, never a class: a class such as `header` also marks a
 * heading in the page's own content.
 */
const CHROME_ATTR_RE =
  /(?:^|\s)(?:role\s*=\s*["']?(?:navigation|banner|contentinfo)\b|id\s*=\s*["']?(?:menu-?bar|(?:top|main|left|site|primary|secondary)-?(?:nav|menu)(?:igation|bar)?|navigation|navbar|(?:site|page)?-?(?:header|footer)|pubWrapper|breadcrumbs?|(?:siteLinks|gbs|bannerContainer|footerContainer|headerContainer|siteSidebar)TS|divToolbars)["'\s/]|id\s*=\s*["']?(?:menu-?bar|navigation|navbar|header|footer)$)/i;

/** The page without its scripts and comments: a tag inside one opens nothing. */
const markupOnly = (html: string): string =>
  html
    .slice(0, OWN_CONTENT_INPUT_MAX)
    .replace(/<script\b[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ");

/** Whether the page marks its main column (`<main>` or role="main"). */
const marksMainColumn = (html: string): boolean => {
  const h = markupOnly(html);
  return MAIN_OPEN_RE.test(h) || ROLE_MAIN_RE.test(h);
};
/** An element that opens the content: chrome still open there was never closed. */
const CONTENT_ATTR_RE =
  /(?:^|\s)(?:role\s*=\s*["']?main\b|id\s*=\s*["']?(?:(?:main|page|site)?[-_]?content|main)(?:["'\s/]|$))/i;

/** The text inside the element opened by `open`: to its matching close, or to the end. */
function elementBody(h: string, open: RegExpExecArray): string {
  const from = open.index + open[0].length;
  const tags = new RegExp(`<(/?)${open[1]}(?=[\\s>/])[^<>]{0,2000}>`, "gi");
  tags.lastIndex = from;
  let depth = 1;
  for (let m = tags.exec(h); m; m = tags.exec(h)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return h.slice(from, m.index);
  }
  return h.slice(from);
}

/**
 * The page's own content: its main column when it marks one (MAIN_OPEN_RE, ROLE_MAIN_RE), with
 * the site's navigation, banner and footer removed. A county site's menu ("Public Notices",
 * "Budget & Financial Reports") is the county's business, not the town's, and its length is not
 * the town's page. CivicPlus and CivicLive build that chrome from plain divs (Overton Township PA
 * and Long Creek Township ND, 2026-12-22), so an element also counts as chrome by its role or id
 * (CHROME_ATTR_RE). One linear pass over the tags; a chrome element left unclosed is kept.
 */
export function ownContentHtml(html: string): string {
  const h = markupOnly(html);
  const open = MAIN_OPEN_RE.exec(h) ?? ROLE_MAIN_RE.exec(h);
  // The title is not content: it can name the host ("The Official Website of Example County").
  const body = open
    ? elementBody(h, open)
    : h.replace(/<title\b[^<>]{0,500}>[^<]{0,5000}<\/title>/i, " ");
  let out = "";
  let kept = 0;
  // The chrome element being dropped: its tag, where it opened, and how deep its own tag nests.
  let tag = "";
  let depth = 0;
  let dropFrom = 0;
  for (const m of body.matchAll(BLOCK_TAG_RE)) {
    const name = m[2]!.toLowerCase();
    if (depth > 0) {
      if (!m[1] && CONTENT_ATTR_RE.test(m[3] ?? "")) {
        out += " ";
        kept = m.index;
        depth = 0;
        continue;
      }
      if (name !== tag) continue;
      depth += m[1] ? -1 : 1;
      if (depth === 0) {
        out += " ";
        kept = m.index + m[0].length;
      }
    } else if (!m[1] && (/^(?:nav|header|footer)$/.test(name) || CHROME_ATTR_RE.test(m[3] ?? ""))) {
      out += body.slice(kept, m.index);
      dropFrom = m.index;
      tag = name;
      depth = 1;
    }
  }
  return out + body.slice(depth > 0 ? dropFrom : kept);
}

/** A URL path with its %-escapes decoded ("/Society%20Hill/Minutes"); as given when malformed. */
function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * A host's own records about a place, not the place's: its tax roll, statements and census profile.
 * Never a bare "tax" or "assessment": "Tax levy ordinance", "2026 tax rates" are the town's.
 */
const HOST_RECORD_RE =
  /\b(?:assessment (?:books?|rolls?)|assessors?|tax (?:statements?|office|rolls?|maps?|equalization)|census|plat (?:books?|maps?)|parcels?)\b/i;
/**
 * Whether a link leads to such a record, by its words or its address: "Assessment book", or
 * "/County Offices/Tax Office/Meeting Sheets.docx" (Long Creek Township ND).
 */
const hostRecord = (href: string, words: string): boolean =>
  HOST_RECORD_RE.test(`${words} ${safeDecode(href).replace(/[-_/.+]+/g, " ")}`);

/** Whether a link is a document or names business (its text or address). */
function businessLink(href: string, text: string): boolean {
  return DOCUMENT_HREF_RE.test(href) || GOVERNMENT_BUSINESS_RE.test(text) ||
    GOVERNMENT_BUSINESS_RE.test(href.replace(/[-_/.]+/g, " "));
} // prettier-ignore

/**
 * A business link anywhere on the page that belongs to this government: under the page's own
 * path (/coates/agendas from /coates) or naming it in its path. A town's own sub-menu or sidebar
 * on a county CMS sits outside `<main>` or in a `<nav>`; the county's site-wide menu does not
 * lead under the town's page.
 */
function ownBusinessLink(html: string, pageUrl: string, names: readonly string[]): boolean {
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return false;
  }
  const own = safeDecode(base.pathname).replace(/\/+$/, "");
  for (const { url, text } of anchors(html, pageUrl)) {
    if (url.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    const path = safeDecode(url.pathname);
    const under = own.length > 1 && path.toLowerCase().startsWith(`${own.toLowerCase()}/`);
    // "/franklin-county-forms" is the county's, though Franklin Township shares its name.
    const notCounty = path.replace(/[a-z0-9]+[-_ ]county\b/gi, " ");
    if (!under && !pathNamesGovernment(names, notCounty)) continue;
    if (businessLink(path, text) && !hostRecord(path, text)) return true;
  }
  return false;
}

/** A county's association of its townships (mcta.info, "Morrow County Township Association"). */
const TOWNSHIP_ASSOCIATION_RE =
  /\bcounty (?:association of townships?|townships? (?:trustees? )?association)\b/i;
/** A state portal's page about each of its cities or counties (georgia.gov/cities-counties/). */
const STATE_PORTAL_PLACE_RE =
  /^https?:\/\/(?:www\.)?(?:georgia\.gov\/cities-counties|maine\.gov\/local)\/./i;
export const ASSOCIATION_HOST_CONTACT = "association_host_contact_page";
export const STATE_HOST_CONTACT = "state_host_contact_page";

/**
 * The body whose site hosts this page about the government, as the reason a card there is turned
 * down for; null when the host is not known to be another body's. Known only by the host or the
 * title: a county under a name that does not say so (montcalm.us, leelanau.gov) is not recognised,
 * nor are the states' own platforms for town sites (local.wv.gov, in.gov/towns), where the page
 * is the government's own.
 */
export function hostedBy(
  gov: GovernmentIdentity,
  host: string,
  pageUrl: string,
  titles: readonly string[] = [],
): string | null {
  if (gov.gov_type === "county") return null;
  if (COUNTY_HOST_RE.test(host)) return COUNTY_HOST_CONTACT;
  if (STATE_PORTAL_PLACE_RE.test(pageUrl)) return STATE_HOST_CONTACT;
  // Not at the root: that is the association's own homepage, judged by its title.
  if (pathOf(pageUrl).length > 1 && titles.some((t) => TOWNSHIP_ASSOCIATION_RE.test(t)))
    return ASSOCIATION_HOST_CONTACT;
  return null;
}

/**
 * Whether the page sits on a site that may be another body's: a county's host, or a deeper page of
 * a host that does not carry the government's name. Wider than hostedBy, for picking the pages a
 * change to the hosted-page rules could touch (scripts/website-rules-replay.mjs --hosted).
 */
export function maybeHosted(gov: GovernmentIdentity, pageUrl: string): boolean {
  const host = hostOf(pageUrl);
  if (gov.gov_type === "county" || !host) return false;
  if (COUNTY_HOST_RE.test(host)) return true;
  return pathOf(pageUrl).length > 1 && !hostNamesGovernment(gov, host);
}

/** Own content shorter than this shows nothing either way (a frameset, a script shell). */
const CARD_MIN_TEXT = 80;
/** Words of a card without a phone or an email: officers, a meeting, a census count. */
const CARD_WORDS_RE =
  /\b(?:council ?(?:members?|m[ae]n|persons?)?|trustees?|supervisors?|clerk|treasurer|mayor|board|population|census|township|town of|village of|city of)\b/i;
/**
 * A link to the government's own rules or doings under words GOVERNMENT_BUSINESS_RE does not read
 * in running text ("Zoning Regulations" on Auglaize County OH's township pages).
 */
const OWN_RULES_LINK_RE =
  /\b(?:regulations?|by-?laws?|(?:city|town|village|municipal|zoning|building) codes?|charter|zoning map|meetings?|applications?|announcements?|news)\b/i;
/** The town office's own notice: "Holiday Closings: July 3 2026" (Pamplin VA). */
const OFFICE_NOTICE_RE = /\b(?:holiday|office) (?:closings?|closures?)\b/i;
/** The page says it is the government's own site ("Welcome to the official website of ..."). */
const SELF_OFFICIAL_RE = /\bofficial (?:web ?site|site|web ?page|home ?page) (?:of|for)\b/i;

/**
 * A page on another body's site (a county's, a township association's, a state portal's) that
 * names the government but carries none of its business: a history paragraph and the town's office
 * address (Westfield IL on its county's site, the 2026-12-18 check), its officer roster and
 * meeting time (Coates MN, the 2026-12-19 check), a population and the council's names with no
 * phone (Livonia IN, the 2026-12-22 check). Read on the page's own content (ownContentHtml): any
 * business word (GOVERNMENT_BUSINESS_RE) or document link there keeps it, as does a business link
 * of this government's anywhere on the page (ownBusinessLink). Its own content over
 * CONTACT_CARD_MAX_TEXT keeps it too, unless the page marks its main column: then the length is
 * surely the page's own, and a long history is still no business (Overton Township PA, 2026-12-22).
 */
export function hostedNoBusinessCard(
  html: string,
  pageUrl: string,
  names: readonly string[],
): boolean {
  const own = ownContentHtml(html);
  const flat = decodeEntities(visibleText(own)).replace(/\s+/g, " ").trim();
  if (flat.length > CONTACT_CARD_MAX_TEXT && !marksMainColumn(html)) return false;
  if (!PHONE_RE.test(flat) && !CARD_EMAIL_RE.test(flat)) {
    if (flat.length < CARD_MIN_TEXT || !CARD_WORDS_RE.test(flat)) return false;
    if (!has(normalizeText(flat), names)) return false;
  }
  if (GOVERNMENT_BUSINESS_RE.test(flat) || OFFICE_NOTICE_RE.test(flat)) return false;
  const self = SELF_OFFICIAL_RE.exec(flat);
  if (self && has(normalizeText(flat.slice(self.index, self.index + 120)), names)) return false;
  for (const m of anchorTags(own)) {
    const h = HREF_RE.exec(m[1] ?? "");
    const href = decodeEntities((h?.[1] ?? h?.[2] ?? h?.[3] ?? "").trim());
    const words = visibleText(m[2] ?? "");
    if (hostRecord(href, words)) continue;
    if (OWN_RULES_LINK_RE.test(words) || DOCUMENT_HREF_RE.test(href)) return false;
  }
  return !ownBusinessLink(html.slice(0, OWN_CONTENT_INPUT_MAX), pageUrl, names);
}

/** hostedNoBusinessCard on a county's own host (COUNTY_HOST_RE). */
export function countyNoBusinessCard(
  gov: GovernmentIdentity,
  host: string,
  html: string,
  pageUrl = `https://${host}/`,
  names: readonly string[] = nameForms(gov).names,
): boolean {
  if (gov.gov_type === "county" || !COUNTY_HOST_RE.test(host)) return false;
  return hostedNoBusinessCard(html, pageUrl, names);
}

/** Reason of a hosted page that links the government's own website; OWN_SITE carries the address. */
export const NAMES_OWN_SITE = "hosted_page_names_own_site";
export const OWN_SITE = "own_site:";
/** A link that is only the words for a government's site: "Website", "Official Web Site". */
const SITE_WORDS_RE =
  /^ (?:visit )?(?:the |our )?(?:official )?(?:(?:city|town|village|township|borough)(?: of)?(?: s)? )?(?:official )?(?:web ?site|web ?page|home ?page) $/;

/** The words for a kind of government, in text and in host names. */
const KIND_WORDS = "city|town|village|township|twp|borough|boro|county";
const KIND_IN_TEXT_RE = new RegExp(`\\b(?:${KIND_WORDS})\\b`, "g");
/** What a host name says beside the place's: "cityof", "twp", "boropa". */
const KIND_IN_HOST_RE = new RegExp(`^(?:the)?(${KIND_WORDS})(?:of)?(?:[a-z]{2})?$`);
/** The kind words a government may go by; a Minnesota township is also "Ashland Town". */
const KINDS_OF: Record<string, readonly string[]> = {
  city: ["city"],
  town: ["town"],
  village: ["village"],
  township: ["township", "twp", "town"],
  borough: ["borough", "boro"],
};
/**
 * Whether a link's words or host say another kind of government of the same name: the City of
 * Oakmere's site is not the Township of Oakmere's.
 */
function namesOtherKind(
  gov: GovernmentIdentity,
  words: string,
  to: string,
  names: readonly string[],
): boolean {
  const own = /^(city|town|village|township|borough)\b/i.exec(gov.name)?.[1]?.toLowerCase();
  if (!own) return false;
  const mine = [...KINDS_OF[own]!, ...(gov.gov_type === "township" ? KINDS_OF["township"]! : [])];
  const inText = words.match(KIND_IN_TEXT_RE) ?? [];
  const label = compact(to.replace(/\.[a-z.]+$/, ""));
  const inHost = names
    .map((n) => KIND_IN_HOST_RE.exec(label.replace(compact(n), ""))?.[1])
    .filter((k) => k !== undefined);
  return [...inText, ...inHost].some((k) => !mine.includes(k));
}
/** A public web address: a name with a letters-only ending and no port. */
const PUBLIC_HOST_RE = /^[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * The government's own website as a page about it on another body's site names it ("Website:
 * bristolborough.com" on Bucks County's, 2026-12-22), or null. Only a link to the root of another
 * host, whose text is the name and the words for a site, or whose host carries the name and whose
 * text is its address or the words for a site: a parks, library or bill-payment site named after
 * the town has other words. Never the site of another kind of government of the same name
 * (namesOtherKind). The page itself must be a deeper page of a host without the name; the caller asks
 * only about hosts known to be another body's (hostedBy), so a town's own site on a platform
 * (in.gov/towns, a web host) is not lost for printing its other address.
 */
export function ownSiteNamed(
  gov: GovernmentIdentity,
  html: string,
  pageUrl: string,
  forms: NameForms = nameForms(gov),
): string | null {
  const host = bareHostOf(pageUrl);
  if (gov.gov_type === "county" || !host || pathOf(pageUrl).length <= 1) return null;
  if (hostNamesGovernment(gov, host, forms)) return null;
  for (const { url, text } of anchors(ownContentHtml(html), pageUrl)) {
    const to = bareHostOf(url.toString());
    if (!to || to === host || url.pathname.length > 1 || url.search) continue;
    if (url.port || !PUBLIC_HOST_RE.test(to)) continue;
    if (COUNTY_HOST_RE.test(to) || SEARCH_HOSTS.test(to)) continue;
    if (SOCIAL_HOSTS.test(to) || AGGREGATOR_HOSTS.test(to) || REFERENCE_HOSTS.test(to)) continue;
    // "Town of Love Valley's website": the name with a possessive is still the name.
    const words = [...forms.phrases, ...forms.names]
      .flatMap((n) => [n, `${n.trimEnd()}s `])
      .reduce((t, n) => t.split(n).join(" "), text);
    if (namesOtherKind(gov, words, to, forms.names)) continue;
    const site = SITE_WORDS_RE.test(` ${words.replace(/\s+/g, " ").trim()} `);
    // "Grosse Pointe Woods Website" names whose site it is, so its host need not (gpwmi.us).
    if (site && words !== text) return `${url.origin}/`;
    if (!hostNamesGovernment(gov, to, forms)) continue;
    const address =
      compact(text)
        .replace(/^https?/, "")
        .replace(/^www/, "") === compact(to);
    if (site || address) return `${url.origin}/`;
  }
  return null;
}

/** A link on a hosted page that may lead to the government's own website (ownSiteLeads). */
export interface OwnSiteLead {
  url: string;
  /** The link's words, normalized. */
  text: string;
  /** The words or the host say another kind of government ("City Website" for a town). */
  otherKind: boolean;
}

/**
 * Links on a page about the government that may be its own website, for a person to look at
 * (scripts/own-website-scan.mjs). Wider than ownSiteNamed, which turns pages down by itself: any
 * part of the page, a link whose words are only the government's name ("Town of Oakmere") when
 * the host carries the name, and "City Website" or "Town Website" with any host. A link that only
 * says "Website" to a host without the name is not one: county pages list every town's that way.
 */
export function ownSiteLeads(
  gov: GovernmentIdentity,
  html: string,
  pageUrl: string,
  forms: NameForms = nameForms(gov),
): OwnSiteLead[] {
  const host = bareHostOf(pageUrl);
  const out = new Map<string, OwnSiteLead>();
  for (const { url, text } of anchors(html, pageUrl, VISIBLE_TEXT_INPUT_MAX)) {
    const to = bareHostOf(url.toString());
    if (!to || !host || to === host || to.endsWith(`.${host}`)) continue;
    if (url.port || !PUBLIC_HOST_RE.test(to)) continue;
    if (COUNTY_HOST_RE.test(to) || SEARCH_HOSTS.test(to) || SOCIAL_HOSTS.test(to)) continue;
    if (AGGREGATOR_HOSTS.test(to) || REFERENCE_HOSTS.test(to)) continue;
    const words = [...forms.phrases, ...forms.names]
      .flatMap((n) => [n, `${n.trimEnd()}s `])
      .reduce((t, n) => t.split(n).join(" "), text)
      .trim();
    const named = hostNamesGovernment(gov, to, forms);
    const site = SITE_WORDS_RE.test(` ${words.replace(/\s+/g, " ")} `);
    const kind = (words.match(KIND_IN_TEXT_RE) ?? []).length > 0;
    const address =
      compact(text)
        .replace(/^https?/, "")
        .replace(/^www/, "") === compact(to);
    const saysName = words !== text.trim();
    // Below the homepage only when the words are the name and "website" (a site on WordPress.com).
    if ((url.pathname.length > 1 || url.search) && !(site && saysName)) continue;
    if (!(site && (named || saysName || kind)) && !(named && (address || words === ""))) continue;
    if (out.has(to) || text.trim() === "") continue;
    const otherKind = namesOtherKind(gov, words, to, forms.names);
    out.set(to, { url: url.toString(), text: text.trim(), otherKind });
  }
  return [...out.values()];
}

/**
 * Directories that list governments' contacts and links but are nobody's own website: a state
 * municipal league's member directory (the Georgia Municipal Association's gacities.com), and
 * city-data portals. A listing or a research proposal that lands there cannot vouch for it.
 * Guides that give each place a page are the same (2026-12-22: eight governments held one): a
 * state's encyclopedia or travel site, the Michigan Townships Association's finder, an internet
 * provider's town pages, the volunteer genealogy pages of USGenWeb.
 */
export const AGGREGATOR_HOSTS =
  /(?:^|\.)(?:gacities\.com|city-data\.com|usa\.com|ballotpedia\.org|usmayors\.org|naco\.org|worldpopulationreview\.com|encyclopediaofarkansas\.net|travelok\.com|michigantownships\.org|lakesnwoods\.com|coalcampusa\.com|wiktel\.com|rootsweb\.(?:ancestry\.)?com|[a-z]{2}genweb\.(?:us|net|org|com))$|^(?:www\.)?[a-z]{2,}counties\.(?:com|org|net)$/i;

// The state association's apex (mocounties.com, txcounties.org) is a directory; the per-county
// subdomains some associations host (alfalfa.okcounties.org) are those counties' own sites.
/** Whether a host is a county's own (adamscounty.gov, co.mason.wa.us). */
export const isCountyHost = (host: string): boolean => COUNTY_HOST_RE.test(host);

export const COUNTY_HOST_ROSTER = "county_host_roster_page";
export const ROSTER_MAX_TEXT = 3_000;
export const ROSTER_MIN_SIBLINGS = 5;
// A name word is capitalized and is neither the type word nor a word of ordinary link text, so
// "Adams Township Allen Township" is two names and "Visit Our Township" none.
const NAME_WORD =
  "(?!(?:Township|Twp|Town|Village|City|Borough|The|Our|To|About|Visit|Welcome|Contact|Annual|Elected|Of|And|For|In|On|Your|This|View|Find|Pay)\\b)[A-Z][A-Za-z'.-]+";
const SIBLING_NAME_RE = new RegExp(
  `\\b(?:${NAME_WORD}(?: ${NAME_WORD}){0,2} (?:Township|Twp)|(?:Town|Village|City|Borough) of ${NAME_WORD}(?: ${NAME_WORD}){0,2})\\b`,
  "g",
);

/**
 * A short page on a county's host that lists the county's other townships or towns (a sidebar of
 * "Adams Township, Allen Township, ...") is the county's roster with one government's row open,
 * not that government's website: the page is shared by all of them (decided 2026-10-15,
 * website-research skill). Kroschel MN and Eden IL, accepted in October, read this way; a page
 * with content of its own is longer than ROSTER_MAX_TEXT.
 */
export function countyRosterPage(
  gov: GovernmentIdentity,
  host: string,
  text: string,
  ownNames: readonly string[],
): boolean {
  if (gov.gov_type !== "township" || !COUNTY_HOST_RE.test(host)) return false;
  // Markup leaves runs of whitespace; length and names are read on the collapsed text.
  const flat = decodeEntities(text).replace(/\s+/g, " ").trim();
  if (flat.length > ROSTER_MAX_TEXT) return false;
  const others = new Set<string>();
  for (const m of flat.matchAll(SIBLING_NAME_RE)) {
    const norm = normalizeText(m[0]);
    if (!ownNames.some((n) => n.trim().length >= 3 && norm.includes(n))) others.add(norm);
  }
  return others.size >= ROSTER_MIN_SIBLINGS;
}

/** Census name prefixes and the words a site uses for that kind of government. */
const TYPE_WORDS: readonly [RegExp, readonly string[]][] = [
  [/^charter township of /, ["charter township", "township", "twp"]],
  [/^(?:civil|metro) township of /, ["township", "twp"]],
  [/^township of /, ["township", "twp", "town"]],
  [/^city and county of /, ["city and county", "city", "county"]],
  [/^city and borough of /, ["city and borough", "city", "borough"]],
  [/^city of /, ["city"]],
  [/^town of /, ["town", "township"]],
  [/^village of /, ["village"]],
  [/^borough of /, ["borough", "boro"]],
  [/^county of /, ["county"]],
  [/^parish of /, ["parish"]],
  [/^plantation of /, ["plantation"]],
];

/** Lowercases, decodes common entities and folds spelling variants so names compare. */
export function normalizeText(s: string): string {
  return ` ${decodeEntities(s)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’.]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\bsaint\b/g, "st")
    .replace(/\bmount\b/g, "mt")
    .replace(/\bfort\b/g, "ft")
    .replace(/\s+/g, " ")
    .trim()} `;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#0*39;|&apos;|&#x0*27;|&rsquo;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

const compact = (s: string) => s.replace(/[^a-z0-9]/g, "");

export interface NameForms {
  /** Bare names, normalized and space-padded: " st joseph ". */
  names: string[];
  /** Type-qualified phrases: " city of st joseph ", " st joseph city ". */
  phrases: string[];
  /** Bare names with spaces removed, for hostnames and run-together titles. */
  compacts: string[];
  /** True when the bare name alone is too generic to identify the government. */
  generic: boolean;
  /**
   * A name joined by "and" with the "and" dropped and the spaces removed ("peapackgladstone").
   * Matched only as a whole hostname label, bare or typed, never as a substring: "towncountry"
   * runs inside "downtowncountryclub".
   */
  joinedLabels: string[];
  /** The name typed for two governments at once, run together ("townandvillageofcastile"). */
  jointTitles: string[];
}

/** Splits a Census UNIT_NAME into the forms a website would use for it. */
/** Articles and prepositions a Spanish place name drops in everyday use (El Paso de Robles). */
const SPANISH_PARTICLES: ReadonlySet<string> = new Set(["el", "la", "los", "las", "de", "del"]);

const NUMBER_WORDS = "one two three four five six seven eight nine ten".split(" ");
/** Kinds of government that share a site with a namesake. */
const JOINT_KINDS: readonly string[] = ["city", "town", "township", "village", "borough"];

export function nameForms(gov: GovernmentIdentity): NameForms {
  const lower = gov.name.toLowerCase().trim();
  const typeEntry = TYPE_WORDS.find(([re]) => re.test(lower));
  let words: readonly string[] = typeEntry ? typeEntry[1] : [];
  const rest = lower.includes(" of ") ? lower.slice(lower.indexOf(" of ") + 4) : lower;
  const core = normalizeText(rest).trim();
  const variants = new Set<string>([core]);
  // "ATHENS-CLARKE COUNTY", "BATON ROUGE-EAST BATON ROUGE": each part is a name the site may use.
  const withoutSuffix = core.replace(/ (?:county|parish)$/, "");
  variants.add(withoutSuffix);
  // Massachusetts towns with a city government: "CITY OF METHUEN TOWN" is Methuen.
  if (/^city of .+ town$/.test(lower)) variants.add(core.replace(/ town$/, ""));
  // The Census repeats the type after the name: "CITY OF MT JULIET CITY" is Mt Juliet.
  const repeated = /^(city|town|village|borough) of .+ (city|town|village|borough)$/.exec(lower);
  if (repeated && repeated[1] === repeated[2]) variants.add(core.replace(/ \w+$/, ""));
  // A different type after the name: "TOWN OF POST OAK BEND CITY" is the City of Post Oak Bend.
  // The site names itself by the trailing type ("City of X", "X City"), so that word joins the
  // type words, and the name without it is a variant. The full name stays a variant too.
  const trailing = /^(?:town|village|borough|township) of (.+) (city|town|village|borough)$/.exec(
    lower,
  );
  const trailingType = trailing?.[2];
  if (trailing && trailingType && !lower.startsWith(`${trailingType} of `)) {
    const inner = normalizeText(trailing[1] ?? "").trim();
    if (inner.length > 0) {
      variants.add(inner);
      if (!words.includes(trailingType)) words = [...words, trailingType];
    }
  }
  // Spanish long forms: "EL PASO DE ROBLES" is known as Paso Robles. Only names of three or more
  // words lose their particles, so "LA PORTE" or "DE SOTO" keep their only distinctive word.
  const coreWords = core.split(" ");
  if (coreWords.length >= 3) {
    const bare = coreWords.filter((w) => !SPANISH_PARTICLES.has(w));
    if (bare.length >= 2 && bare.length < coreWords.length) variants.add(bare.join(" "));
  }
  // "PEAPACK AND GLADSTONE" (or "&", folded to "and") is "Peapack Gladstone" or
  // "Peapack-Gladstone" on its own site. Only the whole name without the joining "and" is
  // added, never one part alone: Gladstone OR is not Peapack and Gladstone.
  const joined = new Set<string>();
  for (const v of [...variants]) {
    if (/^\S.* and .*\S$/.test(v)) joined.add(v.replace(/ and /g, " "));
  }
  for (const part of rest.split("-")) {
    const p = normalizeText(part)
      .trim()
      .replace(/ (?:county|parish)$/, "");
    if (p.length >= 4) variants.add(p);
  }
  // "CHEVY CHASE SECTION THREE" is Section 3 on its own site. Only the last word.
  for (const v of [...variants]) {
    const numeral = /^(.+ )(one|two|three|four|five|six|seven|eight|nine|ten)$/.exec(v);
    if (numeral) variants.add(`${numeral[1]}${NUMBER_WORDS.indexOf(numeral[2]!) + 1}`);
  }
  const names = [...variants].filter((v) => v.length > 0);
  const phrases: string[] = [];
  const joint: string[] = [];
  for (const n of [...names, ...joined]) {
    for (const w of words) {
      phrases.push(` ${w} of ${n} `, ` ${n} ${w} `);
      // "Chevy Chase Village Section 3": the type word before the section.
      const section = /^(.+) (section \d+)$/.exec(n);
      if (section) phrases.push(` ${section[1]} ${w} ${section[2]} `);
      // One site for two governments of a name: "Town and Village of Castile", "DeTour Village
      // and Township". A whole title only (isRespelledTitle): their joint library is not theirs.
      if (JOINT_KINDS.includes(w))
        for (const k of JOINT_KINDS)
          if (k !== w) joint.push(`${w} and ${k} of ${n}`, `${n} ${k} and ${w}`);
    }
  }
  const stateName = STATE_NAMES[gov.state] ?? "";
  const generic = names.every(
    (n) =>
      n.length < 4 ||
      n === stateName ||
      CIVIC_WORDS.includes(n) ||
      /^(?:lake|union|center|centre|washington|jackson|franklin|lincoln|madison|clay|jefferson|grant|liberty|harrison|marion|monroe|green|greene|spring|pleasant|richland|salem|clinton|fairfield|perry|wayne|warren|hamilton)$/.test(
        n,
      ),
  );
  return {
    names: [...names, ...joined].map((n) => ` ${n} `),
    phrases,
    compacts: names.map(compact).filter((c) => c.length >= 4),
    generic,
    joinedLabels: [...joined].map(compact),
    jointTitles: joint.map(compact),
  };
}

const TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;
const META_RE =
  /<meta\s[^>]*(?:property|name)\s*=\s*["'](?:og:site_name|og:title|application-name)["'][^>]*>/gi;
const CONTENT_RE = /content\s*=\s*["']([^"']*)["']/i;

/** The page's own name for itself: <title> plus og:site_name / og:title. */
export function pageTitles(html: string): string[] {
  const out: string[] = [];
  const t = TITLE_RE.exec(html);
  if (t?.[1]) out.push(t[1].replace(/\s+/g, " ").trim());
  for (const m of html.matchAll(META_RE)) {
    const c = CONTENT_RE.exec(m[0]);
    if (c?.[1]) out.push(c[1].trim());
  }
  return out.filter((s) => s.length > 0);
}

/** The page's head, or nothing when it never closes. */
function headOf(html: string): string {
  const end = html.search(/<\/head\s*>|<body[\s>]/i);
  return end < 0 ? "" : html.slice(0, end);
}

/** Input bound for visibleText: the most a fetched body can hold (website-verify's MAX_BODY_BYTES). */
export const VISIBLE_TEXT_INPUT_MAX = 2_000_000;

/**
 * Visible text: scripts, styles, comments and tags removed, then bounded to `maxChars`.
 *
 * The bound applies to the text, not the HTML. Cutting the HTML first broke 1-2 MB WordPress
 * homepages (juneau.org, cityofmentor.com, fortpayne.org, 2026-11-28): the cut fell inside an
 * inline <style> block, so the unclosed CSS survived as "text" ("categories", "recent posts"
 * class names counted as blog marks) and the real navigation after it was never read: no civic
 * words, and the content_site rule withdrew real government sites. An unclosed script or style
 * at the end of a truncated body is dropped rather than kept as text.
 */
export function visibleText(html: string, maxChars = 300_000): string {
  return html
    .slice(0, VISIBLE_TEXT_INPUT_MAX)
    .replace(/<script[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<style[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<[^>]+>/g, " ")
    .slice(0, maxChars);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

/** True when most letters in a title are outside the Latin script (a resold domain). */
function foreignScript(title: string): boolean {
  const letters = title.match(/\p{L}/gu) ?? [];
  if (letters.length < 6) return false;
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  return latin / letters.length < 0.5;
}

/**
 * True when the title names a government that is not this one: another place ("Gallia County"
 * on a city's candidate), or this name at another level ("City of Westhope" for the township).
 */
function namesOtherGovernment(
  titleNorm: string,
  forms: NameForms,
  govType: string,
  isOurs: (typedName: string, place: string) => boolean = () => false,
): boolean {
  const mentionsUs =
    has(titleNorm, forms.names) ||
    forms.compacts.some((c) => c.length >= 6 && compact(titleNorm).includes(c)) ||
    // "Town of LeRay" is Le Ray: a short name run together, but only as the typed name itself.
    [...titleNorm.matchAll(TYPED_NAME_RE)].some((m) => forms.compacts.includes(m[1] ?? m[2] ?? ""));
  if (!mentionsUs) {
    // "City of Carmel" on Carmel-by-the-Sea's site is a short form of us, not another place.
    const ourWords = new Set(forms.names.flatMap((n) => n.trim().split(" ")));
    for (const m of titleNorm.matchAll(TYPED_NAME_RE)) {
      const place = m[1] ?? m[2] ?? "";
      if (!NOT_A_PLACE.has(place) && !ourWords.has(place) && !isOurs(m[0], place)) return true;
    }
    return false;
  }
  const titleCompact = compact(titleNorm);
  const levelHit = (words: readonly string[]) =>
    forms.compacts.some((c) =>
      words.some((w) => titleCompact.includes(`${w}of${c}`) || titleCompact.includes(`${c}${w}`)),
    );
  const own = LEVEL_WORDS[govType] ?? [];
  if (levelHit(own)) return false;
  return Object.entries(LEVEL_WORDS).some(([level, words]) => level !== govType && levelHit(words));
}

/** Menu entries of a government's own site; each needs the other. */
const OWN_MENU = [[" public meetings "], [" boards and commissions "]] as const;

/** A title that is a government's name and nothing of an office's: "Portal | Vanderburgh County, IN". */
function isBareTitle(titleNorm: string, names: readonly string[], state: string): boolean {
  const rest = names
    .reduce((t, name) => t.replaceAll(` ${name} `, "  "), titleNorm)
    .replaceAll(` ${STATE_NAMES[state] ?? state.toLowerCase()} `, "  ")
    .replaceAll(` ${state.toLowerCase()} `, "  ");
  return /^(?: |\b(?:portal|home|homepage|page|official|website|site|welcome|to|the)\b)*$/.test(
    rest,
  );
}

/** The site's title cut off by its builder: "Town Of Northumberla" on Northumberland's. */
const CUT_NAME_MIN = 8;
const isCutName = (titleNorm: string, place: string, forms: NameForms): boolean =>
  place.length >= CUT_NAME_MIN &&
  titleNorm.trimEnd().endsWith(` ${place}`) &&
  forms.compacts.some((c) => c.startsWith(place));

/**
 * Merged townships under their initials: "FUN Township" whose page spells out "Franklin Union
 * Needham Township" (merged 2022; the Census keeps the name of the first). Our name must be one of
 * the words the initials stand for.
 */
function isMergedInitials(place: string, textNorm: string, forms: NameForms): boolean {
  if (!/^[a-z]{2,5}$/.test(place)) return false;
  const spelled = [...place].map((l) => `${l}[a-z]{2,}`).join(" ");
  return [...textNorm.matchAll(new RegExp(` (${spelled}) (?:township|twp) `, "g"))].some((m) =>
    has(` ${m[1]} `, forms.names),
  );
}

/**
 * A title that is the typed name, alone or jointly with a namesake's ("Town and Village of
 * Castile"), in another spelling, and nothing more: spaced differently ("Town
 * of Jean Lafitte" for the Census's JEAN LA FITTE), or, when it also says the state, one vowel off
 * ("Town of Pottawattomie Park, Indiana" for POTTAWATTAMIE).
 */
const RESPELLED_MIN = 12;
const VOWEL_OFF_MIN = 12;
function isRespelledTitle(titles: readonly string[], forms: NameForms, state: string): boolean {
  const typed = forms.phrases.map(compact);
  // One vowel off a short name is another place (Elmira and Almira are both Michigan townships).
  const long = forms.compacts.filter((c) => c.length >= VOWEL_OFF_MIN);
  const vowelOff = typed.filter((c) => long.some((n) => c.includes(n)));
  const states = [STATE_NAMES[state], state.toLowerCase()].filter((x) => x !== undefined);
  const segments = titles.map((t) => decodeEntities(t).split(/\s+[-–—|:]\s+/));
  // Joint names stand alone, but for "Home" or a county in brackets: in "X Historical Society |
  // Town and Village of X" they say where the society is.
  const isJoint = (segment: string) => {
    const words = normalizeText(segment).trim();
    const st = states.find((x) => words.endsWith(` ${x}`));
    return forms.jointTitles.includes(compact(st ? words.slice(0, -st.length) : words));
  };
  if (
    segments.some(
      (all) =>
        all.some(isJoint) &&
        all.every(
          (x) => isJoint(x) || /^\s*\(.*\)\s*$/.test(x) || isBareTitle(normalizeText(x), [], state),
        ),
    )
  )
    return true;
  return segments.flat().some((segment) => {
    const words = normalizeText(segment).trim();
    const st = states.find((x) => words.endsWith(` ${x}`));
    const own = compact(st ? words.slice(0, -st.length) : words);
    // A handle run together ("cityofsteele") is a host's or an account's name, not a title.
    if (own.length < RESPELLED_MIN || !words.includes(" ")) return false;
    if (typed.includes(own)) return true;
    return st !== undefined && vowelOff.some((c) => isOneVowelOff(c, own));
  });
}

function isOneVowelOff(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const off = [...a].map((ch, i) => ch + b[i]!).filter((pair) => pair[0] !== pair[1]);
  return off.length === 1 && /^[aeiou]{2}$/.test(off[0]!);
}

/**
 * Where a page sends the browser without an HTTP redirect: a meta refresh or a
 * `location = "..."` script on a near-empty page. The job follows one such hop.
 */
export function clientRedirectTarget(html: string, baseUrl: string): string | null {
  if (html.length > 8_000) return null;
  const meta =
    /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["']\s*\d+\s*;\s*(?:url\s*=\s*)?['"]?([^"'>]+)/i.exec(
      html,
    );
  const js =
    /(?:window\.|document\.)?location(?:\.href)?\s*(?:=|\.replace\(|\.assign\()\s*["']([^"']+)["']/i.exec(
      html,
    );
  const target = meta?.[1] ?? js?.[1];
  if (!target) return null;
  try {
    const u = new URL(target.trim(), baseUrl);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const has = (haystack: string, needles: readonly string[]) =>
  needles.some((n) => haystack.includes(n));

/**
 * Another county's government, not this one's: the page names a county where a government with
 * this exact Census name also exists (Jackson Township, Franklin County OH) and never names the
 * government's own county (Jackson Township, Pickaway County OH). Returns that other county, or
 * null. Only for governments whose name is shared inside their state; a page that names both
 * counties, or neither, is left to the ordinary checks.
 */
export function countyMismatch(
  html: string,
  ownCounty: string | null | undefined,
  sameNameCounties: readonly string[],
): string | null {
  if (!ownCounty || sameNameCounties.length === 0) return null;
  const text = normalizeText(visibleText(html));
  const named = (county: string) => {
    const c = normalizeText(county).trim();
    return c !== "" && new RegExp(` ${c} (?:county|parish) `).test(text);
  };
  if (named(ownCounty)) return null;
  return sameNameCounties.find((c) => named(c)) ?? null;
}

/** The first three digits of each state's ZIP codes, as inclusive ranges. */
const ZIP_PREFIXES: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  AL: [[350, 369]], AK: [[995, 999]], AZ: [[850, 865]], AR: [[716, 729]], CA: [[900, 961]],
  CO: [[800, 816]], CT: [[60, 69]], DE: [[197, 199]], DC: [[200, 205]], FL: [[320, 349]],
  GA: [[300, 319], [398, 399]], HI: [[967, 968]], ID: [[832, 838]], IL: [[600, 629]],
  IN: [[460, 479]], IA: [[500, 528]], KS: [[660, 679]], KY: [[400, 427]], LA: [[700, 714]],
  ME: [[39, 49]], MD: [[206, 219]], MA: [[10, 27], [55, 55]], MI: [[480, 499]],
  MN: [[550, 567]], MS: [[386, 397]], MO: [[630, 658]], MT: [[590, 599]], NE: [[680, 693]],
  NV: [[889, 898]], NH: [[30, 38]], NJ: [[70, 89]], NM: [[870, 884]],
  NY: [[5, 5], [63, 63], [100, 149]], NC: [[270, 289]], ND: [[580, 588]], OH: [[430, 459]],
  OK: [[730, 749]], OR: [[970, 979]], PA: [[150, 196]], RI: [[28, 29]], SC: [[290, 299]],
  SD: [[570, 577]], TN: [[370, 385]], TX: [[733, 733], [750, 799], [885, 885]],
  UT: [[840, 847]], VT: [[50, 59]], VA: [[201, 201], [220, 246]], WA: [[980, 994]],
  WV: [[247, 268]], WI: [[530, 549]], WY: [[820, 831]],
}; // prettier-ignore

const zipIn = (state: string, zip: string): boolean =>
  (ZIP_PREFIXES[state] ?? []).some(([lo, hi]) => {
    const p = Number(zip.slice(0, 3));
    return p >= lo && p <= hi;
  });

const STATE_CODE_OF: ReadonlyMap<string, string> = new Map(
  Object.entries(STATE_NAMES).map(([code, name]) => [name, code]),
);
/** Every state's name, longest first ("west virginia" before "virginia"). */
const STATE_NAME_ALT = [...STATE_CODE_OF.keys()].sort((a, b) => b.length - a.length).join("|");
const STATE_CODE_ALT = Object.keys(STATE_NAMES).join("|");
/** "OH 44230" / "Ohio, 44230": a state and the ZIP code after it. */
const CODE_ZIP_RE = new RegExp(`\\b(${STATE_CODE_ALT})\\.?,?\\s+(\\d{5})(?:-\\d{4})?\\b`, "g");
const NAME_ZIP_RE = new RegExp(`\\b(${STATE_NAME_ALT}),?\\s+(\\d{5})(?:-\\d{4})?\\b`, "gi");
/** A place's kind between its name and the state: "Chippewa Township, OH". */
const KIND_WORD = "(?:charter township|township|twp|city|town|village|borough|county|parish)";
/** What makes a state's name after a comma a county or a place instead ("Clinton, Indiana County"). */
const STATE_AS_PLACE = `(?!\\s+(?:co\\b|${KIND_WORD}|river|street|avenue|road))`;

/** Each state's land neighbours: a border township's post office can be in one of them. */
const BORDERS: Readonly<Record<string, string>> = {
  AL: "FL GA MS TN", AZ: "CA CO NM NV UT", AR: "LA MO MS OK TN TX", CA: "AZ NV OR",
  CO: "AZ KS NE NM OK UT WY", CT: "MA NY RI", DE: "MD NJ PA", FL: "AL GA", GA: "AL FL NC SC TN",
  ID: "MT NV OR UT WA WY", IL: "IA IN KY MO WI", IN: "IL KY MI OH", IA: "IL MN MO NE SD WI",
  KS: "CO MO NE OK", KY: "IL IN MO OH TN VA WV", LA: "AR MS TX", ME: "NH", MD: "DE PA VA WV",
  MA: "CT NH NY RI VT", MI: "IN OH WI", MN: "IA ND SD WI", MS: "AL AR LA TN",
  MO: "AR IA IL KS KY NE OK TN", MT: "ID ND SD WY", NE: "CO IA KS MO SD WY", NV: "AZ CA ID OR UT",
  NH: "MA ME VT", NJ: "DE NY PA", NM: "AZ CO OK TX UT", NY: "CT MA NJ PA VT", NC: "GA SC TN VA",
  ND: "MN MT SD", OH: "IN KY MI PA WV", OK: "AR CO KS MO NM TX", OR: "CA ID NV WA",
  PA: "DE MD NJ NY OH WV", RI: "CT MA", SC: "GA NC", SD: "IA MN MT ND NE WY",
  TN: "AL AR GA KY MO MS NC VA", TX: "AR LA NM OK", UT: "AZ CO ID NM NV WY", VT: "MA NH NY",
  VA: "KY MD NC TN WV", WA: "ID OR", WV: "KY MD OH PA VA", WI: "IA IL MI MN",
  WY: "CO ID MT NE SD UT",
}; // prettier-ignore

/** Traditional abbreviations, as written with a point or after a comma ("Alba, Tex."). */
const OLD_ABBREVIATIONS: Readonly<Record<string, string>> = {
  AL: "Ala", AZ: "Ariz", AR: "Ark", CA: "Calif", CO: "Colo", CT: "Conn", DE: "Del", FL: "Fla",
  IL: "Ill", IN: "Ind", KS: "Kan|Kans", KY: "Ken", MA: "Mass", MI: "Mich", MN: "Minn", MS: "Miss",
  MT: "Mont", NE: "Neb|Nebr", NV: "Nev", ND: "N\\.? ?Dak", OK: "Okla", OR: "Ore", PA: "Penn|Penna",
  SD: "S\\.? ?Dak", TN: "Tenn", TX: "Tex", WA: "Wash", WV: "W\\.? ?Va", WI: "Wis|Wisc",
  WY: "Wyo",
}; // prettier-ignore
/** ", Tx" / ", Tex" / "Mich.": our state written neither in full nor as a capital code. */
function abbreviatesState(raw: string, state: string): boolean {
  const code = [...state].map((c) => `[${c}${c.toLowerCase()}]`).join("");
  const dotted = `${state.charAt(0)}\\.\\s?${state.charAt(1)}\\.`;
  const old = OLD_ABBREVIATIONS[state];
  return new RegExp(
    `,\\s*${code}\\b|\\b${dotted}${old ? `|\\b(?:${old})\\.|,\\s*(?:${old})\\b` : ""}`,
  ).test(raw);
}

/** Whether text names the state: its name, its code in capitals, or a ZIP code of its own. */
function namesState(raw: string, state: string): boolean {
  const name = STATE_NAMES[state] ?? "";
  let norm = normalizeText(raw);
  if (state === "VA") norm = norm.replace(/ west virginia /g, " ");
  if (norm.includes(` ${name} `) || new RegExp(`\\b${state}\\b`).test(raw)) return true;
  if (abbreviatesState(raw, state)) return true;
  return [...raw.matchAll(/\b\d{5}\b/g)].some((m) => zipIn(state, m[0]));
}

/** A host that carries the state: "chippewatownshipmi.org", "lawrencemitownship.org", "x.mi.us". */
const HOST_KIND_TAIL_RE = /(?:gov|township|twp|city|town|village|borough|county)$/;
function hostNamesState(pageUrl: string, state: string): boolean {
  const labels = (hostOf(pageUrl) ?? "").split(".");
  const code = state.toLowerCase();
  const name = compact(STATE_NAMES[state] ?? "");
  return labels
    .slice(0, -1)
    .some(
      (l) =>
        compact(l).includes(name) ||
        compact(l).endsWith(code) ||
        compact(l).replace(HOST_KIND_TAIL_RE, "").endsWith(code),
    );
}

/** How far before a ZIP code the government's typed name still makes the address its own. */
const ADDRESS_WINDOW = 110;
/** What ends a line about the government: a copyright mark, a bar, a credit, a payment. */
const NOT_OUR_ADDRESS_RE =
  /[\u00a9|]|\bcopyright\b|\b(?:by|design\w*|pay\w*|bills?|checks?|remit\w*|bank|llc|inc|chamber)\b/i;

/**
 * A same-named government of another state, not this one: Chippewa Township MI was stored with
 * chippewatwp.com ("Chippewa Township, OH"), DeKalb TX with DeKalb IL's site (2026-12-22, the
 * same address listed for governments of two states). Returns that state's code, or null, when
 * - the title puts this government's name in another state ("DeKalb, IL"), never naming ours; or
 * - the page never names our state (in words, by code, abbreviation or ZIP), and the government's
 *   typed name is followed by an address in another whose post office has the same name ("Village
 *   of Brocton, 34 West Main Street, Brocton, NY 14716"). Any other town's address may be a web
 *   vendor's, a payment box's or a post office across the border. Never for a bordering state
 *   (Union City IN and OH) or a .gov host.
 * A host that carries our state is never held to either.
 */
export function stateMismatch(html: string, gov: GovernmentIdentity, pageUrl = ""): string | null {
  if (!ZIP_PREFIXES[gov.state] || hostNamesState(pageUrl, gov.state)) return null;
  const flat = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();
  const titles = flat(pageTitles(html).join(" | "));
  if (!namesState(titles, gov.state)) {
    for (const n of nameForms(gov).names) {
      const own = n
        .trim()
        .split(" ")
        .map((w) => (w === "st" ? "(?:st\\.?|saint)" : w))
        .join("[\\s.'’-]*");
      const re = new RegExp(
        `\\b${own}(?: ${KIND_WORD})?, ?(?:(${STATE_NAME_ALT})\\b${STATE_AS_PLACE}|(${STATE_CODE_ALT})(?=$| ?[|,:;.(–—-]| \\d| official\\b))`,
        "gi",
      );
      for (const m of titles.matchAll(re)) {
        const code = m[1] ? STATE_CODE_OF.get(m[1].toLowerCase()) : m[2];
        // "WASHINGTON, CO." is the county.
        if (m[2]?.toUpperCase() === "CO" && titles[m.index + m[0].length] === ".") continue;
        // A code counts in capitals only: "Dekalb, in the heart of" is not Indiana.
        if (code && code === code.toUpperCase() && code !== gov.state) return code;
      }
    }
  }
  const text = flat(visibleText(html));
  if (namesState(`${titles} | ${text}`, gov.state)) return null;
  if (/\.gov$/.test(hostOf(pageUrl) ?? "")) return null;
  const addresses = [
    ...[...text.matchAll(CODE_ZIP_RE)].map((m) => ({ at: m.index, state: m[1]!, zip: m[2]! })),
    ...[...text.matchAll(NAME_ZIP_RE)].map((m) => ({
      at: m.index,
      state: STATE_CODE_OF.get(m[1]!.toLowerCase()) ?? "",
      zip: m[2]!,
    })),
  ];
  const { names, phrases } = nameForms(gov);
  for (const { at, state, zip } of addresses) {
    if (!zipIn(state, zip) || (BORDERS[gov.state] ?? "").includes(state)) continue;
    const before = text.slice(Math.max(0, at - ADDRESS_WINDOW), at);
    if (NOT_OUR_ADDRESS_RE.test(before)) continue;
    const near = normalizeText(before);
    if (
      names.some((n) => near.endsWith(` ${n.trim()} `)) &&
      phrases.some((p) => near.includes(` ${p.trim()} `))
    )
      return state;
  }
  return null;
}

/**
 * A same-named government of another kind in this government's county, when the page's title is
 * its: "Town of Port Washington" stored for the City of Port Washington (Ozaukee WI), "Town of
 * Lockport" for the City of Lockport (Niagara NY), "Galien Township" for the Village of Galien
 * (2026-11-27). Returns that sibling's Census name, or null. The title must name the sibling
 * typed ("town of x", "x township") and never use this government's own type word: a shared
 * site ("Town & Village of Avon", "Village & Town of Somers") names both and is left alone, and
 * so is a title with no type word at all ("Princeton, WI"). The Census type alone is no guide:
 * many a "TOWN OF" calls itself a city, so only a sibling that exists is checked.
 */
export function siblingMismatch(
  title: string | null,
  gov: GovernmentIdentity,
  siblingNames: readonly string[],
): string | null {
  if (!title || siblingNames.length === 0) return null;
  const titleNorm = normalizeText(title);
  const lower = gov.name.toLowerCase().trim();
  const ownWords = TYPE_WORDS.find(([re]) => re.test(lower))?.[1] ?? [];
  if (ownWords.some((w) => titleNorm.includes(` ${w} `))) return null;
  // The own type word run into the name is still this government's: "CambriaTownship, Cambria
  // County" is the Township of Cambria, not the county (2026-11-28); "St. ClairTownship" glues only
  // the last word of a longer name.
  const glued = nameForms(gov).names.flatMap((n) =>
    ownWords
      .map((w) => compact(w))
      .flatMap((w) => [
        ` ${compact(n)}${w} `,
        ` ${n.trim()}${w} `,
        ` ${w}of${compact(n)} `,
        ` ${w}of ${n.trim()} `,
      ]),
  );
  if (has(titleNorm, glued)) return null;
  // After our bare name, a sentence says where the place is: "Dodge | Dodge, Nebraska is a
  // community of 600 in the northwest corner of Dodge County" is the village's title.
  const segments = title.split(/\s+[-–—|:]\s+/).map(normalizeText);
  const located = has(
    segments[0] ?? "",
    nameForms(gov).names.filter((n) => n === segments[0]),
  );
  const labels = segments.filter((s) => s.trim().split(" ").length < TITLE_SENTENCE_WORDS);
  for (const sibling of siblingNames) {
    const forms = nameForms({ name: sibling, gov_type: "", state: gov.state });
    const where = located && /^(?:county|parish) of /i.test(sibling) ? labels : [titleNorm];
    if (where.some((s) => has(s, forms.phrases))) return sibling;
  }
  return null;
}

/**
 * The Census kinds a township's same-named place can be. A Minnesota township and its city
 * share a name, a county and often nothing else: run 4a settled Hendricks Township and Red Lake
 * Falls Township on the cities' sites (hendricksmn.net, redlakefalls.com, 2026-12-12).
 */
export const PLACE_KINDS: readonly string[] = ["CITY", "VILLAGE", "BOROUGH"];

/** A Census name that types itself a town: the place a TOWNSHIP OF can share its name with. */
const TOWN_NAME_RE = /^TOWN OF /i;

/**
 * The words a township (gov_type township: TOWNSHIP OF, CHARTER TOWNSHIP OF, TOWN OF in NY, WI,
 * New England) calls itself by, or null for any other government. A TOWNSHIP OF is "town" only
 * in a title ("Town of X") and before its board or officers ("Town Board of Supervisors", as
 * Minnesota townships, legally towns, write): a city's page says "the little town", "the town
 * of Hendricks" and "Town Hall meeting".
 */
function ownTownshipWords(gov: GovernmentIdentity): readonly string[] | null {
  if (gov.gov_type !== "township") return null;
  const lower = gov.name.toLowerCase().trim();
  if (/^town of /.test(lower)) return ["town", "township"];
  if (/^(?:charter |civil |metro )?township of /.test(lower))
    return ["township", "charter township", "twp"];
  return null;
}

/** Words for a government's own board, meetings or officials, next to its name or kind. */
const GOVERNING =
  "board|supervisors?|trustees?|clerk|treasurer|secretary|fiscal officer|assessor|officers|officials|meetings?|minutes|hall|office|contact|selectboard|select board|selectmen|report|ordinances";
/**
 * The words that may follow the township's name ("Hendricks Township Board", "... Hall"): not
 * contact, report or office, which a city's news writes ("Hendricks Township residents contact
 * the city").
 */
const AFTER_NAME =
  "board|supervisors?|trustees?|clerk|treasurer|secretary|fiscal officer|assessor|officers|officials|meetings?|minutes|hall|selectboard|selectmen|ordinances";
/** Up to two words between the name and AFTER_NAME, never "and" or another kind of place. */
const FILLER = "(?:(?!and |city |village |borough )\\S+ ){0,2}";
/** The narrower list a TOWNSHIP OF's "town" must precede: "Town Board", never "Town Hall". */
const TOWN_OFFICE = "board|supervisors|clerk|treasurer";

/**
 * Whether `segment` carries the typed name run together: a host label from its start
 * (leroytwposceola.org), a path segment as the whole segment (/andover-township, never a news
 * slug such as /hendricks-township-road-closure).
 */
function typedSegment(
  segment: string,
  names: readonly string[],
  words: readonly string[],
  st: string,
  whole: boolean,
) {
  let raw = segment;
  try {
    raw = decodeURIComponent(segment);
  } catch {
    raw = segment;
  }
  const seg = compact(raw.toLowerCase().replace(/\.(?:s?html?|php|aspx?)$/, ""));
  return names.some((n) =>
    words.some((w) => {
      const c = compact(n);
      const cw = compact(w);
      const forms = [`${c}${cw}`, `${c}${st}${cw}`, `${cw}of${c}`];
      return forms.some((x) => (whole ? seg === x || seg === `${x}${st}` : seg.startsWith(x)));
    }),
  );
}

/**
 * Whether the page names this township as the government (2026-12-12), in any of these ways:
 * - its typed name ("Hendricks Township", "Township of Hendricks", "Hendricks Twp", "Caledonia
 *   Charter Township", "Hinckley MN Township", "Town of Hendricks"; "Town of Avon", "Town &
 *   Village of Avon" for a Census town) in the title;
 * - a host label that starts with its typed name run together, or a path segment that is it:
 *   martintownship.org, townofdrydenny.gov, nilestwpmi.gov, andovervillage.com/andover-township
 *   (several such sites serve an empty script shell), or a typed Wisconsin host
 *   (tn.springgreen.wi.gov);
 * - its own word just before a word for its board, meetings or officials ("Township Board",
 *   "Town Clerk", "Township Hall"): a city's or village's page has a city council, a village board;
 * - its typed name just before such a word ("Hendricks Twp clerk"), or after one and "of"
 *   ("Minutes of the Township of Hendricks").
 * Known limit: the own word is not tied to the name, so a city's page announcing "the Royal
 * Township Board meets at the community center" counts.
 * A passing mention ("Hendricks Township residents may drop off brush at City Hall") is not
 * enough. Always true for a government that is not a township: the rule is only theirs.
 * `townIsOther`: the county has a TOWN OF the same name beside this TOWNSHIP OF, so "town" is
 * that town's word and only the township's own words count.
 */
export function namesOwnTownship(
  gov: GovernmentIdentity,
  html: string,
  pageUrl = "",
  townIsOther = false,
): boolean {
  const words = ownTownshipWords(gov);
  if (!words) return true;
  const isTown = words.includes("town");
  const townIsOwn = !isTown && !townIsOther;
  const titleWords = townIsOwn ? [...words, "town"] : words;
  const names = nameForms(gov).names.map((n) => n.trim());
  const st = gov.state.toLowerCase();
  const stateName = STATE_NAMES[gov.state] ?? st;
  const typed = (ws: readonly string[]) =>
    names.flatMap((n) =>
      ws.flatMap((w) => [
        ` ${w} of ${n} `,
        ` ${n} ${w} `,
        ` ${n} ${st} ${w} `,
        ` ${n} ${stateName} ${w} `,
      ]),
    );
  // A host-like title runs the word into the name: "HendricksTownship", "TownshipofCambria".
  const glued = names.flatMap((n) =>
    words.flatMap((w) => [` ${compact(n)}${compact(w)} `, ` ${n}${w} `, ` ${w}of${compact(n)} `]),
  );
  // "The Town & Village of Avon": the own word joined to another kind's before "of".
  const joined = names.flatMap((n) =>
    words.flatMap((w) => ["city", "village", "borough"].map((k) => ` ${w} and ${k} of ${n} `)),
  );
  const titleNorm = normalizeText(pageTitles(html).join(" | "));
  if (has(titleNorm, typed(titleWords)) || has(titleNorm, glued) || has(titleNorm, joined))
    return true;
  let url: URL | null = null;
  try {
    url = pageUrl ? new URL(pageUrl) : null;
  } catch {
    url = null;
  }
  if (url) {
    const labels = url.hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .split(".");
    const path = url.pathname.split("/").filter((x) => x !== "");
    if (labels.some((x) => typedSegment(x, names, words, st, false))) return true;
    if (path.some((x) => typedSegment(x, names, words, st, true))) return true;
    // Wisconsin's state-issued hosts type the government: tn.springgreen.wi.gov is the Town of
    // Spring Green (ci. a city, vi. a village).
    if (isTown && labels[0] === "tn" && url.hostname.endsWith(".wi.gov")) return true;
  }
  const text = normalizeText(visibleText(html));
  const own = new RegExp(` (?:${words.join("|")}) (?:${GOVERNING}) `);
  if (own.test(text) || (townIsOwn && new RegExp(` town (?:${TOWN_OFFICE}) `).test(text)))
    return true;
  const phrases = typed(words);
  if (townIsOwn) phrases.push(...typed(["town"]).filter((p) => p.startsWith(" town of ")));
  return phrases.some((p) => {
    const after = townIsOwn && p.startsWith(" town of ") ? TOWN_OFFICE : AFTER_NAME;
    return (
      new RegExp(`${p}${FILLER}(?:${after}) `).test(text) ||
      new RegExp(` (?:${GOVERNING}) of (?:the )?${p.trimStart()}`).test(text)
    );
  });
}

/**
 * A front page that sends visitors to the town's site or the village's by two linked pictures with
 * the same words but the name ("Town of Fredonia, WI homepage", "Village of Fredonia, WI
 * homepage"), and says next to nothing else, no word of governing. The village's own site may carry the town's logo.
 */
const PORTAL_MAX_TEXT = 1_000;
function isPortalToBoth(gov: GovernmentIdentity, sibling: string, html: string): boolean {
  const linked =
    /<a\b[^>]*>(?:(?!<\/a>)[\s\S]){0,2000}?<img\b[^>]*?\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  const alts = [...html.matchAll(linked)].map((m) => normalizeText(m[1] ?? m[2] ?? ""));
  if (alts.length < 2) return false;
  const text = visibleText(html).replace(/\s+/g, " ");
  if (text.length > PORTAL_MAX_TEXT || has(normalizeText(text), CIVIC_WORDS)) return false;
  const named = (g: GovernmentIdentity) =>
    alts.flatMap((alt) => {
      const name = nameForms(g).phrases.find((p) => alt.startsWith(p));
      return name ? [{ alt, rest: alt.slice(name.length) }] : [];
    });
  // A township is also "town": the Town of Gayville's logo is not the township's picture.
  const theirs = named({ name: sibling, gov_type: "", state: gov.state });
  return named(gov).some(
    (o) => !theirs.some((t) => t.alt === o.alt) && theirs.some((t) => t.rest === o.rest),
  );
}

/**
 * The verifier's rule: a township's page is not its website when the county has a same-named
 * city, village or borough (siblingNames, from applyCountyGuard) and the page does not name the
 * township itself (namesOwnTownship). Returns that sibling's Census name, or null.
 * For a TOWNSHIP OF a same-named TOWN OF counts too (2026-12-22): five South Dakota townships
 * (Oacoma, Hayti, Gayville, Wentworth, Frederick) held the town's site, whose "Town of Hayti"
 * title and "Town Board" passed as the township's.
 */
export function placeSiblingFor(
  gov: GovernmentIdentity,
  html: string,
  siblingNames: readonly string[],
  pageUrl = "",
): string | null {
  const words = ownTownshipWords(gov);
  if (!words) return null;
  const town = words.includes("town") ? undefined : siblingNames.find((s) => TOWN_NAME_RE.test(s));
  const place = siblingNames.find((s) => PLACE_KINDS.some((k) => s.startsWith(`${k} OF `))) ?? town;
  if (!place || namesOwnTownship(gov, html, pageUrl, town !== undefined)) return null;
  if (isPortalToBoth(gov, place, html)) return null;
  return place;
}

/**
 * The settle's rule, which has no list of the county's governments: a township's page that
 * shows a same-named city's or village's marks (its typed name, a city or village hall, board
 * or council, a mayor) and does not name the township itself. Returns the first mark, or null.
 */
export function placeSiteMark(gov: GovernmentIdentity, html: string, pageUrl = ""): string | null {
  if (!ownTownshipWords(gov) || namesOwnTownship(gov, html, pageUrl)) return null;
  const names = nameForms(gov).names.map((n) => n.trim());
  const typed = names.flatMap((n) => ["city", "village", "borough"].map((k) => ` ${k} of ${n} `));
  const text = normalizeText(`${pageTitles(html).join(" | ")} ${visibleText(html)}`);
  const marks = [
    ...typed,
    " city hall ",
    " city council ",
    " city office ",
    " city offices ",
    " village hall ",
    " village board ",
    " village council ",
    " village office ",
    " borough council ",
    " mayor ",
  ];
  return marks.find((m) => text.includes(m))?.trim() ?? null;
}

/** The page's `<meta name="generator">` content, lowercased, or null. */
export function metaGenerator(html: string): string | null {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\bname\s*=\s*["']?generator\b/i.test(tag)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = (content?.[1] ?? content?.[2] ?? content?.[3] ?? "").trim();
    return value ? value.toLowerCase() : null;
  }
  return null;
}

/**
 * A page written by an AI site builder whose footer credits a government web vendor that did
 * not build it (Emelle AL: v0.app, "Government Websites by CivicPlus", 2026-12-18 check): who
 * runs the domain is unknown, so the government goes back to research. Returns the reasons.
 */
export function generatedLookalike(head: string, text: string): string[] | null {
  const generator = metaGenerator(head);
  if (!generator || !AI_BUILDER_GENERATOR_RE.test(generator)) return null;
  const vendor = VENDOR_CLAIM_RE.exec(decodeEntities(text).replace(/\s+/g, " "));
  if (!vendor) return null;
  return [
    GENERATED_LOOKALIKE,
    `generator:${generator.slice(0, 40)}`,
    `claims_vendor:${vendor[1]!.toLowerCase().replace(/\s+/g, "_")}`,
  ];
}

/** The host carries the government's name (HOST_NAME): "cityofgolva.org", "peapackgladstone.org". */
export function hostNamesGovernment(
  gov: GovernmentIdentity,
  host: string,
  forms: NameForms = nameForms(gov),
): boolean {
  const hostCompact = compact(host.replace(/^www\./, "").replace(/\.[a-z]+$/, ""));
  // "peapackgladstone.org", "cityoftowncountry.org": the whole label, bare or typed.
  const hostJoined = forms.joinedLabels.some((c) =>
    new RegExp(
      `^(?:cityof|townof|villageof|boroughof|countyof|townshipof)?${c}(?:city|town|village|borough|county|township|${gov.state.toLowerCase()})?$`,
    ).test(hostCompact),
  );
  return hostJoined || forms.compacts.some((c) => hostCompact.includes(c));
}

/**
 * The titles without the sentences that follow the government's own name. "Village of DeGraff,
 * Ohio – The Village of DeGraff is ... the home of the Riverside Local School District." is the
 * village's title; the school district in its sentence is not who runs the site (De Graff OH,
 * Mitchell County KS). Only when the first segment is exactly the typed name, with or without the
 * state; a short later segment ("| Economic Development") stays, it can be the site's real name.
 */
function withoutOwnSentences(titles: readonly string[], forms: NameForms, state: string): string {
  const states = ["", state.toLowerCase(), compact(STATE_NAMES[state] ?? "")];
  const typed = new Set(forms.phrases.flatMap((p) => states.map((st) => compact(p) + st)));
  const segments = titles.flatMap((t) => decodeEntities(t).split(/\s+[-–—|:]\s+/));
  if (!typed.has(compact(normalizeText(segments[0] ?? "")))) return titles.join(" | ");
  // "The Village of DeGraff is ...", "Mitchell County Kansas, located in ...": the name, then a verb
  // about the place. "The Rooks County Economic Development Authority helps ..." names who runs it.
  const aboutPlace = (seg: string) => {
    const words = normalizeText(seg).trim().replace(/^the /, "").split(" ");
    if (words.length < TITLE_SENTENCE_WORDS) return false;
    const verb = words.findIndex((w) => /^(?:is|was|located)$/.test(w));
    return verb > 0 && typed.has(words.slice(0, verb).join(""));
  };
  return segments.filter((seg) => !aboutPlace(seg)).join(" | ");
}

/**
 * The host is the government's name, typed or bare, with or without its state, and nothing more:
 * mitchellcountykansas.com and degraffoh.com, not mitchellcountyedc.com.
 */
function isOwnNameHost(host: string, forms: NameForms, state: string): boolean {
  const label = compact(host.replace(/^www\./, "").replace(/\.[a-z]+$/, ""));
  const states = ["", state.toLowerCase(), compact(STATE_NAMES[state] ?? "")];
  return [...forms.phrases.map(compact), ...forms.compacts].some((c) =>
    states.some((st) => label === c + st),
  );
}

/**
 * The .gov registered in the government's own name and nothing more: indianacountypa.gov, not
 * visitindianacountypa.gov.
 */
function isOwnNameGov(host: string, forms: NameForms, state: string): boolean {
  const label = /^(?:www\.)?([a-z0-9-]+)\.gov$/.exec(host)?.[1];
  if (!label) return false;
  const st = state.toLowerCase();
  const own = forms.phrases.map(compact);
  return own.some((c) => [c, c + st].includes(compact(label)));
}

/**
 * A normalized title with each typed name cut out, a bar in its place: names said twice in a row
 * both go, and the words around one never join into another name.
 */
const withoutPhrases = (title: string, phrases: readonly string[]): string =>
  phrases.reduce((t, n) => t.replace(new RegExp(`\\b${n.trim()}\\b`, "g"), "|"), title);

/** Assesses one fetched page as the website of `gov`. */
export function assessHomepage(gov: GovernmentIdentity, page: FetchedPage): Assessment {
  const read = judgeHomepage(gov, page, false);
  if (read.verdict === "accepted" || !bareMarkOnly(page.body)) return read;
  return judgeHomepage(gov, page, true);
}

/** A page short enough to be a challenge whose only wall mark may be a bare one. */
function bareMarkOnly(body: string | null): boolean {
  if (body === null) return false;
  const html = body.slice(0, 300_000);
  return html.length < CHALLENGE_PAGE_CHARS && SMALL_CHALLENGE_RE.test(html.slice(0, 200_000));
}

/**
 * assessHomepage's rules. `bareMarkIsWall` reads a bare mark (SMALL_CHALLENGE_RE) as a wall on
 * any page under CHALLENGE_PAGE_CHARS (the rule before Nov 2026); otherwise only under
 * SMALL_PAGE_CHARS.
 */
function judgeHomepage(
  gov: GovernmentIdentity,
  page: FetchedPage,
  bareMarkIsWall: boolean,
): Assessment {
  if (isGeoBlockPage(page))
    return { verdict: "inconclusive", score: 0, reasons: ["blocked:location"], title: null };
  if (page.soft404) return { verdict: "rejected", score: 0, reasons: ["soft_404"], title: null };
  if (page.status === null && page.networkError === "cf_routing") {
    // Public DNS resolves but a Worker cannot reach it: live, just not from here.
    return { verdict: "inconclusive", score: 0, reasons: ["blocked:cf_routing"], title: null };
  }
  if (page.status === null || page.body === null) {
    return {
      verdict: "unreachable",
      score: 0,
      reasons: [`network:${page.networkError ?? "error"}`],
      title: null,
    };
  }
  // An egress proxy's own error (Envoy) is no answer from the site, never a site blocking bots.
  if (page.status >= 500 && PROXY_ERROR_RE.test(page.body)) {
    return { verdict: "unreachable", score: 0, reasons: ["network:proxy_error"], title: null };
  }
  // Bounded: identity shows in the first few hundred KB, and CPU per check stays ~2 ms.
  const html = page.body.slice(0, 300_000);
  // A page can open with more than that of inline styles before its title (Brigham City UT's
  // 1.3 MB homepage, many Wix sites): then the title is read from
  // the whole head, never the body: an inline icon's <title> ("Library") is no page's title.
  const inCut = pageTitles(html);
  const titles = inCut.length > 0 ? inCut : pageTitles(headOf(page.body));
  const title = titles[0]?.slice(0, 300) ?? null;
  const host = hostOf(page.finalUrl) ?? "";

  if (SOCIAL_HOSTS.test(host)) {
    return { verdict: "rejected", score: 0, reasons: ["social_media", `host:${host}`], title };
  }
  if (REFERENCE_HOSTS.test(host)) {
    return { verdict: "rejected", score: 0, reasons: ["reference_site", `host:${host}`], title };
  }
  if (STATE_PORTAL_ENTRY_RE.test(host) && STATE_PORTAL_PATH_RE.test(pathOf(page.finalUrl))) {
    return {
      verdict: "rejected",
      score: 0,
      reasons: ["state_portal_entry", `host:${host}`],
      title,
    };
  }
  if (AGGREGATOR_HOSTS.test(host)) {
    return { verdict: "rejected", score: 0, reasons: ["aggregator_site", `host:${host}`], title };
  }
  if (SEARCH_HOSTS.test(host)) {
    return { verdict: "rejected", score: 0, reasons: ["search_engine", `host:${host}`], title };
  }
  if (DOMAIN_MARKET_HOSTS.test(host)) {
    return { verdict: "rejected", score: 0, reasons: ["parked_domain", `host:${host}`], title };
  }
  const head = html.slice(0, 200_000);
  const titleText = titles.join(" | ");
  // Parking services bounce visitors to ww<N>.domain/?tkn=...
  // A lapsed domain's root sends them to its own /lander, a script shell with no words.
  const parkingRedirect =
    /^ww\d+\./.test(host) ||
    /[?&]tkn=/.test(page.finalUrl) ||
    (pathOf(page.finalUrl) === "/lander" && visibleText(html).trim().length < 200);
  if (parkingRedirect || PARKED_RE.test(head) || PARKED_TITLE_RE.test(titleText))
    return { verdict: "rejected", score: 0, reasons: ["parked_domain"], title };
  const headings = [...head.matchAll(HEADING_RE)].map((m) => m[1]!.replace(/<[^>]*>/g, " "));
  const suspendedNotice =
    SUSPENDED_RE.test(titleText.trim()) ||
    headings.some((h) => SUSPENDED_RE.test(h.trim())) ||
    (visibleText(page.body).length < SUSPENDED_PAGE_MAX_TEXT && SUSPENDED_RE.test(head));
  if (suspendedNotice || PLACEHOLDER_RE.test(head) || HOST_PLACEHOLDER_RE.test(head))
    return { verdict: "rejected", score: 0, reasons: ["placeholder_page"], title };
  // Text comes from the whole body (visibleText bounds it), not the 300k cut above: on 1-2 MB
  // WordPress and CivicPlus homepages that cut lands inside inline CSS or a script, before any
  // of the page's own words.
  const text = visibleText(page.body);
  const flatText = text.replace(/\s+/g, " ").trim();
  if (
    flatText.length <= STARTER_PAGE_MAX_TEXT &&
    (STARTER_PAGE_RE.test(flatText) ||
      (WIX_SAMPLE_RE.test(flatText) &&
        !has(normalizeText(flatText), CIVIC_WORDS) &&
        !/\b(?:supervisor|trustees?|board|meet(?:s|ings?))\b/i.test(flatText)))
  )
    return { verdict: "rejected", score: 0, reasons: ["placeholder_page"], title };
  // A .gov or state-locality domain cannot be resold: mentonealabama.gov's title describes its
  // own business directory.
  const lockedDomain =
    /\.gov$/.test(host) || new RegExp(`\\.${gov.state.toLowerCase()}\\.us$`).test(host);
  if (!lockedDomain && TOPIC_FARM_TITLE_RE.test(titleText.toLowerCase()))
    return { verdict: "rejected", score: 0, reasons: ["content_farm", "topic_title"], title };
  if (text.length <= MOVED_MAX_TEXT && MOVED_RE.test(text))
    return { verdict: "rejected", score: 0, reasons: ["moved_notice"], title };
  // Injected spam mixes words (slots, togel, betting); one word repeated is more likely the
  // town's own landmark (Lake Worth Beach's historic Casino building).
  const spamWords = text.match(SPAM_WORDS_RE) ?? [];
  const spamHits = spamWords.length;
  const spamKinds = new Set(spamWords.map((w) => w.toLowerCase())).size;
  if (
    (spamHits >= 5 && spamKinds >= 2) ||
    (new RegExp(SPAM_WORDS_RE.source, "i").test(titleText) && spamHits >= 1)
  )
    return { verdict: "rejected", score: 0, reasons: ["spam_content"], title };
  if (CONTENT_FARM_RE.test(text))
    return { verdict: "rejected", score: 0, reasons: ["content_farm"], title };
  // A .gov page can link "resources that are not affiliated with the City of Tangent"
  // (tangentor.gov); only a resellable domain can disown the government.
  if (!lockedDomain && UNOFFICIAL_RE.test(text))
    return { verdict: "rejected", score: 0, reasons: ["unofficial_site"], title };
  if (foreignScript(titleText))
    return { verdict: "rejected", score: 0, reasons: ["foreign_language_site"], title };

  if (CF_DEAD_HOST_TITLE_RE.test(titleText))
    return { verdict: "unreachable", score: 0, reasons: ["dead_host:cloudflare_dns"], title };
  const blocked = BLOCKED_STATUSES.has(page.status);
  const bareMarkLimit = bareMarkIsWall ? CHALLENGE_PAGE_CHARS : SMALL_PAGE_CHARS;
  // A tag that only loads Google's reCAPTCHA says nothing on a small page either (bot-wall.ts). On
  // the second reading it does: a page that is not plainly the site stays the wall it was.
  const marked = bareMarkIsWall ? head : withoutRecaptchaLoader(head);
  const challenge =
    html.length < CHALLENGE_PAGE_CHARS &&
    (CHALLENGE_RE.test(head) ||
      challengeMark(html) !== null ||
      FIREWALL_PAGE_RE.test(head) ||
      (html.length < bareMarkLimit && SMALL_CHALLENGE_RE.test(marked)));
  if (blocked || challenge) {
    return {
      verdict: "inconclusive",
      score: 0,
      reasons: [
        // A challenge served as a 405 or a 503 says more than its status.
        blocked && !([405, 503].includes(page.status) && challenge)
          ? `blocked:http_${page.status}`
          : "blocked:challenge_page",
      ],
      title,
    };
  }
  if (page.status >= 400) {
    return { verdict: "unreachable", score: 0, reasons: [`http_${page.status}`], title };
  }
  if (ERROR_TITLE_RE.test(titleText) || /page cannot be displayed/i.test(head.slice(0, 2_000))) {
    return { verdict: "unreachable", score: 0, reasons: ["soft_error_page"], title };
  }
  if (titles.length === 0 && text.replace(/\s+/g, "").length < 200) {
    return { verdict: "inconclusive", score: 0, reasons: ["empty_page"], title };
  }
  if (page.contentType && !/html|xml|text\/plain/i.test(page.contentType)) {
    return {
      verdict: "inconclusive",
      score: 0,
      reasons: [`not_html:${page.contentType.split(";")[0]!.trim()}`],
      title,
    };
  }

  const lookalike = generatedLookalike(head, text);
  if (lookalike) return { verdict: "inconclusive", score: 0, reasons: lookalike, title };

  const forms = nameForms(gov);
  const reasons: string[] = [];
  let score = 0;
  const add = (signal: keyof typeof SIGNALS) => {
    score += SIGNALS[signal];
    reasons.push(signal);
  };

  const titleNorm = normalizeText(titleText);
  const titleCompact = compact(titleNorm);
  const textNorm = normalizeText(text);
  const hostCompact = compact(host.replace(/^www\./, "").replace(/\.[a-z]+$/, ""));

  // A title that is just the domain name ("belgradetownship.com") is what parked and
  // template sites show; it says nothing the hostname doesn't.
  const titleIsDomain = /^(?:www\.)?[a-z0-9-]+\.(?:com|org|net|us|info|biz)\b/i.test(
    titleText.trim(),
  );
  // "Fairfield, OH": the name with this government's state is specific even when the name
  // alone is common; with "Official" in the title it reads like "City of Fairfield"
  // (the CivicPlus "Name, ST | Official Website" title).
  // The comma is required: two-letter codes are also words ("Lake in the Hills").
  const titleWithCommas = normalizeText(titleText.replace(/,/g, " zcommaz "));
  const stateWords = [gov.state.toLowerCase(), STATE_NAMES[gov.state] ?? ""].filter(Boolean);
  const titlePlace = forms.names.some((n) =>
    stateWords.some((st) => titleWithCommas.includes(`${n}zcommaz ${st} `)),
  );
  const titlePhrase =
    has(titleNorm, forms.phrases) ||
    (titlePlace && /\bofficial\b/.test(titleNorm)) ||
    isRespelledTitle(titles, forms, gov.state);
  const titleName =
    !titlePhrase &&
    !titleIsDomain &&
    (has(titleNorm, forms.names) ||
      forms.compacts.some((c) => c.length >= 6 && titleCompact.includes(c)));
  const hostName = hostNamesGovernment(gov, host, forms);
  // "monroechartertownship.org", "cityofmonroe.org": the name typed as a government in the
  // hostname is specific even when the name alone is common.
  // "clintontn.net", "salemor.gov": the whole hostname is the name plus this government's
  // state code, the other common municipal pattern.
  const st = gov.state.toLowerCase();
  const hostTyped = forms.compacts.some(
    (c) =>
      new RegExp(
        `${c}(?:charter)?(?:township|twp|city|village|town|county|parish|borough)|(?:cityof|townof|villageof|townshipof|countyof|boroughof)${c}`,
      ).test(hostCompact) ||
      new RegExp(`^(?:cityof|townof|villageof)?${c}${st}(?:gov)?$`).test(hostCompact),
  );
  // "FUN Township" for Franklin, Union and Needham: the initials stand for our name too.
  const initials = [...titleNorm.matchAll(TYPED_NAME_RE)].some(
    (m) => gov.gov_type === "township" && isMergedInitials(m[1] ?? m[2] ?? "", textNorm, forms),
  );
  const textPhrase = has(textNorm, forms.phrases) || initials;
  const textName = !textPhrase && has(textNorm, forms.names);

  // A county-host contact card or officer list that never names the government is the county's
  // row about it, not its website (a listing may not vouch for it either: a rejection stands).
  if (
    !titlePhrase &&
    !titleName &&
    !textPhrase &&
    !textName &&
    !hostName &&
    !urlNamesGovernment(forms.names, page.finalUrl) &&
    countyContactCard(gov, host, page.finalUrl, text)
  ) {
    return {
      verdict: "rejected",
      score: 0,
      reasons: [COUNTY_HOST_CONTACT, `host:${host.replace(/^www\./, "")}`],
      title,
    };
  }

  // A county's page that lists its other townships beside this one is the county's roster.
  if (countyRosterPage(gov, host, text, forms.names)) {
    return {
      verdict: "rejected",
      score: 0,
      reasons: [COUNTY_HOST_ROSTER, `host:${host.replace(/^www\./, "")}`],
      title,
    };
  }

  const hosted = hostName ? null : hostedBy(gov, host, page.finalUrl, titles);
  // A page about the government on another body's site that links the government's own website is
  // not that website, whatever else it carries: the address is a lead, checked like any candidate.
  const ownSite = hosted ? ownSiteNamed(gov, html, page.finalUrl, forms) : null;
  if (ownSite) {
    return {
      verdict: "rejected",
      score: 0,
      reasons: [NAMES_OWN_SITE, `${OWN_SITE}${ownSite}`, `host:${host.replace(/^www\./, "")}`],
      title,
    };
  }

  // A page about the government on another body's site with none of its business is a card.
  if (hosted && hostedNoBusinessCard(html, page.finalUrl, forms.names)) {
    return {
      verdict: "rejected",
      score: 0,
      reasons: [hosted, NO_GOVERNMENT_BUSINESS, `host:${host.replace(/^www\./, "")}`],
      title,
    };
  }

  // A resold domain often keeps the town's name in its host but sells bets in its title.
  if (!titlePhrase && !titleName && /(?:bet|casino|slots?|togel|gacor)\b/i.test(titleText)) {
    return { verdict: "rejected", score: 0, reasons: ["spam_content"], title };
  }

  if (titlePhrase) add("title_phrase");
  // A generic bare name ("Lake", "Iowa", "Union") proves little on its own.
  else if (titleName && (!forms.generic || titlePlace)) add("title_name");
  if (hostName && (!forms.generic || hostTyped)) add("host_name");
  if (textPhrase) add("text_phrase");
  else if (textName && !forms.generic) add("text_name");

  const civic = CIVIC_WORDS.filter((w) => textNorm.includes(` ${w} `)).length;
  // A lapsed domain turned blog keeps the town's name in its title and host but has no civic
  // navigation (cityofsaccity.org's "Main Tourist Attractions", townofbroadalbin.org's beauty
  // posts). A .gov or state-locality domain cannot be resold.
  // Installed and never filled in: the name is only what the installer typed.
  if (civic === 0 && isCmsStarter(text, titleText))
    return { verdict: "rejected", score: 0, reasons: ["placeholder_page", "cms_starter"], title };
  const farmHits = textNorm.match(BLOG_FURNITURE_RE) ?? [];
  const farmMarks = farmHits.length;
  // A town's news list repeats one mark ("Read More" x4, townofcameron.us); a blog shows several
  // kinds (posted on, recent posts, categories, archives).
  const farmKinds = new Set(farmHits).size;
  const govDomain =
    /\.gov$/.test(host) || new RegExp(`\\.${gov.state.toLowerCase()}\\.us$`).test(host);
  if (
    !govDomain &&
    farmKinds >= FARM_KINDS_MIN &&
    ((civic === 0 && farmMarks >= FARM_MARKS_NO_CIVIC) ||
      (civic <= 1 && farmMarks >= FARM_MARKS_ONE_CIVIC))
  ) {
    return {
      verdict: "rejected",
      score: 0,
      reasons: ["content_site", `host:${host.replace(/^www\./, "")}`],
      title,
    };
  }
  if (civic >= 3) add("civic_words");
  else if (civic >= 1) add("civic_word");
  const stateName = STATE_NAMES[gov.state];
  if (stateName && textNorm.includes(` ${stateName} `)) add("state");
  if (/\.gov$/.test(host) || new RegExp(`\\.${gov.state.toLowerCase()}\\.us$`).test(host))
    add("gov_domain");

  const finalHost = host.replace(/^www\./, "");
  score = Math.min(1, Math.round(score * 100) / 100);
  const nameEvidence = titlePhrase || titleName || hostName || textPhrase;
  // The name alone is not enough: a consulting firm, blog or forum can share it. Accept only
  // with a sign that the page is a government's: civic navigation, a government domain,
  // "City of X" wording, or a title that calls itself official.
  // A cemetery association, lodge, district, society or venue has a clerk too: its own office
  // address says nothing of the town's. A "historic village" title is still the town's
  // (lexingtonga.org), so PLACE_ORG_TITLE alone does not bar it.
  const officerEmail =
    !ORG_TITLE_RE.test(titleNorm) && officerEmailOn(html, page.finalUrl) !== null;
  if (officerEmail) reasons.push(OFFICER_EMAIL);
  const governmentEvidence =
    officerEmail ||
    civic >= 3 ||
    reasons.includes("gov_domain") ||
    titlePhrase ||
    (textPhrase && civic >= 1) ||
    // A government's menu on the host that is its name and nothing more, under a title that is too
    // (rutherfordton.net): a newspaper or a homeowners' association may list both.
    (civic >= 1 &&
      isOwnNameHost(host, forms, gov.state) &&
      isBareTitle(
        titleNorm,
        [...forms.phrases, ...forms.names].map((n) => n.trim()),
        gov.state,
      ) &&
      has(textNorm, OWN_MENU[0]) &&
      has(textNorm, OWN_MENU[1])) ||
    /\bofficial\b/.test(titleNorm);
  const officialTitle = titlePhrase || /\bofficial\b/.test(titleNorm);
  // Who the title says runs the site: a sentence after the government's own name on the
  // government's own host is about the place (withoutOwnSentences).
  const ownerTitle =
    civic >= 3 && isOwnNameHost(host, forms, gov.state)
      ? normalizeText(withoutOwnSentences(titles, forms, gov.state))
      : titleNorm;
  // "Visit Indiana County" on indianacountypa.gov, with the county's business on the page.
  const visitTitle =
    titlePhrase && civic >= 3 && isOwnNameGov(host, forms, gov.state)
      ? ownerTitle.replace(/^ visit /, " ")
      : ownerTitle;
  const devOrg =
    // Without the typed name: "Ida Township" is no industrial development authority, and its
    // "Ida Township IDA" still is.
    DEV_ORG_TITLE_RE.test(withoutPhrases(ownerTitle, forms.phrases)) ||
    (ECON_DEV_RE.test(visitTitle) && !GOVERNMENT_TITLE_RE.test(titleNorm));
  // A village's only site can be titled for its utility on the village's own typed domain
  // (villageofhumboldt.com, "Village of Humboldt Water Department": the Village Code and board
  // meetings; standard-search v2, run 2a). There the utility word does not make it another
  // organisation's when the page carries a civic word; the other signals still decide.
  const utilityTitleOnOwnDomain =
    hostTyped &&
    civic >= 1 &&
    UTILITY_TITLE_RE.test(titleNorm) &&
    !NON_GOVERNMENT_TITLE_RE.test(titleNorm.replace(UTILITY_WORDS_RE, " "));
  // Not on a government domain: a .gov hotel tax page is still the government's.
  const venue =
    civic === 0 &&
    !govDomain &&
    VENUE_TITLE_RE.test(titleNorm) &&
    !GOVERNMENT_SELF_TITLE_RE.test(titleNorm);
  if (venue) reasons.push(VENUE_TITLE);
  // The title without the government's own names: Church Point's or Electric City's name is
  // not a church's or a utility's title.
  const bareTitle = forms.names.reduce((t, n) => t.split(n).join(" "), ownerTitle);
  // The menu heading only on the government's own domain: a tourism site has one too.
  const titleNotOwn =
    govDomain || isOwnNameHost(host, forms, gov.state)
      ? bareTitle.replace(RESIDENTS_VISITORS_RE, " ")
      : bareTitle;
  const religious =
    !GOVERNMENT_SELF_TITLE_RE.test(titleNorm) && RELIGIOUS_TITLE_RE.test(titleNotOwn);
  if (religious) reasons.push(RELIGIOUS_TITLE);
  const nonGovernment =
    venue ||
    religious ||
    devOrg ||
    COMMERCIAL_TITLE_RE.test(titleNorm) ||
    (!officialTitle && !utilityTitleOnOwnDomain && NON_GOVERNMENT_TITLE_RE.test(titleNotOwn));
  const otherGovernment =
    !titlePhrase &&
    namesOtherGovernment(
      titleNorm,
      forms,
      gov.gov_type,
      (typed, place) =>
        initials ||
        // Our own host serves both: "the City of Evansville and Vanderburgh County".
        (hostName &&
          isBareTitle(titleNorm, [typed], gov.state) &&
          forms.phrases.some((p) => textNorm.includes(`${p}and ${typed} `))) ||
        (hostName && isCutName(titleNorm, place, forms)),
    );
  // A chamber of commerce titled with the county's name ("Fleming County Chamber of Commerce",
  // "Union County Chamber of Commerce - Marysville, Ohio" for Union County OR) is the chamber's
  // site even though the title carries the government's phrase; ten county websites were
  // chambers in the 2026-11-28 audit. A joint site that also names the government ("City of
  // Elkader and the Elkader Area Chamber of Commerce") or calls itself official stays.
  const chamberOfCommerce =
    /\bchamber of commerce\b/.test(titleNorm) &&
    !/\b(?:city|town|village|borough|township) of\b|\bofficial\b/.test(titleNorm);
  if (/\bchamber\b/.test(titleNorm) && (!titlePhrase || chamberOfCommerce))
    reasons.push("chamber_site");
  if (titleIsDomain) reasons.push("title_is_domain");

  const operatorSite = !govDomain && operatorOwnsSite(page.body, textNorm);

  let verdict: CheckVerdict;
  if (reasons.includes("chamber_site")) verdict = "rejected";
  else if (devOrg) {
    // Before the other-government check: a listing may vouch for a county page about a town,
    // never for a development or tourism organisation's page (Lohrville on Calhoun County EDC).
    verdict = "inconclusive";
    reasons.unshift("non_government_title");
  } else if (otherGovernment) {
    verdict = "inconclusive";
    reasons.unshift("title_names_other_government");
  } else if (nonGovernment) {
    verdict = "inconclusive";
    reasons.unshift("non_government_title");
  } else if (operatorSite) {
    verdict = "inconclusive";
    reasons.unshift(OTHER_OPERATOR_SITE);
  } else if (score >= ACCEPT_SCORE && nameEvidence && governmentEvidence) verdict = "accepted";
  else if (score < REJECT_SCORE) verdict = "rejected";
  else {
    verdict = "inconclusive";
    if (nameEvidence && !governmentEvidence) {
      reasons.unshift("no_government_evidence");
      const doubt = listingDoubt(titleNorm, textNorm, page.body, forms.names);
      if (doubt) reasons.push(doubt);
    }
  }
  if (verdict !== "accepted" && !nameEvidence) reasons.unshift("name_not_found");
  if (finalHost) reasons.push(`host:${finalHost}`);
  return { verdict, score, reasons, title };
}
