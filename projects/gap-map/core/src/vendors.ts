/**
 * Known vendor platforms that host a government's civic essentials, as URL fingerprints.
 * Collected and spot-checked against real government pages in July 2026 (see git history
 * before commit eafa64a for the sampling notes per category). A link matching one of these
 * on a government's own site is strong evidence of WHERE that category lives.
 *
 * Grouped by civic category. First match in list order wins (see `matchVendor` in html.ts).
 * @module
 */
import type { PatternRule } from "./html.js";

export const VENDOR_FINGERPRINTS = {
  meetings: [
    { pattern: "/agendacenter", label: "civicplus" },
    {
      pattern:
        "granicus\\.com/(viewpublisher|mediaplayer|agendaviewer)|viewpublisher\\.php|mediaplayer\\.php",
      label: "granicus",
    },
    { pattern: "civicclerk\\.com", label: "civicclerk" },
    { pattern: "legistar\\.com|legistar1\\.com", label: "legistar" },
    { pattern: "swagit\\.com", label: "swagit" },
    { pattern: "boarddocs\\.com", label: "boarddocs" },
    { pattern: "primegov\\.com", label: "primegov" },
    { pattern: "novusagenda\\.com", label: "novusagenda" },
    { pattern: "escribemeetings\\.com", label: "escribemeetings" },
    // The meetings portal, not the code library (municode.com, under ordinances).
    { pattern: "municodemeetings\\.com", label: "municode_meetings" },
    { pattern: "iqm2\\.com", label: "iqm2" },
  ],
  budget_finance: [
    { pattern: "cleargov\\.com", label: "cleargov" },
    { pattern: "opengov\\.com", label: "opengov" },
    { pattern: "bsaonline\\.com", label: "bsa_online" },
    { pattern: "financialtransparency", label: "financial_transparency_portal" },
    // Tyler's hosts only (munisselfservice.com, tylerhost.net, a self-hosted munis./munisweb. host): a page on the
    // government's own site whose address mentions Munis (como.gov/finance/munis-css-payments) is
    // judged by its content. Not Munising, MI (cityofmunising.org, munisingtownship.gov).
    {
      pattern:
        "tylertech(nologies)?\\.com|tylerhost\\.net|munisselfservice\\.com|//munis(web|selfserv[a-z]*)?\\.",
      label: "tyler_munis",
    },
    { pattern: "gworks\\.com", label: "gworks" },
    { pattern: "debtbook\\.com", label: "debtbook" },
  ],
  ordinances_code: [
    { pattern: "municode\\.com", label: "municode" },
    { pattern: "ecode360\\.com", label: "ecode360" },
    { pattern: "amlegal\\.com", label: "amlegal" },
    { pattern: "codepublishing\\.com", label: "code_publishing_co" },
    { pattern: "qcode\\.us", label: "qcode" },
    { pattern: "generalcode\\.com", label: "general_code" },
    { pattern: "icccodesolutions\\.org", label: "icc_code_solutions" },
  ],
  elections: [
    { pattern: "sos\\.(state\\.)?[a-z]{2,}\\.(gov|us)/.*(elect|vot)", label: "state_sos" },
    { pattern: "//[^/]*(vote|elections?)[a-z]*\\.[a-z.]+(/|$)", label: "election_office_site" },
    { pattern: "vote411\\.org", label: "vote411" },
    { pattern: "voteamerica\\.com", label: "voteamerica" },
    { pattern: "ballotpedia\\.org", label: "ballotpedia" },
    { pattern: "vote\\.org", label: "vote_org" },
  ],
  permits_licensing: [
    { pattern: "citizenserve\\.com", label: "citizenserve" },
    { pattern: "cloudpermit\\.com", label: "cloudpermit" },
    { pattern: "energov", label: "energov" },
    { pattern: "accela\\.com|citizenaccess", label: "accela" },
    { pattern: "mygov\\.us", label: "mygov" },
    { pattern: "bsaonline\\.com", label: "bsaonline" },
    { pattern: "govpilot\\.com", label: "govpilot" },
  ],
  public_records: [
    { pattern: "nextrequest", label: "nextrequest" },
    { pattern: "govqa\\.(us|com)", label: "govqa" },
    { pattern: "justfoia\\.com", label: "justfoia" },
    { pattern: "mycusthelp\\.com", label: "mycusthelp" },
  ],
  notices_news: [
    { pattern: "column\\.us", label: "column" },
    { pattern: "publicnoticeads\\.com", label: "publicnoticeads" },
    { pattern: "ipublishmedia\\.com", label: "ipublishmedia" },
    { pattern: "myclassifiedads\\.net", label: "myclassifiedads" },
  ],
} as const satisfies Record<string, readonly PatternRule[]>;

export type VendorCategory = keyof typeof VENDOR_FINGERPRINTS;

/**
 * Vendor labels that point at a state or national resource, not at the government's own
 * service: their URL proves nothing about this government, so the page itself is checked.
 */
const GENERIC_VENDOR_LABELS: ReadonlySet<string> = new Set([
  "state_sos",
  "vote411",
  "voteamerica",
  "ballotpedia",
  "vote_org",
  // matches any host named vote*/elections*: a state portal (myvote.wi.gov) as well as a county's
  "election_office_site",
]);

/**
 * Tax, utility and payment lookups: a vendor that also sells a budget or permit module, but
 * whose link is as likely a tax bill. Their URL proves nothing; the page is checked.
 * Tyler/Munis (2026-11-26): of 146 confirmed budget locations on Tyler hosts, none was a budget
 * page — Munis employee, vendor and citizen self-service (jobs, billing, tax), iTax and Empower
 * tax lookups, sign-in pages, tylertech.com/privacy.
 * gWorks (2026-11-30): of 71 confirmed budget locations on gworks.com, none was a budget page —
 * county GIS and property search (dodge.gworks.com), utility bill pay (ubi.gworks.com/<town>/),
 * a request form (ops.), a front-desk sign-in (portal.) and the terms of service.
 */
const LOOKUP_VENDOR_LABELS: ReadonlySet<string> = new Set([
  "bsa_online",
  "bsaonline",
  "tyler_munis",
  "gworks",
]);

/**
 * OpenGov sells budget products and other products on one domain. Only its budget and
 * transparency products are the budget: a budget story (`stories.opengov.com`) and a
 * government's transparency site (`<tenant>.opengov.com/`, `/transparency`, `/data`). Its
 * permitting (`<tenant>.portal.`), payments (`<tenant>.pay.`), tax (`<tenant>.taxandrevenue.`),
 * procurement (`procurement.`) and forum (`communityfeedback.`) apps never hold a budget: the
 * 2026-12 budget audit rejected 283 confirmed locations on them, every one a permit, bid, bill or
 * forum page by its own government's label (docs/audits/2026-12-budget-accuracy.md).
 */
const OPENGOV_NON_BUDGET_SUBDOMAINS: ReadonlySet<string> = new Set([
  "procurement",
  "communityfeedback",
  // OpenGov's own services: marketing, help, sign-in, status, its permit and admin apps.
  "go",
  "help",
  "support",
  "docs",
  "community",
  "login",
  "auth",
  "status",
  "api",
  "permits",
  "controlpanel",
  "admin",
]);

/** Whether the URL's own host is on opengov.com (not a redirect wrapper carrying one). */
function onOpenGov(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
    return host === "opengov.com" || host.endsWith(".opengov.com");
  } catch {
    return false;
  }
}

/**
 * Whether an OpenGov URL is one of its budget or transparency products: a budget story, or a
 * single-label tenant host that is not one of OpenGov's own product or service subdomains (tenant
 * names cannot be listed, so the product labels are).
 */
export function isOpenGovBudgetProduct(url: string): boolean {
  let host: string;
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase().replace(/\.$/, "");
    // A budget story names its tenant in the path; the bare host is OpenGov's, not a government's.
    if (host === "stories.opengov.com") return u.pathname.split("/").some(Boolean);
  } catch {
    return false;
  }
  // `<tenant>.opengov.com`: one label before the domain. A deeper host is a tenant's product app.
  const m = /^([a-z0-9-]+)\.opengov\.com$/.exec(host);
  const sub = m?.[1];
  return (
    sub !== undefined && !OPENGOV_NON_BUDGET_SUBDOMAINS.has(sub) && !SHARED_SUBDOMAINS.has(sub)
  );
}

/** Vendor subdomains shared by every customer: they do not name a government. */
const SHARED_SUBDOMAINS: ReadonlySet<string> = new Set([
  "www",
  "www2",
  "us",
  "app",
  "apps",
  "portal",
  "secure",
  "library",
  "codelibrary",
  "cms",
]);

/** Whether a vendor URL names one government's portal: its own subdomain, a path or a query. */
function isPortalSpecific(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.pathname.split("/").some(Boolean) || u.search) return true;
  const parts = u.hostname.toLowerCase().split(".");
  return parts.length > 2 && !SHARED_SUBDOMAINS.has(parts[0] ?? "");
}

/** Cloudpermit's own pages, one level down: the same for every government. */
const CLOUDPERMIT_SHARED_PATHS: ReadonlySet<string> = new Set([
  "",
  "dashboard",
  "login",
  "registration",
  "privacy-policy",
  "terms",
]);

/**
 * Whether a Cloudpermit address names one government: its own path (`/town-of-chili-ny`) or its map
 * (`/gov/map/US-KS12425`). The rest of `/gov`, the sign-up and dashboard pages and the vendor's help
 * centre are one page for all (nine published as a town's permits page, found 2026-12-24).
 */
function namesCloudpermitTenant(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  // The app is served by region (us.); any other host is the vendor's own site or help centre.
  if (!/^[a-z]{2}\.cloudpermit\.com$/i.test(u.hostname)) return false;
  const [first = "", second, third] = u.pathname.toLowerCase().split("/").slice(1);
  if (first === "gov") return second === "map" && Boolean(third);
  return first.length > 2 && !CLOUDPERMIT_SHARED_PATHS.has(first); // `/en/login`: a language
}

/**
 * The fingerprints compiled once, in list order (first match wins): the detector tests every link
 * of every crawled page against every category, so building them per call is real CPU.
 */
export const VENDOR_PATTERNS: Readonly<
  Record<VendorCategory, readonly { label: string; re: RegExp }[]>
> = Object.fromEntries(
  Object.entries(VENDOR_FINGERPRINTS).map(([c, ps]) => [
    c,
    ps.map((p) => ({ label: p.label, re: new RegExp(p.pattern, "i") })),
  ]),
) as Record<VendorCategory, { label: string; re: RegExp }[]>;

/** The fingerprint (any generic label aside) a URL matches for the category, if any. */
function vendorLabel(category: VendorCategory, url: string): string | null {
  const hit = VENDOR_PATTERNS[category].find(
    (p) => !GENERIC_VENDOR_LABELS.has(p.label) && p.re.test(url),
  );
  return hit?.label ?? null;
}

/**
 * How a vendor URL stands as evidence. `portal`: a scripted app that names one government (its own
 * subdomain, a path or a query), so the address is the evidence. `not_portal`: the vendor's bare
 * homepage (marketing copy that mentions "budget" proves nothing about a government) or a
 * tax/utility lookup (BS&A Online): never confirmed, whatever the page says. null: not a vendor
 * URL, or a state or national resource, so the page itself is checked.
 */
export function vendorStanding(
  category: VendorCategory,
  url: string,
): "portal" | "not_portal" | null {
  const label = vendorLabel(category, url);
  if (label === null) return null;
  if (
    label === "opengov" &&
    category === "budget_finance" &&
    onOpenGov(url) &&
    !isOpenGovBudgetProduct(url)
  )
    return "not_portal";
  if (label === "cloudpermit" && !namesCloudpermitTenant(url)) return "not_portal";
  return isPortalSpecific(url) && !LOOKUP_VENDOR_LABELS.has(label) ? "portal" : "not_portal";
}

/** Whether the URL is one of the category's vendor portals for a particular government. */
export function isVendorPage(category: VendorCategory, url: string): boolean {
  return vendorStanding(category, url) === "portal";
}
