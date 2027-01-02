/**
 * An old address a government left and someone else took over, still carrying the town's name:
 * drug adverts, betting links, a content blog (Desk ruling lapsed-domains). The website rules
 * read the name, the state and a civic word there and accept it, so residents are sent to it.
 *
 * Two things together make a page such an address (2026-12-24, counted on stored pages; see
 * docs/audits/lost-addresses-2026-12-24):
 *   1. it carries no way to reach a government: no phone number, no e-mail, no postal or street
 *      address and no link to an official site or a municipal service. Alone this says little:
 *      many a small town's own page is as bare;
 *   2. it carries a clear trace of what took it over: drug names, the wording of the betting trade,
 *      a link to such a site, or the many category pages of a content blog. Alone this says little
 *      too: a town's own site can be hacked (ruling hacked-official-sites). One loose word is no
 *      trace: towns license charitable gambling, police give funeral escorts, clerks are named Judi.
 *
 * applyLostAddressGuard (website-verify.ts) turns such a page down only when a .gov takes over in
 * the same write, so no government is left without a website. This module is pure.
 * @module
 */
import { visibleText } from "./website-assess.js";

/** Reason of a page turned down here; the traces follow as `lost_trace:<trace>`. */
export const LOST_ADDRESS = "lost_address";
export const LOST_TRACE = "lost_trace:";

/**
 * Distinct category, tag and author pages linked from a front page: a content blog. A town's own
 * WordPress site had 15 (cityofbancroftky.org), the one blog among the lost addresses 63.
 */
export const LOST_BLOG_PAGES_MIN = 30;

// Every repeat below is bounded: a hostile or generated page can be 2 MB without a break.
const DASH = "[\\s.\\u2010-\\u2015-]";
const PHONE_RE = new RegExp(
  `(?:\\(\\s{0,3}\\d{3}\\s{0,3}\\)|\\b\\d{3})[\\s./\\u2010-\\u2015-]{0,5}\\d{3}${DASH}{0,5}\\d{4}\\b` +
    `|\\b\\d{3}[.\\u2010-\\u2015-]\\d{4}\\b`,
);
/** A number to tap, or one in the page's machine-readable description of itself. */
const PHONE_LINK_RE =
  /href\s{0,5}=\s{0,5}["']?\s{0,5}(?:tel|callto|sms):|"telephone"\s{0,5}:\s{0,5}"[^"]{0,20}\d/i;
/** Not a picture's name for sharp screens ("logo@2x.png"). */
const MAIL_RE =
  /mailto:|\/cdn-cgi\/l\/email-protection|[\w.+-]@(?!\d{1,2}x\b)[\w-]{1,63}(?:\.[\w-]{1,63}){0,4}\.[a-z]{2,}/i;
const STATES =
  "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming";
/** A place's state before its ZIP code; the two-letter codes in capitals only ("up to 50000"). */
const ZIP_RES = [
  new RegExp(`\\b(?:${STATES})[\\s,]{0,4}\\d{5}(?:-\\d{4})?\\b`, "i"),
  /\b(?:(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|P[AR]|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])|[A-Z]\.\s?[A-Z]\.|[A-Z][a-z]{2,5}\.)[\s,]{0,4}\d{5}(?:-\d{4})?\b/,
];
const POST_BOX_RE = /\b(?:p\.?\s?o\.?|post office)\s?box\s{0,3}#?\s?\d/i;
const STREET_RE =
  /\b\d{1,5}\s(?:[NSEW]\.?\s)?(?:[A-Z\d][\w.']{0,20}\s){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Highway|Hwy|Lane|Ln|Boulevard|Blvd|STREET|ST|AVENUE|AVE|ROAD|RD|DRIVE|HIGHWAY|HWY)\b/;
const OFFICIAL_HOST_RE =
  /\.(?:gov|mil)$|\.[a-z]{2}\.us$|(?:^|\.)(?:municode|ecode360|generalcode|amlegal|codepublishing|civicplus|revize|granicus|legistar|govpilot|schneidercorp|schneidergis|tylertech|tylerapp|tylerhost|onsolve|coderedweb|everbridge|govpaynow|xpressbillpay|municipalonlinepayments|nexbillpay|citizenserve|cloudpermit|frontdeskgworks|allpaid|paystar|payclix|invoicecloud)\./i;

const DRUG_RE = /\b(?:sildenafil|tadalafil|vardenafil|viagra|cialis|levitra)\b/gi;
/** The betting trade's own wording; a lone "casino" or "gambling" is a landmark or a permit. */
const BETTING_RE =
  /\b(?:(?:online|crypto|mobile) (?:casinos?|gambling|betting|slots?|poker)|gambling (?:market|industry|sites?|operators?|apps?)|(?:sports )?betting (?:sites?|odds|apps?|tips|market)|casino (?:bonus(?:es)?|online|sites?|games online)|slot gacor|togel|sportsbooks?)\b/gi;
/** A host that is itself such a shop. Not "casino" alone: a town links the one it has. */
const SHOP_HOST_RE =
  /(?:^|[.-])(?:apk|togel|slots?|betting|porn|viagra|cialis|escorts?)(?:[.-]|$)|online-?casino|casino-?(?:online|bonus)|togel|slot-?gacor|viagra|sildenafil/i;
const BLOG_PAGE_RE = /\/(?:category|tag|author)\/[^/?#]+/i;
const HREF_RE =
  /<a\b[^<>]{0,2000}?\bhref\s{0,5}=\s{0,5}(?:"([^"]{0,2000})"|'([^']{0,2000})'|([^"'\s>]{1,2000}))/gi;

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");
/** Numbered characters (antispambot writes a whole address in them) and the few names that matter. */
const decode = (s: string): string =>
  s
    .replace(/&#(x[0-9a-f]{1,5}|\d{1,6});/gi, (m, n: string) => {
      const code = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .replace(/&nbsp;/g, " ")
    .replace(/&[nm]dash;/g, "-")
    .replace(/&amp;/g, "&");

/** Whether an address is on a .gov. */
export function isOnGov(url: string | null | undefined): boolean {
  return /^https?:\/\/[^/?#]+\.gov\.?(?::\d+)?(?:[/?#]|$)/i.test(url ?? "");
}

/** Whether nobody can buy the address: a .gov or a state's own locality domain (oakmere.in.us). */
export function isLockedAddress(url: string): boolean {
  return isOnGov(url) || /^https?:\/\/[^/?#]+\.[a-z]{2}\.us\.?(?::\d+)?(?:[/?#]|$)/i.test(url);
}

/** What of its new owner a lost address shows; empty when the page is not one. */
export function lostAddressTraces(html: string, pageUrl: string): string[] {
  if (isLockedAddress(pageUrl)) return [];
  let own: string;
  try {
    own = bare(new URL(pageUrl).hostname);
  } catch {
    return [];
  }
  const text = decode(visibleText(html)).replace(/\s+/g, " ");
  // Scripts go first, as in visibleText: one can hold the text "<!--".
  const markup = decode(
    html
      .replace(/<(script|style)\b[\s\S]*?(?:<\/\1>|$)/gi, " ")
      .replace(/<!--[\s\S]*?(?:-->|$)/g, " "),
  );

  const words = (re: RegExp) => [...new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase()))];
  const drugs = words(DRUG_RE);
  const hosts = new Set<string>();
  const blog = new Set<string>();
  for (const m of markup.matchAll(HREF_RE)) {
    let u: URL;
    try {
      u = new URL(m[1] ?? m[2] ?? m[3] ?? "", pageUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const host = bare(u.hostname);
    if (host !== own && !host.endsWith(`.${own}`)) hosts.add(host);
    else {
      const page = BLOG_PAGE_RE.exec(u.pathname);
      if (page) blog.add(page[0].toLowerCase());
    }
  }
  const traces = [
    // One drug named is a health notice; several are a shop's list.
    ...(drugs.length >= 2 ? drugs.slice(0, 3) : []),
    ...words(BETTING_RE).slice(0, 3),
    ...[...hosts].filter((h) => SHOP_HOST_RE.test(h)).slice(0, 3),
    ...(blog.size >= LOST_BLOG_PAGES_MIN ? [`blog_pages:${blog.size}`] : []),
  ];
  if (traces.length === 0) return [];

  const reachable =
    PHONE_RE.test(text) ||
    PHONE_LINK_RE.test(html) ||
    MAIL_RE.test(markup) ||
    ZIP_RES.some((re) => re.test(text)) ||
    POST_BOX_RE.test(text) ||
    STREET_RE.test(text) ||
    [...hosts].some((h) => OFFICIAL_HOST_RE.test(h));
  return reachable ? [] : traces;
}
