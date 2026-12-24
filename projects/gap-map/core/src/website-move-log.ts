/**
 * The log rows that say a government's website moved (website-moves.ts acts on them), and what
 * counts as a move. A module of its own, so the three writers do not import the job.
 * @module
 */
import { isVendorOriginHost } from "./cisa-dotgov.js";
import { isPrivateUrl } from "./refused-urls.js";

/** A page of the website's own host, or its AgendaCenter, was forwarded to another host. */
export const FORWARDED_FLOW = "website_forwarded";
/** The job asked for a re-check of the current website because of such rows. */
export const FORWARD_RECHECK_FLOW = "website_forward_recheck";
/** A check accepted the current website at another host than the one recorded. */
export const MOVED_FLOW = "website_moved";
/** What was done about one MOVED_FLOW row (MOVE_FOLLOWED_STATUSES). */
export const MOVE_FOLLOWED_FLOW = "website_move_followed";
/** An AgendaCenter source moved with its website; subject `meeting_source:<id>`. */
export const SOURCE_MOVED_FLOW = "meeting_source_moved";

/**
 * Domains under which vendors serve customers' sites, pages or files, besides the site builders of
 * VENDOR_ORIGIN_DOMAINS: a page forwarded there has not moved the government's website.
 */
const VENDOR_PAGE_DOMAINS: readonly string[] = [
  "revize.com",
  "granicus.com",
  "legistar.com",
  "legistar1.com",
  "civicclerk.com",
  "civiclive.com",
  "catalisgov.com",
  "municode.com",
  "municodemeetings.com",
  "municipalcodeonline.com",
  "municipalimpact.com",
  "amlegal.com",
  "ecode360.com",
  "escribemeetings.com",
  "iqm2.com",
  "opengov.com",
  "cleargov.com",
  "sharepoint.com",
  "google.com",
  "facebook.com",
];

/** A hosting or page vendor's own address: a move onto one is never followed. */
export function isVendorHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return isVendorOriginHost(h) || VENDOR_PAGE_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    return new URL(url ?? "").hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

/**
 * The two hosts (no `www.`) when an address on the website's own host was forwarded to another
 * one's; null when the address is not on the website's host, stayed on it (a subdomain is still
 * it), or was sent to a vendor's own address.
 */
export function forwardedHosts(
  websiteUrl: string | null | undefined,
  url: string,
  finalUrl: string | null | undefined,
): { from: string; to: string } | null {
  const from = hostOf(websiteUrl);
  const to = hostOf(finalUrl);
  if (from === null || to === null || hostOf(url) !== from || to === from) return null;
  if (to.endsWith(`.${from}`) || from.endsWith(`.${to}`)) return null;
  return isVendorHost(to) || isPrivateUrl(finalUrl) ? null : { from, to };
}

/** The two hosts when a website recorded at `was` is now accepted at `now`; null when not a move. */
export function movedHosts(
  was: string | null | undefined,
  now: string,
): { from: string; to: string } | null {
  const from = hostOf(was);
  const to = hostOf(now);
  return from === null || to === null || from === to || isVendorHost(to) ? null : { from, to };
}

/**
 * SQL: two addresses of one meeting's AgendaCenter agenda name the same PDF. The host is left out:
 * the AgendaCenter keeps its paths when the website moves, and an agenda already read must not be
 * read again, nor its items leave the site, because the domain changed.
 */
export const sameAgendaPdfSql = (a: string, b: string): string => {
  const path = (u: string) => `substr(${u}, instr(lower(${u}), '/agendacenter/'))`;
  return `${path(a)} = ${path(b)}`;
};
