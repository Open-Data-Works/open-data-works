/**
 * Meetings index v1 (lane B): the public meetings of each government, read from the meeting
 * platform its website links. Metadata and links only — body, date, agenda / minutes / video
 * URLs — never document text (licensing: notes in the `civic-essentials` skill, "Meetings index").
 *
 * Flow (.claude/rules/sources.md):
 *   1. refreshMeetingSources: every non-rejected meetings location (layer 2) on a government's
 *      current website that points at a supported platform becomes a `meeting_sources` row
 *      (platform + tenant), keeping the location id as provenance.
 *   2. scripts/meetings-load.mjs fetches each source's listing from the agent container (CivicClerk
 *      refuses Cloudflare Worker IPs), politely, and posts each raw response here.
 *   3. recordMeetingSnapshot stores the response byte-for-byte in R2 + `source_snapshots`, then
 *      parses it and upserts one `meetings` row per meeting, pointing at that snapshot.
 *
 * Parsers are linear (split + bounded regexes): the input is site-supplied (see robots-match.ts
 * for what a backtracking regex did to a crawler).
 * @module
 */
import { clientOpenSql } from "./client-refusals.js";
import { PACKET_MINUTES_KIND } from "./packet-minutes-kind.js";
import { storeUploadedSnapshot } from "./directory.js";
import { recordFlowRun } from "./flow-runs.js";
import { MAX_MEETING_RESPONSE_BYTES } from "./meeting-limits.js";
import { FORWARDED_FLOW, MOVED_FLOW, SOURCE_MOVED_FLOW } from "./website-move-log.js";
import { recordSaysCancelled, titleSaysCancelled } from "./meeting-flags.js";
import {
  isHomePage,
  tenantOfOther,
  tenantOfOtherState,
  tenantSpells,
} from "./meeting-ownership.js";
import type { MeetingHoldReason } from "./meeting-ownership.js";
import {
  LOOKUP_CONTROLS,
  LOOKUP_SOURCE,
  MAX_LOOKUPS,
  MEETINGS_LOOKUP_FLOW,
  isLookupPlatform,
  judgeLookup,
  meetingLookupBase,
  parseLookupAnswers,
} from "./meetings-lookup.js";
import type { LookupAnswer } from "./meetings-lookup.js";
import type { GovName } from "./other-government.js";

/** Platforms with a reader. Each maps to its `VENDOR_FINGERPRINTS.meetings` label. */
export const MEETING_PLATFORMS = [
  "legistar",
  "civicclerk",
  "agendacenter",
  "escribe",
  "municode_meetings",
  "iqm2",
] as const;
export type MeetingPlatform = (typeof MEETING_PLATFORMS)[number];

/** `essential_locations.vendor` (VENDOR_FINGERPRINTS.meetings label) per platform. */
export const MEETING_PLATFORM_VENDOR: Record<MeetingPlatform, string> = {
  legistar: "legistar",
  civicclerk: "civicclerk",
  agendacenter: "civicplus",
  escribe: "escribemeetings",
  municode_meetings: "municode_meetings",
  iqm2: "iqm2",
};

/**
 * Platforms whose reader is built but whose hand check has not passed: refreshMeetingSources makes
 * no source for them, so no daily reload, discovery or refresh run loads (and so publishes) one.
 * Meetings re-discovery proposes no location on one either, and layer 2 has no fingerprint for it
 * (vendors.ts), so its pages are still judged by their content. Take a platform off this list, and
 * add its fingerprint, only with a passing check in docs/audits and the chief's go-ahead.
 */
export const UNCHECKED_MEETING_PLATFORMS: readonly MeetingPlatform[] = [];

/** What a platform's listing is served as (the loader's Accept, the stored file's extension). */
export function meetingListingFormat(platform: MeetingPlatform): "html" | "json" {
  return platform === "agendacenter" || platform === "municode_meetings" || platform === "iqm2"
    ? "html"
    : "json";
}

/**
 * What every URL `meetingTenant` reads for a platform holds, lower case, also inside a link wrapper:
 * a SQL prefilter for the locations worth parsing.
 */
export const PLATFORM_URL_MARKER: Record<MeetingPlatform, string> = {
  legistar: "legistar",
  civicclerk: "civicclerk",
  agendacenter: "agendacenter",
  escribe: "escribemeetings",
  municode_meetings: "municodemeetings",
  iqm2: "iqm2",
};

/**
 * `meeting_documents.kind` (migration 0021): what a document a platform lists for a meeting is.
 * A packet is the agenda with its attachments (Legistar/CivicClerk "Agenda Packet", eScribe
 * "Merged"); `other` keeps what a platform lists under no kind we name (eScribe "Additional
 * Documents", a CivicClerk "Staff Report").
 */
export const MEETING_DOCUMENT_KINDS = [
  "agenda",
  "packet",
  "minutes",
  "video",
  "audio",
  "notice",
  "other",
] as const;
export type MeetingDocumentKind = (typeof MEETING_DOCUMENT_KINDS)[number];

/**
 * `meeting_details.meeting_type` (migration 0021), read from the platform's type, body or title
 * (meetingTypeOf). Null when nothing says (most rows): never guessed as `regular`.
 */
export const MEETING_TYPES = ["regular", "special", "work_session", "hearing", "other"] as const;
export type MeetingType = (typeof MEETING_TYPES)[number];

/** `meeting_checks.verdict` (migration 0021): a hand check of one meeting against its official page. */
export const MEETING_CHECK_VERDICTS = ["correct", "wrong", "dead", "unclear"] as const;
export type MeetingCheckVerdict = (typeof MEETING_CHECK_VERDICTS)[number];

/** Most documents kept for one meeting (CivicClerk lists every attachment). */
export const MAX_MEETING_DOCUMENTS = 25;

/**
 * `meeting_sources.status`: failing after a load could not fetch or parse it; shared when more than
 * one government's meetings location names the tenant (a county portal its towns link to), or its
 * only claimant looks not to own it (meeting-ownership.ts), so the listing cannot be attributed to
 * one government and is not loaded.
 */
export const MEETING_SOURCE_STATUSES = ["active", "failing", "shared"] as const;
export type MeetingSourceStatus = (typeof MEETING_SOURCE_STATUSES)[number];

/** flow_runs.status of the `meetings_load` flow (one run per posted response or failure). */
export const MEETING_LOAD_OUTCOMES = ["loaded", "parse_failed", "fetch_failed"] as const;
export type MeetingLoadOutcome = (typeof MEETING_LOAD_OUTCOMES)[number];
export const MEETINGS_LOAD_FLOW = "meetings_load";
/**
 * One run per complete load of a source: every page of its listing read. Status = the sweep's
 * outcome, method `full` (FULL_DAYS_BACK or more back) or `recent`. A meeting that is not withdrawn
 * was last confirmed by its source's latest `swept` run whose window covers it and whose detail has
 * no `heldUndetailed` or `kept`, nor `open` without `lookedUp` (these, or a `skipped` run, left
 * meetings it did not list unmarked;
 * AgendaCenter is never swept).
 */
export const MEETINGS_COMPLETE_FLOW = "meetings_complete";
/** Days back of a full listing. */
export const FULL_DAYS_BACK = 365;

export { MAX_MEETING_RESPONSE_BYTES };
export const MAX_MEETING_SOURCES_PAGE = 500;
/**
 * Most meetings locations one sources refresh reads. Each page also scans every location on a
 * platform (~22,000 rows, 0.1 s on 2026-12-22), so small pages cost more in all. 250 is the largest
 * page seen to answer in production: 500 failed with HTTP 500 on 2026-12-01 from after_id 18199 on
 * (then two 80-needle instr() scans a page, or a LIKE pattern over D1's 50 bytes; both are gone).
 */
export const MEETING_REFRESH_PAGE = 250;
/** Legistar Web API page size (its server maximum). */
export const LEGISTAR_PAGE_SIZE = 1000;

export function isMeetingPlatform(value: unknown): value is MeetingPlatform {
  return typeof value === "string" && (MEETING_PLATFORMS as readonly string[]).includes(value);
}

// ── Tenants ─────────────────────────────────────────────────────────────────────────────────

const LEGISTAR_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.legistar1?\.com$/;
const CIVICCLERK_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.(?:portal|api)\.civicclerk\.com$/;
const ESCRIBE_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.escribemeetings\.com$/;
const MUNICODE_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.municodemeetings\.com$/;
const IQM2_HOST_RE = /^([a-z0-9][a-z0-9-]*)\.iqm2\.com$/;
const IQM2_CALENDAR_PATH = "/Citizens/Calendar.aspx";
/** How many calendar years past `since` an iQM2 window ends. */
const IQM2_WINDOW_YEARS = 1;
const IQM2_MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const NOT_A_TENANT = new Set(["www", "webapi", "api", "portal"]);
/**
 * eScribe's Board Manager (`bm-public-missoula`): a list of boards, members and vacancies, with no
 * meetings. The same government's calendar, when it has one, is on `pub-<name>`.
 */
const ESCRIBE_BOARD_MANAGER_RE = /^bm-public(?:-|$)/;
/** eScribe's calendar endpoint (a JSON page method, POSTed: meetingFetchRequest). */
const ESCRIBE_CALENDAR_PATH = "/MeetingsCalendarView.aspx/GetCalendarMeetings";
/** Years after `since` an eScribe listing asks for (its calendar needs an end date). */
export const ESCRIBE_WINDOW_YEARS = 2;

/**
 * The platform and tenant a meetings URL points at, or null when it is not one we read:
 * `seattle.legistar.com/Calendar.aspx` → legistar / `seattle`;
 * `carpinteriaca.portal.civicclerk.com` → civicclerk / `carpinteriaca`;
 * `https://www.ankenyiowa.gov/AgendaCenter` → agendacenter / `https://www.ankenyiowa.gov`;
 * `pub-hollister.escribemeetings.com/?Year=2026` → escribe / `pub-hollister`;
 * `clearlake-ca.municodemeetings.com` → municode_meetings / `clearlake-ca`;
 * `bullochga.iqm2.com/Citizens/Calendar.aspx` → iqm2 / `bullochga`.
 * Legacy CivicClerk (`<tenant>.civicclerk.com/web/...`) has another API and is not read; eScribe's
 * Board Manager (`bm-public-...`) lists no meetings.
 */
export function meetingTenant(url: string): { platform: MeetingPlatform; tenant: string } | null {
  const direct = platformTenant(url);
  if (direct) return direct;
  // A link a page wrapped (CivicPlus's leaving-site splash, a Proofpoint URL Defense rewrite)
  // names its platform only inside the wrapper. Unwrapped once; the inner URL must be a platform.
  const inner = unwrapLinkWrapper(url);
  return inner === null ? null : platformTenant(inner);
}

/** Proofpoint URL Defense hosts (v2 `u=` parameter, v3 `__url__;` path). */
const URLDEFENSE_HOSTS = new Set(["urldefense.proofpoint.com", "urldefense.com"]);

/**
 * The destination a link wrapper points at, or null when `url` is not one we unwrap:
 * CivicPlus's leaving-site page `https://www.x.gov/?splash=<encoded url>&____isexternal=true`,
 * Proofpoint v2 `https://urldefense.proofpoint.com/v2/url?u=https-3A__x.com_&d=...` (`-XX` is a
 * hex escape, `_` a slash) and v3 `https://urldefense.com/v3/__https://x.com/__;!!...`.
 * Only an absolute http(s) destination is returned.
 */
export function unwrapLinkWrapper(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  let inner: string | null = null;
  if (URLDEFENSE_HOSTS.has(host)) {
    // Matched on the raw string: a destination with "#" would move "__;" into the URL's hash.
    const v3 = /^https?:\/\/[^/]+\/v3\/__(.+?)__;/i.exec(url);
    if (v3) inner = v3[1]!;
    else if (/^\/v2\/url$/i.test(u.pathname)) {
      const q = u.searchParams.get("u");
      if (q) {
        inner = q
          .replace(/_/g, "/")
          .replace(/-([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          );
      }
    }
  } else if (u.searchParams.has("splash")) {
    inner = u.searchParams.get("splash");
  }
  if (!inner) return null;
  try {
    const out = new URL(inner);
    return out.protocol === "https:" || out.protocol === "http:" ? out.toString() : null;
  } catch {
    return null;
  }
}

function platformTenant(url: string): { platform: MeetingPlatform; tenant: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();
  const legistar = LEGISTAR_HOST_RE.exec(host);
  if (legistar) {
    return NOT_A_TENANT.has(legistar[1]!) ? null : { platform: "legistar", tenant: legistar[1]! };
  }
  const clerk = CIVICCLERK_HOST_RE.exec(host);
  if (clerk) {
    return NOT_A_TENANT.has(clerk[1]!) ? null : { platform: "civicclerk", tenant: clerk[1]! };
  }
  const escribe = ESCRIBE_HOST_RE.exec(host);
  if (escribe) {
    return NOT_A_TENANT.has(escribe[1]!) || ESCRIBE_BOARD_MANAGER_RE.test(escribe[1]!)
      ? null
      : { platform: "escribe", tenant: escribe[1]! };
  }
  const municode = MUNICODE_HOST_RE.exec(host);
  if (municode) {
    return NOT_A_TENANT.has(municode[1]!)
      ? null
      : { platform: "municode_meetings", tenant: municode[1]! };
  }
  const iqm2 = IQM2_HOST_RE.exec(host);
  if (iqm2) return NOT_A_TENANT.has(iqm2[1]!) ? null : { platform: "iqm2", tenant: iqm2[1]! };
  if (/^\/agendacenter(?:\/|$)/i.test(u.pathname)) {
    return { platform: "agendacenter", tenant: `https://${host}` };
  }
  return null;
}

/**
 * The queue the loader reads a source in (scripts/meetings-load.mjs --hosts; core runHostQueues):
 * queues run side by side, a queue's sources one after another. Legistar, CivicClerk, eScribe
 * and the like are each one vendor's service, so each platform is one queue. An AgendaCenter site is its own
 * queue, keyed by its host without "www." (port kept), since urlMatchesTenant takes www.x.gov and
 * x.gov as one site and one may redirect to the other. Null when the tenant is not a URL.
 */
export function meetingLoadQueue(platform: MeetingPlatform, tenant: string): string | null {
  if (platform !== "agendacenter") return `platform:${platform}`;
  try {
    return new URL(tenant).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** First page of a source's listing: what the loader fetches first. */
export function meetingListingUrl(
  platform: MeetingPlatform,
  tenant: string,
  since: string,
  skip = 0,
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error(`since must be YYYY-MM-DD: ${since}`);
  switch (platform) {
    case "legistar": {
      const q = new URLSearchParams({
        $filter: `EventDate ge datetime'${since}'`,
        $orderby: "EventDate,EventId",
        $top: String(LEGISTAR_PAGE_SIZE),
        $skip: String(skip),
      });
      return `https://webapi.legistar.com/v1/${encodeURIComponent(tenant)}/events?${q.toString()}`;
    }
    case "civicclerk": {
      const q = new URLSearchParams({
        $filter: `startDateTime ge ${since}T00:00:00Z`,
        $orderby: "startDateTime,id",
      });
      return `https://${tenant}.api.civicclerk.com/v1/Events?${q.toString()}`;
    }
    case "agendacenter":
      return `${tenant}/AgendaCenter`;
    case "municode_meetings":
      // Newest first, 25 a page, no date in the address: nextListingUrl stops at `since`.
      return `https://${tenant}.municodemeetings.com/`;
    case "iqm2": {
      // One page holds the whole window. The dates are written as the site's own links write them.
      const [y, m, d] = since.split("-").map(Number);
      return `https://${tenant}.iqm2.com${IQM2_CALENDAR_PATH}?From=${m}/${d}/${y}&To=12/31/${y! + IQM2_WINDOW_YEARS}`;
    }
    case "escribe": {
      // The window rides in the query so the stored source_url records it; meetingFetchRequest
      // moves it into the POST body the endpoint reads.
      const end = new Date(`${since}T00:00:00Z`);
      end.setUTCFullYear(end.getUTCFullYear() + ESCRIBE_WINDOW_YEARS);
      const q = new URLSearchParams({
        calendarStartDate: since,
        calendarEndDate: end.toISOString().slice(0, 10),
      });
      return `https://${tenant}.escribemeetings.com${ESCRIBE_CALENDAR_PATH}?${q.toString()}`;
    }
  }
}

/**
 * CivicClerk's listing for the days `from` to `through`, both included (checked on 20 cities on
 * 2026-12-22: the same events as the open-ended listing, in a seventh of the pages, since that one
 * runs on through every meeting planned for the years ahead). Page on with nextListingUrl.
 */
export function civicClerkWindowUrl(tenant: string, from: string, through: string): string {
  if (from > through) throw new Error(`from must be on or before through: ${from} > ${through}`);
  const url = new URL(meetingListingUrl("civicclerk", tenant, from));
  const end = new Date(Date.parse(`${through}T00:00:00Z`) + 86_400_000).toISOString();
  url.searchParams.set(
    "$filter",
    `${url.searchParams.get("$filter")} and startDateTime lt ${end.slice(0, 10)}T00:00:00Z`,
  );
  return url.toString();
}

/** How the loader fetches a listing URL: a GET, except eScribe's calendar (a JSON POST). */
export interface MeetingFetchRequest {
  method: "GET" | "POST";
  /** The URL fetched (robots.txt is checked against it). */
  url: string;
  contentType?: string;
  body?: string;
}

/**
 * The request for a listing URL (meetingListingUrl / nextListingUrl). eScribe's calendar is an
 * ASP.NET page method that reads its window from a JSON body; the URL the response is stored under
 * keeps the window in its query.
 */
export function meetingFetchRequest(platform: MeetingPlatform, url: string): MeetingFetchRequest {
  if (platform !== "escribe") return { method: "GET", url };
  const u = new URL(url);
  const body = JSON.stringify({
    calendarStartDate: u.searchParams.get("calendarStartDate") ?? "",
    calendarEndDate: u.searchParams.get("calendarEndDate") ?? "",
  });
  return {
    method: "POST",
    url: `${u.origin}${u.pathname}`,
    contentType: "application/json; charset=utf-8",
    body,
  };
}

/**
 * Whether a fetched URL belongs to the source's tenant: the api refuses a response posted for
 * the wrong source, so one government's meetings never land on another's row. https only, except
 * a site read over plain http after its https gave no answer (plainHttpUrl).
 */
export function urlMatchesTenant(platform: MeetingPlatform, tenant: string, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && !(PLAIN_HTTP_PLATFORMS.has(platform) && u.protocol === "http:")) {
    return false;
  }
  const host = u.hostname.toLowerCase();
  switch (platform) {
    case "legistar":
      return (
        host === "webapi.legistar.com" &&
        u.pathname.toLowerCase().startsWith(`/v1/${tenant.toLowerCase()}/`)
      );
    case "civicclerk":
      return host === `${tenant}.api.civicclerk.com`;
    case "escribe":
      return (
        host === `${tenant.toLowerCase()}.escribemeetings.com` &&
        u.pathname.toLowerCase() === ESCRIBE_CALENDAR_PATH.toLowerCase()
      );
    case "municode_meetings":
      return (
        host === `${tenant.toLowerCase()}.municodemeetings.com` &&
        MUNICODE_LISTING_PATH_RE.test(u.pathname)
      );
    case "iqm2":
      return (
        host === `${tenant.toLowerCase()}.iqm2.com` &&
        u.pathname.toLowerCase() === IQM2_CALENDAR_PATH.toLowerCase()
      );
    case "agendacenter":
      // www and the bare domain are one site (a www ↔ apex redirect stays on the tenant).
      return (
        bareHost(`https://${host}`) === bareHost(tenant) &&
        /^\/agendacenter(?:\/|$)/i.test(u.pathname)
      );
  }
}

/** Their sites are linked and served over plain http too (plainHttpUrl). */
const PLAIN_HTTP_PLATFORMS: ReadonlySet<MeetingPlatform> = new Set(["agendacenter", "iqm2"]);

/** A failed fetch whose certificate names another host: something else answers at that address. */
export function isOtherHostsCertificate(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === "ERR_TLS_CERT_ALTNAME_INVALID";
}

/**
 * The plain-http URL to try when an AgendaCenter or iQM2 site's https gave no answer at all (`no_answer`:
 * a failed handshake, an expired certificate, a timeout), or null. Small CivicPlus sites serve
 * their AgendaCenter over http only (Green River WY, Martin Co TX, Barron WI, Lodi WI, Poteet TX,
 * Hamilton TX on 2026-11-27, each accepted by layer 1 as an http:// website). Never after an answer
 * (a 4xx, a wall: the site said no), never for an API platform, and never a TLS check relaxed: an
 * http URL that redirects to a broken https one still gives no answer (Deerfield NH's expired
 * certificate). The response is stored under the http URL it came from.
 *
 * iQM2 (2026-12-24): 11 of 14 towns' https handshakes or pages broke off, a different set each time,
 * while all 12 pages asked over http that morning opened. Not when the certificate was another
 * host's (`otherHost`); a small town's own server often shows its hosting company's, so
 * AgendaCenter sites are still read.
 */
export function plainHttpUrl(
  platform: MeetingPlatform,
  url: string,
  failure: string | undefined,
  otherHost = false,
): string | null {
  if (!PLAIN_HTTP_PLATFORMS.has(platform) || failure !== "no_answer") return null;
  if (otherHost && platform !== "agendacenter") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  u.protocol = "http:";
  return u.toString();
}

/** "https://www.x.gov/a" → "x.gov"; null for a non-URL. */
export function bareHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * The next page of a listing after `body` (page `page`, 0-based), or null: Legistar says nothing
 * about more pages, so a full page asks for the next $skip; CivicClerk names its next page, followed
 * only on the same tenant; AgendaCenter is one page.
 */
export function nextListingUrl(
  platform: MeetingPlatform,
  tenant: string,
  since: string,
  page: number,
  body: string,
): string | null {
  switch (platform) {
    case "legistar": {
      let count = 0;
      try {
        const data = JSON.parse(body) as unknown;
        count = Array.isArray(data) ? data.length : 0;
      } catch {
        count = 0;
      }
      return count >= LEGISTAR_PAGE_SIZE
        ? meetingListingUrl("legistar", tenant, since, (page + 1) * LEGISTAR_PAGE_SIZE)
        : null;
    }
    case "civicclerk":
      try {
        return parseCivicClerkEvents(body, tenant).nextUrl;
      } catch {
        return null;
      }
    case "municode_meetings":
      try {
        const listing = parseMunicodeMeetings(body, tenant);
        const dates = listing.meetings.map((m) => m.meetingDate);
        // Past the window only when the whole page is, in the platform's newest-first order: a
        // page out of order says nothing about the next one.
        const newestFirst = dates.every((d, i) => i === 0 || d <= dates[i - 1]!);
        return dates.length > 0 && newestFirst && dates[0]! < since ? null : listing.nextUrl;
      } catch {
        return null;
      }
    case "agendacenter":
    case "escribe":
    case "iqm2":
      return null;
  }
}

/** Most pages the loader reads for one source (CivicClerk serves 15 events a page). */
export const MAX_LISTING_PAGES: Record<MeetingPlatform, number> = {
  legistar: 20,
  civicclerk: 150,
  agendacenter: 1,
  escribe: 1,
  municode_meetings: 60,
  iqm2: 1,
};

// ── Parsers ─────────────────────────────────────────────────────────────────────────────────

/** One meeting as a platform lists it, shaped. */
export interface ParsedMeeting {
  vendorEventId: string;
  body: string | null;
  title: string | null;
  /** YYYY-MM-DD, the meeting's local date. */
  meetingDate: string;
  /** HH:MM, local; null when the platform gives no time. */
  meetingTime: string | null;
  cancelled: boolean;
  agendaUrl: string | null;
  minutesUrl: string | null;
  videoUrl: string | null;
  detailUrl: string | null;
  vendorLastModified: string | null;
  /** Every document the platform lists for the meeting (meeting_documents), links only. */
  documents: ParsedDocument[];
  /** From the platform's type, body or title (meetingTypeOf); null when nothing says. */
  meetingType: MeetingType | null;
  /** The meeting place as the platform gives it. */
  location: string | null;
  /** A public event the platform lists among the meetings (isEventTitle): left out like a placeholder. */
  event?: true;
}

/** One document a platform lists for a meeting. */
export interface ParsedDocument {
  kind: MeetingDocumentKind;
  /** As the platform labels it ("Agenda (PDF)", "Agenda Packet"). */
  label: string | null;
  url: string;
  /** pdf | html | docx | video | ..., when the platform or the file name says. */
  format: string | null;
}

export interface ParsedListing {
  meetings: ParsedMeeting[];
  /** Records the platform listed that had no usable date or id. */
  skipped: number;
  /** The next page to fetch, when the platform says there is one. */
  nextUrl: string | null;
  /**
   * The platform named a next page we refuse to follow (another host, plain http): the listing is
   * not whole, so no withdrawal may be read from it.
   */
  nextRefused?: boolean;
}

export class MeetingParseError extends Error {}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t.length > 0 ? t : null;
}

/** An absolute http(s) URL, or null (never a javascript: or relative link). */
function httpUrl(v: unknown, base?: string): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = base ? new URL(s, base) : new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function isoDate(v: unknown): string | null {
  const m = typeof v === "string" ? DATE_RE.exec(v) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
    ? `${m[1]}-${m[2]}-${m[3]}`
    : null;
}

/** "2:00 PM" / "9:30am" / "14:05" → "14:00" / "09:30" / "14:05"; anything else → null. */
export function clockTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^\s*(\d{1,2}):(\d{2})\s*([ap])?\.?\s*m?\.?\s*$/i.exec(v);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3]?.toLowerCase();
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "p" && h !== 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

const CANCELLED_RE = /\bcancel(?:l?ed|lation)\b/i;

/**
 * Words a platform's catch-all category is made of ("General", "Boards & Committees (except
 * Commission)", "Agendas and Minutes", "Special Meetings"). A category made only of these names no
 * body; a single board, council or commission ("Planning Commission", "Board") is never generic.
 */
const GENERIC_BODY_WORDS = new Set([
  "general",
  "other",
  "others",
  "misc",
  "miscellaneous",
  "all",
  "various",
  "uncategorized",
  "default",
  "category",
  "categories",
  "archive",
  "archives",
  "event",
  "events",
  "meeting",
  "meetings",
  "public",
  "agenda",
  "agendas",
  "minutes",
  "notice",
  "notices",
  "special",
  "hearing",
  "hearings",
  "boards",
  "committees",
  "commissions",
  "and",
  "regular",
  "session",
  "sessions",
  "work",
  "study",
  "workshop",
  "workshops",
]);
const MAX_BODY_SCAN = 200;

/**
 * A platform category or heading used as the meeting's body, or null when it is a catch-all
 * (GENERIC_BODY_WORDS): trial day 1 (tasks/odw-meetings-index-build) found CivicClerk "General"
 * and AgendaCenter "Boards & Committees (except Commission)" stored as the body. A parenthetical
 * is ignored when judging, kept when the name stands.
 */
export function bodyName(category: string | null): string | null {
  if (!category) return null;
  const words = category
    .slice(0, MAX_BODY_SCAN)
    .toLowerCase()
    .replace(/\([^()]*\)/g, " ")
    .replace(/&/g, " and ")
    .split(/[^a-z]+/)
    .filter((w) => w.length > 0);
  return words.length === 0 || words.every((w) => GENERIC_BODY_WORDS.has(w)) ? null : category;
}

const BODY_NOUNS =
  "council|board|commission|committee|subcommittee|authority|district|trustees|selectmen|aldermen|supervisors|commissioners|assessors|task force|legislature|assembly|agency|corporation|conservancy";
/** A word that makes a name a body: "Planning Board", "Coal Mines Trail Commission". */
const BODY_NOUN_RE = new RegExp(`\\b(?:${BODY_NOUNS})\\b`, "i");
/**
 * How a body's name ends ("... Commission", "... District #1", "... Commissioners") or begins
 * ("Board of Zoning Appeals", "Council on Aging": at most two words after "of", no digits):
 * "Board of Commissioners Conditional Use", "Council on Aging Annual Picnic" or "Canvass Board
 * Municipal Election Review" name a business, not a body.
 */
const BODY_SHAPE_RE = new RegExp(
  `(?:\\b(?:${BODY_NOUNS})(?:\\s+#?\\d{1,3})?$)|(?:^(?:[\\w&'.-]+\\s+){0,4}(?:board|council|commission|committee|authority|corporation)\\s+(?:of|on|for)\\s+(?:the\\s+)?[a-z&'.-]+(?:\\s+[a-z&'.-]+)?$)`,
  "i",
);
/**
 * A title that is not one body's meeting: a notice of a quorum, an event or a closure, a joint
 * meeting, a hearing (its body may be named, but so is its subject), several bodies at once.
 */
const NOT_A_BODY_RE =
  /^(?:notice|agenda|minutes|town hall|open house|work|workshop|study|budget\s+(?:work|workshop|study|session|meeting|hearing|review))\b|\b(?:joint|with|following|immediately|postponed|rescheduled|continuation|quorum|attendance|event|social|dinner|reception|ceremony|celebration|retirement|ribbon|groundbreaking|closed for|offices closed|hearings?)\b|\b(?:council|board|commission|committee)\b.*(?:\band\b|&|,).*\b(?:council|board|commission|committee)\b/i;
/**
 * Meeting words before a body's name ("Special Called Meeting of the ...", "Special Closed",
 * "Executive Session Board of Trustees", "Special Meeting Cle Elum City Council").
 */
const LEAD_MEETING_RE =
  /^(?:(?:special|regular|emergency|adjourned|annual|quarterly|monthly|call+ed|closed|cx|(?:executive|closed)\s+session)\b[\s:,-]*)*(?:(?:meeting|session)\s+(?:of\s+(?:the\s+)?)?)?/i;
/** Meeting words after it ("City Council Study Session Meeting", "Committee Mtg"). */
const TAIL_MEETING_RE =
  /(?:[\s-]+(?:special|regular|emergency|adjourned|annual|call+ed|budget|monthly|quarterly|business|organizational|review|closed|executive|open|meeting|meetings|mtg|session|sessions|work|study|workshop|worksession|retreat))+$/i;
const TITLE_MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
/**
 * A date anywhere in a name, as the 2026-12-03 dry run found them: "May 4, 2026,", "November
 * 18th, 2026", "CVB January 15, 2026 Board", "May 27 General Plan ...", "02-25-2026",
 * "2026-05-13", "2026.07.16", "7/15/2026", "18NOV26", "061826", "20260505", "FY27", a leading
 * year ("2027 City Council Budget Workshop") or a leading month alone ("November Board of ...").
 */
const TITLE_DATE_RE = new RegExp(
  [
    `\\b${TITLE_MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?,?`,
    `\\b${TITLE_MONTH}\\s+\\d{4},?`,
    "\\b\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{2,4}\\b,?",
    "\\b\\d{1,2}[a-z]{3}\\d{2}\\b",
    "\\b\\d{6,8}\\b",
    "\\bfy\\s?\\d{2,4}\\b",
    "^\\d{4}\\b,?",
    `^${TITLE_MONTH}(?=\\s+[A-Z])`,
  ].join("|"),
  "gi",
);
const MAX_BODY_TITLE = 300;

/**
 * The body a meeting's own name states, for a platform whose category is a catch-all (bodyName
 * null): CivicClerk "General" events (3,513 in the vendor audit) are named for their body, "Coal
 * Mines Trail Commission Meeting (Roslyn City Hall)" → "Coal Mines Trail Commission", "Special
 * City Council Meeting" → "City Council", "Springfield School Committee - Special Meeting" →
 * "Springfield School Committee". Null rather than a guess: no body noun ("Public Hearing", "One
 * Time Event"), a notice or event (NOT_A_BODY_RE), a name not shaped like a body (BODY_SHAPE_RE),
 * or two parts that each name one ("School Committee - Contracts Subcommittee Meeting").
 */
export function bodyFromTitle(title: string | null): string | null {
  if (!title) return null;
  const text = title
    .slice(0, MAX_BODY_TITLE)
    .replace(/\*+\s*cancel+ed\s*\*+/gi, " ")
    .replace(/[-–—]?\s*\bcancel+(?:ed|ation)\b\s*[-–—]?/gi, " ")
    .trim();
  if (NOT_A_BODY_RE.test(text)) return null;
  const names: string[] = [];
  for (const part of text.split(/\s+[-–—:|]\s+|\s*[:|]\s+/)) {
    // A closing parenthetical that names a body is a second one ("FY27 Budget Committee Review
    // Meeting (Public Safety Committee)"); else it is a place or a note, dropped.
    const aside = /\(([^()]*)\)\s*$/.exec(part)?.[1];
    if (aside && BODY_NOUN_RE.test(aside)) return null;
    let name = part
      .replace(/\s*\([^()]*\)\s*$/, "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[\s,;:.\-–—]+$/, "");
    if (!BODY_NOUN_RE.test(name)) continue;
    name = name
      .replace(TITLE_DATE_RE, " ")
      .replace(/\s+/g, " ")
      .replace(/^[\s,.-]+|[\s,.-]+$/g, "")
      .replace(LEAD_MEETING_RE, "")
      .replace(TAIL_MEETING_RE, "")
      .trim();
    // A year left in it is a date this rule did not read ("Novembr 30, 2026 Fair Housing Board"),
    // and the notice and event words are judged again on what is left.
    if (
      BODY_SHAPE_RE.test(name) &&
      !/\b(?:19|20)\d{2}\b/.test(name) &&
      !NOT_A_BODY_RE.test(name) &&
      bodyName(name) !== null &&
      name.length <= 120
    )
      names.push(name);
    else return null;
  }
  return names.length === 1 ? names[0]! : null;
}

// Linear patterns over a bounded slice of platform text (MAX_TYPE_SCAN).
const MEETING_TYPE_RES: [MeetingType, RegExp][] = [
  ["special", /\b(?:special|emergency)\b/i],
  ["work_session", /\b(?:work\s{0,3}session|workshop|study\s{1,3}session)\b/i],
  ["hearing", /\bpublic\s{1,3}hearings?\b/i],
  ["regular", /\bregular\b/i],
];
const MAX_TYPE_SCAN = 300;

/**
 * The meeting type a platform's own words name, first text that names one wins: "City Council -
 * Special Meeting" → special, "Planning Commission Regular Meeting" → regular, "Budget Workshop" →
 * work_session, "Public Hearing" → hearing. Null when none does: a body name alone ("City Council")
 * says nothing, and is never taken as regular.
 */
export function meetingTypeOf(...texts: (string | null | undefined)[]): MeetingType | null {
  for (const t of texts) {
    if (!t) continue;
    const text = t.slice(0, MAX_TYPE_SCAN);
    for (const [type, re] of MEETING_TYPE_RES) if (re.test(text)) return type;
  }
  return null;
}

/** "PDF" / ".pdf" / "HTML" → "pdf" / "pdf" / "html"; a file URL's extension; else null. */
function docFormat(declared: unknown, url?: string): string | null {
  const d = str(declared)?.toLowerCase().replace(/^\./, "");
  if (d && /^[a-z0-9]{1,10}$/.test(d)) return d;
  if (!url) return null;
  try {
    const ext = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)?.[1];
    return ext ? ext.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Documents with a URL, each URL once (first wins), at most MAX_MEETING_DOCUMENTS. */
function documentList(docs: (ParsedDocument | null)[]): ParsedDocument[] {
  const seen = new Set<string>();
  const out: ParsedDocument[] = [];
  for (const d of docs) {
    if (!d || seen.has(d.url) || out.length >= MAX_MEETING_DOCUMENTS) continue;
    seen.add(d.url);
    out.push(d);
  }
  return out;
}

function doc(
  kind: MeetingDocumentKind,
  label: string | null,
  url: string | null,
  format: string | null = null,
): ParsedDocument | null {
  return url ? { kind, label, url, format: format ?? docFormat(null, url) } : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MeetingParseError("response is not JSON");
  }
}

/**
 * Legistar Web API `GET /v1/<client>/events` (a JSON array). EventDate carries the date only
 * ("2026-11-02T00:00:00"); EventTime the local clock time ("2:00 PM").
 */
export function parseLegistarEvents(text: string): ParsedListing {
  const data = parseJson(text);
  if (!Array.isArray(data)) throw new MeetingParseError("Legistar events must be a JSON array");
  const meetings: ParsedMeeting[] = [];
  let skipped = 0;
  for (const raw of data) {
    const e = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const id = typeof e.EventId === "number" ? String(e.EventId) : str(e.EventId);
    const date = isoDate(e.EventDate);
    if (!id || !date) {
      skipped++;
      continue;
    }
    // The agenda status, or a comment whose first five words say so ("Cancellation Notice",
    // "Meeting Cancelled", "This meeting has been canceled"), unless it is a cancellation OF
    // something ("Public hearing on cancellation of franchise agreement" is held).
    const head = (str(e.EventComment) ?? "").split(/\s+/).slice(0, 6).join(" ");
    const cancelled =
      CANCELLED_RE.test(str(e.EventAgendaStatusName) ?? "") ||
      (CANCELLED_RE.test(head.split(" ").slice(0, 5).join(" ")) &&
        !/\bcancel\w*\s+of\b/i.test(head)) ||
      // Some tenants keep a body for it: "Rules Committee - CANCELLED" (meeting-flags.ts).
      recordSaysCancelled({ date, body: str(e.EventBodyName) });
    const modified = str(e.EventLastModifiedUtc);
    const agendaUrl = httpUrl(e.EventAgendaFile);
    const minutesUrl = httpUrl(e.EventMinutesFile);
    const videoUrl = httpUrl(e.EventVideoPath);
    meetings.push({
      vendorEventId: id,
      body: str(e.EventBodyName),
      title: null,
      meetingDate: date,
      meetingTime: clockTime(e.EventTime),
      cancelled,
      agendaUrl,
      minutesUrl,
      videoUrl,
      detailUrl: httpUrl(e.EventInSiteURL),
      vendorLastModified:
        modified && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(modified) ? `${modified}Z` : modified,
      documents: documentList([
        doc("agenda", "Agenda", agendaUrl),
        doc("minutes", "Minutes", minutesUrl),
        doc("video", "Video", videoUrl, "video"),
      ]),
      meetingType: meetingTypeOf(str(e.EventComment), str(e.EventBodyName)),
      location: str(e.EventLocation),
    });
  }
  // A full page means there may be more: the loader asks for the next $skip.
  return { meetings, skipped, nextUrl: null };
}

/** CivicClerk published-file `type` → document kind (others are `other`, labelled by type). */
const CIVICCLERK_DOC_KINDS: Record<string, MeetingDocumentKind> = {
  agenda: "agenda",
  "agenda packet": "packet",
  minutes: "minutes",
  notice: "notice",
};

/** CivicClerk public file link for a published file id. */
export function civicClerkFileUrl(tenant: string, fileId: number): string {
  return `https://${tenant}.api.civicclerk.com/v1/Meetings/GetMeetingFileStream(fileId=${fileId},plainText=false)`;
}

/**
 * CivicClerk `GET https://<tenant>.api.civicclerk.com/v1/Events` (OData: `value` + nextLink).
 * startDateTime is the LOCAL wall time with a "Z" suffix (Carpinteria's 5:30 PM Tree Advisory
 * Board is "17:30:00Z", checked against its agenda 2026-11-25), so the suffix is dropped, not
 * converted. A "Minutes" file is what the meeting published under that label: often the
 * minutes of an earlier meeting, up for approval.
 */
export function parseCivicClerkEvents(text: string, tenant: string): ParsedListing {
  const data = parseJson(text);
  const value =
    typeof data === "object" && data !== null ? (data as Record<string, unknown>).value : null;
  if (!Array.isArray(value))
    throw new MeetingParseError("CivicClerk events must have a value array");
  const meetings: ParsedMeeting[] = [];
  let skipped = 0;
  for (const raw of value) {
    const e = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const id = typeof e.id === "number" ? String(e.id) : null;
    const start = str(e.startDateTime) ?? str(e.eventDate);
    const date = isoDate(start);
    if (!id || !date || e.isDeleted === true) {
      skipped++;
      continue;
    }
    const files = Array.isArray(e.publishedFiles) ? e.publishedFiles : [];
    const fileOf = (...types: string[]): string | null => {
      for (const t of types) {
        for (const f of files) {
          const r = (typeof f === "object" && f !== null ? f : {}) as Record<string, unknown>;
          if (str(r.type)?.toLowerCase() === t && typeof r.fileId === "number" && r.fileId > 0) {
            return civicClerkFileUrl(tenant, r.fileId);
          }
        }
      }
      return null;
    };
    const youtube = str(e.youtubeVideoId);
    const title = str(e.eventName);
    const body =
      bodyName(str(e.categoryName)) ?? bodyName(str(e.eventCategoryName)) ?? bodyFromTitle(title);
    const videoUrl =
      youtube && /^[\w-]{6,20}$/.test(youtube)
        ? `https://www.youtube.com/watch?v=${youtube}`
        : httpUrl(e.externalMediaUrl);
    const fileDocs = files.map((f) => {
      const r = (typeof f === "object" && f !== null ? f : {}) as Record<string, unknown>;
      if (typeof r.fileId !== "number" || !Number.isInteger(r.fileId) || r.fileId <= 0) return null;
      const type = str(r.type);
      const kind = CIVICCLERK_DOC_KINDS[type?.toLowerCase() ?? ""] ?? "other";
      // `url` is CivicClerk's storage path ("stream/CARPINTERIACA/24e50ad8b7.pdf"): its extension.
      const path = str(r.url)?.replace(/[?#].*$/, "") ?? "";
      const ext = /\.([a-z0-9]{2,5})$/i.exec(path)?.[1]?.toLowerCase() ?? null;
      return doc(kind, type ?? str(r.name), civicClerkFileUrl(tenant, r.fileId), ext);
    });
    const place = (
      typeof e.eventLocation === "object" && e.eventLocation !== null ? e.eventLocation : {}
    ) as Record<string, unknown>;
    const location = str(
      ["address1", "address2", "city", "state", "zipCode"]
        .map((k) => str(place[k]))
        .filter((v): v is string => v !== null)
        .join(", "),
    );
    meetings.push({
      vendorEventId: id,
      body,
      title,
      meetingDate: date,
      // eventDate alone carries no reliable time.
      meetingTime: str(e.startDateTime) ? clockTime(start!.slice(11, 16)) : null,
      cancelled: titleSaysCancelled(title, date),
      agendaUrl: fileOf("agenda", "agenda packet"),
      minutesUrl: fileOf("minutes"),
      videoUrl,
      detailUrl: `https://${tenant}.portal.civicclerk.com/event/${id}/files`,
      vendorLastModified: null,
      documents: documentList([...fileDocs, doc("video", "Video", videoUrl, "video")]),
      meetingType: meetingTypeOf(title, body),
      location,
    });
  }
  const next = httpUrl((data as Record<string, unknown>)["@odata.nextLink"]);
  return {
    meetings,
    skipped,
    nextUrl: next && urlMatchesTenant("civicclerk", tenant, next) ? next : null,
    nextRefused:
      (data as Record<string, unknown>)["@odata.nextLink"] != null &&
      !(next && urlMatchesTenant("civicclerk", tenant, next)),
  };
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  thinsp: " ",
  mdash: "—",
  ndash: "–",
};

/** HTML character references decoded ("&amp;" → "&", "&#39;" → "'"); unknown names kept. */
function decodeEntities(text: string): string {
  return text.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (all, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : " ";
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}

function htmlText(fragment: string): string | null {
  return str(decodeEntities(fragment.replace(/<[^>]*>/g, " ")));
}

/**
 * A platform's plain-text field that arrives HTML-escaped (eScribe's calendar JSON: "Finance &amp;
 * Policy Committee", "Commissioners&#39; Meeting"; 63 stored meetings in the vendor audit). Tags
 * are not stripped: the field is text, not markup.
 */
function escapedText(v: unknown): string | null {
  const t = str(v);
  return t === null ? null : str(decodeEntities(t));
}

const AC_FILE_RE =
  /href="(\/AgendaCenter\/ViewFile\/(Agenda|Minutes)\/_(\d{2})(\d{2})(\d{4})-(\d+))(?:\?[^"]*)?"/gi;
const AC_TITLE_RE =
  /<p>\s*<a [^>]*href="\/AgendaCenter\/ViewFile\/Agenda\/[^"]*"[^>]*>([^<]*)<\/a>/i;
const AC_CATEGORY_RE = /aria-controls="category-panel-(\d+)"[^>]*>([^<]*)</gi;
const AC_YEAR_LABEL_RE = /aria-label="([^"]*?) \d{4}"/;

/**
 * CivicPlus AgendaCenter: the `/AgendaCenter` page (each board's most recent year, inline) or an
 * `/AgendaCenter/UpdateCategoryList` fragment. One row per agenda; its id and date come from the
 * file URL (`/AgendaCenter/ViewFile/Agenda/_MMDDYYYY-<id>`), the board from the category heading.
 */
export function parseAgendaCenterPage(html: string, origin: string): ParsedListing {
  const names = new Map<string, string>();
  for (const m of html.matchAll(AC_CATEGORY_RE)) {
    const name = htmlText(m[2]!);
    if (name) names.set(m[1]!, name);
  }
  const sections = html.split('<span id="section');
  if (sections.length < 2 && !html.includes("catAgendaRow")) {
    throw new MeetingParseError("not an AgendaCenter listing (no category sections)");
  }
  const meetings: ParsedMeeting[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const section of sections.slice(1)) {
    const catId = /^(\d+)/.exec(section)?.[1] ?? "";
    const yearLabel = AC_YEAR_LABEL_RE.exec(section.slice(0, 4000))?.[1];
    const body = bodyName(names.get(catId) ?? (yearLabel ? htmlText(yearLabel) : null));
    for (const row of section.split('class="catAgendaRow"').slice(1)) {
      let agenda: RegExpMatchArray | null = null;
      let minutes: RegExpMatchArray | null = null;
      for (const m of row.matchAll(AC_FILE_RE)) {
        if (m[2]!.toLowerCase() === "agenda") agenda ??= m;
        else minutes ??= m;
      }
      const key = agenda ?? minutes;
      const date = key ? isoDate(`${key[5]}-${key[3]}-${key[4]}`) : null;
      if (!key || !date) {
        skipped++;
        continue;
      }
      const id = key[6]!;
      if (seen.has(id)) continue;
      seen.add(id);
      const title = htmlText(AC_TITLE_RE.exec(row)?.[1] ?? "");
      const mediaAt = row.indexOf('class="media"');
      const video =
        mediaAt >= 0
          ? httpUrl(/href="(https?:[^"]*)"/i.exec(row.slice(mediaAt))?.[1]?.replace(/&amp;/g, "&"))
          : null;
      const agendaUrl = agenda ? new URL(agenda[1]!, origin).toString() : null;
      const minutesUrl = minutes ? new URL(minutes[1]!, origin).toString() : null;
      meetings.push({
        vendorEventId: id,
        body,
        title,
        meetingDate: date,
        meetingTime: null,
        cancelled: titleSaysCancelled(title, date),
        agendaUrl,
        minutesUrl,
        videoUrl: video,
        detailUrl: null,
        vendorLastModified: null,
        documents: documentList([
          doc("agenda", "Agenda", agendaUrl),
          doc("minutes", "Minutes", minutesUrl),
          doc("video", "Video", video, "video"),
        ]),
        meetingType: meetingTypeOf(title),
        location: null,
      });
    }
  }
  return { meetings, skipped, nextUrl: null };
}

/** eScribe document `Type` → kind. A "Merged" document is the agenda with its attachments. */
const ESCRIBE_DOC_KINDS: Record<string, MeetingDocumentKind> = {
  agenda: "agenda",
  agendacover: "agenda",
  merged: "packet",
  mergedcover: "packet",
  postminutes: "minutes",
  minutes: "minutes",
  video: "video",
  audio: "audio",
  notice: "notice",
};

/**
 * eScribe `POST /MeetingsCalendarView.aspx/GetCalendarMeetings` (`{d: [...]}`, checked on
 * Hollister CA 2026-12-01). StartDate is the local wall time ("2026/11/19 10:00:00"); document
 * links are relative to the tenant host ("/FileStream.ashx?DocumentId=…",
 * "./Players/ISIStandAlonePlayer.aspx?Id=…"). A cancelled meeting is renamed "CANCELLED MEETING",
 * so its name is no body.
 */
export function parseEscribeMeetings(text: string, tenant: string): ParsedListing {
  const data = parseJson(text);
  const list =
    typeof data === "object" && data !== null ? (data as Record<string, unknown>).d : null;
  if (!Array.isArray(list)) throw new MeetingParseError("eScribe calendar must have a d array");
  const base = `https://${tenant}.escribemeetings.com/`;
  // Same host over https only: a link is the tenant's own file or page, never an outside one.
  const onTenant = (url: string | null): string | null =>
    url && url.startsWith(base) ? url : null;
  const meetings: ParsedMeeting[] = [];
  let skipped = 0;
  for (const raw of list) {
    const e = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const id = str(e.ID);
    const start = str(e.StartDate)?.replace(/^(\d{4})\/(\d{2})\/(\d{2})/, "$1-$2-$3") ?? null;
    const date = isoDate(start);
    if (!id || !date) {
      skipped++;
      continue;
    }
    const links = Array.isArray(e.MeetingDocumentLink) ? e.MeetingDocumentLink : [];
    const documents = documentList(
      links.map((l) => {
        const r = (typeof l === "object" && l !== null ? l : {}) as Record<string, unknown>;
        const type = (str(r.Type) ?? "").toLowerCase();
        const url = onTenant(httpUrl(r.Url, base));
        if (!url) return null;
        return doc(
          ESCRIBE_DOC_KINDS[type] ?? "other",
          escapedText(r.Title),
          url,
          docFormat(r.Format, url),
        );
      }),
    );
    // The v1 link for a kind: its PDF, else any of its documents, never a cover page if there is
    // more (eScribe lists "Agenda Cover Page (PDF)" before "Agenda (PDF)").
    const first = (kind: MeetingDocumentKind): string | null => {
      const all = documents.filter((d) => d.kind === kind);
      const main = all.filter((d) => !/\bcover\b/i.test(d.label ?? ""));
      const pool = main.length > 0 ? main : all;
      return (pool.find((d) => d.format === "pdf") ?? pool[0])?.url ?? null;
    };
    const name = escapedText(e.MeetingName);
    const type = escapedText(e.MeetingType);
    // A tenant may leave the name and list a "Notice of Cancellation" document instead.
    const cancelled =
      titleSaysCancelled(type, date) ||
      recordSaysCancelled({ date, title: name, documentLabels: documents.map((d) => d.label) });
    meetings.push({
      vendorEventId: id,
      body:
        type && !CANCELLED_RE.test(type) && !titleSaysCancelled(type, date) ? bodyName(type) : null,
      title: name,
      meetingDate: date,
      meetingTime: start && start.length >= 16 ? clockTime(start.slice(11, 16)) : null,
      cancelled,
      agendaUrl: first("agenda"),
      minutesUrl: first("minutes"),
      videoUrl: first("video"),
      // The calendar's own `Url` (MeetingsCalendarView.aspx/Meeting?Id=) answers 404; Meeting.aspx
      // is the tenant's meeting page (checked on Hollister 2026-12-01: 302 to its agenda view),
      // built from the id, so no platform-given link is followed.
      detailUrl: `${base}Meeting.aspx?Id=${encodeURIComponent(id)}`,
      vendorLastModified: null,
      documents,
      meetingType: meetingTypeOf(name, type),
      location: escapedText(e.Location),
    });
  }
  return { meetings, skipped, nextUrl: null };
}

/** The listing's address: the front page, or the view its "View Additional Meetings" link pages. */
const MUNICODE_LISTING_PATH_RE = /^\/(?:meetings\d*\/?)?$/i;
const MUNICODE_LISTING_RE = /<caption>\s*Meetings Directory|id="views-exposed-form-calendar-page/i;
/** The next page's link: "View Additional Meetings", or the "next" of a portal with numbered pages. */
const MUNICODE_NEXT_RE = /<li class="(?:pager__item|pager-next[^"]*)">\s*<a\s[^>]*?href="([^"]*)"/i;
const MUNICODE_PAGE_ROWS = 25;
const MUNICODE_GROUP_RE =
  /<select[^>]*name="field_microsite_tid_selective"[^>]*>([\s\S]*?)<\/select>/i;
const MUNICODE_DETAIL_RE = /<a\s[^>]*?href="(\/[^"?#]*)"/i;

/** "Plan & Zoning Board" → "planandzoningboard": how the platform spells a group in `/bc-<slug>/`. */
function groupSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

/**
 * A Municode Meetings front page (`https://<tenant>.municodemeetings.com/`, a Drupal table, checked
 * on Whitewater WI and Madison AL 2026-12-23): one row per meeting, newest first. A row has no id
 * of its own, and its "View Details" path follows the title, so the id is the board the path names,
 * the date and the time (`bc-citycouncil/2026-12-22T17:00`; the date alone when no time is shown):
 * a retitled or cancelled meeting stays the same row. Two meetings of one board at one time (18
 * pairs in 1,699 meetings of 17 places) are told apart by their order on the page (`~2`). The date
 * is the local wall time in the span's `content`; the clock time is read from what the page shows,
 * since a meeting with no time has midnight there. The body is the meeting group the detail path
 * names, when the page's own group list has it, else what the title states.
 *
 * Known limit: a pair split over two pages gets one id, and the later page's meeting is kept.
 */
export function parseMunicodeMeetings(html: string, tenant: string): ParsedListing {
  if (!MUNICODE_LISTING_RE.test(html)) {
    throw new MeetingParseError("not a Municode Meetings listing (no meetings directory)");
  }
  const base = `https://${tenant}.municodemeetings.com/`;
  const groups = new Map<string, string>();
  for (const o of (MUNICODE_GROUP_RE.exec(html)?.[1] ?? "").matchAll(
    /<option value="(\d+)"[^>]*>([^<]*)</g,
  )) {
    const name = htmlText(o[2]!);
    if (name) groups.set(groupSlug(name), name);
  }
  const meetings: ParsedMeeting[] = [];
  const seen = new Set<string>();
  const sameTime = new Map<string, number>();
  let skipped = 0;
  const table = html.split("<tbody>")[1]?.split("</tbody>")[0] ?? "";
  const rows = table.split(/<tr[\s>]/).slice(1);
  for (const row of rows) {
    const cells = new Map<string, string>();
    for (const cell of row.split(/<td[\s>]/).slice(1)) {
      const label = /^[^>]*data-th="([^"]*)"[^>]*>/.exec(` ${cell}`);
      if (label) cells.set(label[1]!.toLowerCase(), ` ${cell}`.slice(label[0].length));
    }
    const when = cells.get("date") ?? "";
    const date = isoDate(/\scontent="([^"]*)"/.exec(when)?.[1]);
    const path = MUNICODE_DETAIL_RE.exec(cells.get("view") ?? "")?.[1];
    const detailPath = path?.replace(/^\/+|\/+$/g, "");
    if (!date || !detailPath) {
      skipped++;
      continue;
    }
    if (seen.has(detailPath)) continue;
    seen.add(detailPath);
    const shown = htmlText(when);
    const time = clockTime(/(\d{1,2}:\d{2}\s?[ap]m)/i.exec(shown ?? "")?.[1]);
    const key = `${detailPath.split("/")[0]}/${date}${time ? `T${time}` : ""}`;
    const nth = (sameTime.get(key) ?? 0) + 1;
    sameTime.set(key, nth);
    const detailUrl = new URL(path!, base).toString();
    const title = htmlText(cells.get("meeting") ?? "");
    const documents = documentList(
      (
        [
          ["agenda", "agenda"],
          ["packet", "agenda packet"],
          ["minutes", "minutes"],
          ["other", "agenda summary"],
          ["video", "video"],
        ] as const
      ).flatMap(([kind, column]) =>
        [...(cells.get(column) ?? "").matchAll(/<a\s[^>]*?href="([^"]*)"([\s\S]*?)<\/a>/gi)].map(
          (a) => {
            const url = httpUrl(decodeEntities(a[1]!), base);
            // The Video column usually links the meeting's own page, where the player is: no video link.
            if (kind === "video")
              return url === detailUrl ? null : doc("video", "Video", url, "video");
            const icon =
              /class="meetings-icon (pdf|html)"/i.exec(a[2]!)?.[1]?.toLowerCase() ?? null;
            const name = {
              agenda: "Agenda",
              packet: "Agenda Packet",
              minutes: "Minutes",
              other: "Agenda Summary",
            }[kind];
            return doc(kind, icon ? `${name} (${icon.toUpperCase()})` : name, url, icon);
          },
        ),
      ),
    );
    const first = (kind: MeetingDocumentKind): string | null => {
      const all = documents.filter((d) => d.kind === kind);
      return (all.find((d) => d.format === "pdf") ?? all[0])?.url ?? null;
    };
    const group = groups.get(
      /^bc-([^/]+)\//.exec(detailPath)?.[1]?.replace(/[^a-z0-9]/gi, "") ?? "",
    );
    meetings.push({
      vendorEventId: nth > 1 ? `${key}~${nth}` : key,
      body: bodyName(group ?? null) ?? bodyFromTitle(title),
      title,
      meetingDate: date,
      meetingTime: time,
      cancelled: titleSaysCancelled(title, date),
      agendaUrl: first("agenda") ?? first("packet"),
      minutesUrl: first("minutes"),
      videoUrl: first("video"),
      detailUrl,
      vendorLastModified: null,
      documents,
      meetingType: meetingTypeOf(title, group),
      location: null,
      ...(isEventTitle(title) ? { event: true as const } : {}),
    });
  }
  const link = MUNICODE_NEXT_RE.exec(html)?.[1];
  const next = link === undefined ? null : httpUrl(decodeEntities(link), base);
  const ok = next !== null && urlMatchesTenant("municode_meetings", tenant, next);
  return {
    meetings,
    skipped,
    nextUrl: ok ? next : null,
    // A full page with no next link we can read may be cut short: never taken for the whole listing.
    nextRefused: link !== undefined ? !ok : rows.length >= MUNICODE_PAGE_ROWS,
  };
}

/** iQM2 files its documents by the label a government gave them; the file type number is no guide. */
function iqm2Kind(label: string): MeetingDocumentKind {
  if (/minutes/i.test(label)) return /summary/i.test(label) ? "other" : "minutes";
  if (/packet/i.test(label)) return "packet";
  return /agenda/i.test(label) ? "agenda" : "other";
}

/**
 * An iQM2 calendar (`https://<tenant>.iqm2.com/Citizens/Calendar.aspx`, list view, checked on 1,657
 * meetings of 17 places on 2026-12-23): one row per meeting in the asked window, each with the
 * platform's own id. The link's tooltip states the date, time, board, type, status and place. A
 * document not posted is a link of class `HiddenDocumentLink`; a video opens by script on the
 * meeting's own page, so it has no address of its own here. A window without meetings is a page
 * with the meetings panel and no rows.
 */
export function parseIqm2Calendar(html: string, tenant: string): ParsedListing {
  if (!/id="ContentPlaceholder1_pnlMeetings"/.test(html)) {
    throw new MeetingParseError("not an iQM2 calendar (no meetings panel)");
  }
  const base = `https://${tenant}.iqm2.com/Citizens/`;
  const meetings: ParsedMeeting[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const row of html.split(/<div class="Row MeetingRow/).slice(1)) {
    const link =
      /class="RowLink">\s*<a href="[^"]*Detail_Meeting\.aspx\?ID=(\d+)"[^>]*? title="([^"]*)"/i.exec(
        row,
      );
    const facts = decodeEntities(link?.[2] ?? "").split(/\r\n?|\n/);
    const when = /([A-Z]{3})[A-Z]* (\d{1,2}), (\d{4})(?:\s+(\d{1,2}:\d{2}\s?[AP]M))?\s*$/i.exec(
      facts[0] ?? "",
    );
    const month = when ? IQM2_MONTHS.indexOf(when[1]!.toLowerCase()) + 1 : 0;
    const date = isoDate(
      when && month > 0
        ? `${when[3]!}-${String(month).padStart(2, "0")}-${when[2]!.padStart(2, "0")}`
        : undefined,
    );
    if (!link || !date) {
      skipped++;
      continue;
    }
    if (seen.has(link[1]!)) continue;
    seen.add(link[1]!);
    const fact = (name: string): string | null => {
      const line = facts.find((f) => f.startsWith(`${name}:`));
      return line ? htmlText(line.slice(name.length + 1)) : null;
    };
    const type = fact("Type");
    const board = fact("Board");
    const time = clockTime(when![4]);
    const place = facts
      .slice(facts.findIndex((f) => f.startsWith("Status:")) + 1)
      .flatMap((f) => htmlText(f) ?? []);
    const title = htmlText(/class="[^"]*\bRowDetails"[^>]*>([\s\S]*?)<\/div>/.exec(row)?.[1] ?? "");
    const links =
      row.split('class="RowRight MeetingLinks"')[1]?.split('class="RowBottom"')[0] ?? "";
    const documents = documentList(
      [...links.matchAll(/<a\s([^>]*)>([^<]*)<\/a>/gi)].map((a) => {
        const href = /href=(["'])(.*?)\1/i.exec(a[1]!)?.[2] ?? "";
        if (/HiddenDocumentLink/.test(a[1]!) || !/^File(?:Open|View)\.aspx\?/i.test(href))
          return null;
        const label = htmlText(a[2]!) ?? "Document";
        return doc(iqm2Kind(label), label, httpUrl(decodeEntities(href), base), null);
      }),
    );
    const first = (kind: MeetingDocumentKind): string | null =>
      documents.find((d) => d.kind === kind)?.url ?? null;
    meetings.push({
      vendorEventId: link[1]!,
      body: bodyName(board),
      title,
      meetingDate: date,
      // Midnight is a meeting entered without its time (Revere's agendas say 5:30 and 6:00 PM).
      meetingTime: time === "00:00" ? null : time,
      cancelled: /^cancell?ed$/i.test(fact("Status") ?? "") || titleSaysCancelled(title, date),
      agendaUrl: first("agenda") ?? first("packet"),
      minutesUrl: first("minutes"),
      videoUrl: null,
      detailUrl: new URL(`Detail_Meeting.aspx?ID=${link[1]!}`, base).toString(),
      vendorLastModified: null,
      documents,
      meetingType: meetingTypeOf(type, title),
      location: place.length > 0 ? place.join(", ") : null,
      ...(isEventTitle(title) ? { event: true as const } : {}),
    });
  }
  return { meetings, skipped, nextUrl: null, nextRefused: false };
}

/** The parser for a platform's raw listing. */
export function parseMeetingListing(
  platform: MeetingPlatform,
  tenant: string,
  body: string,
): ParsedListing {
  switch (platform) {
    case "legistar":
      return parseLegistarEvents(body);
    case "civicclerk":
      return parseCivicClerkEvents(body, tenant);
    case "agendacenter":
      return parseAgendaCenterPage(body, tenant);
    case "escribe":
      return parseEscribeMeetings(body, tenant);
    case "municode_meetings":
      return parseMunicodeMeetings(body, tenant);
    case "iqm2":
      return parseIqm2Calendar(body, tenant);
  }
}

// ── Date sanity ─────────────────────────────────────────────────────────────────────────────

/**
 * What the load-time date check says about a meeting (counted in the `meetings_load` flow run):
 * `title_date` — the platform's date was out of range and the title's one in-range date replaced it
 * (Taunton MA's AgendaCenter file `_05092103` for "Agenda 05/09/2013"); `before_2000` /
 * `over_3_years` — out of range with no usable title date: kept as the platform lists it (an 1894
 * town meeting's minutes are real; a CivicClerk placeholder dated 2099 is the vendor's), flagged.
 */
export const MEETING_DATE_FLAGS = ["title_date", "before_2000", "over_3_years"] as const;
export type MeetingDateFlag = (typeof MEETING_DATE_FLAGS)[number];

/** Dates before this are flagged `before_2000`. */
export const EARLIEST_SANE_MEETING_DATE = "2000-01-01";
/** Dates more than this many years after the load are flagged `over_3_years`. */
export const MAX_MEETING_YEARS_AHEAD = 3;
/** Most flagged meetings a flow run lists by id (the counts cover them all). */
export const MAX_DATE_FLAG_EXAMPLES = 10;

/** The last date (YYYY-MM-DD, UTC) a meeting loaded at `now` may have without a flag. */
export function latestSaneMeetingDate(now: Date): string {
  const d = new Date(now.getTime());
  d.setUTCFullYear(d.getUTCFullYear() + MAX_MEETING_YEARS_AHEAD);
  return d.toISOString().slice(0, 10);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
// Linear patterns (no nested quantifiers) over a bounded slice of site-supplied text.
const TITLE_MDY_RE = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/g;
const TITLE_ISO_RE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const TITLE_MONTH_RE =
  /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s{1,3}(\d{1,2})(?:st|nd|rd|th)?,?\s{1,3}(\d{4})\b/gi;
const MAX_TITLE_SCAN = 500;

function pad2(n: string): string {
  return n.length === 1 ? `0${n}` : n;
}

/**
 * Every distinct calendar date a title writes out (05/09/2013, 5-9-2013, 2013-05-09,
 * "May 9, 2013", "September 16th 2026"), sorted. Month-first: these are U.S. platforms.
 */
export function titleDates(title: string | null): string[] {
  if (!title) return [];
  const text = title.slice(0, MAX_TITLE_SCAN);
  const found = new Set<string>();
  const add = (y: string, m: string, d: string) => {
    const iso = isoDate(`${y}-${pad2(m)}-${pad2(d)}`);
    if (iso) found.add(iso);
  };
  for (const m of text.matchAll(TITLE_MDY_RE)) add(m[3]!, m[1]!, m[2]!);
  for (const m of text.matchAll(TITLE_ISO_RE)) add(m[1]!, m[2]!, m[3]!);
  for (const m of text.matchAll(TITLE_MONTH_RE)) {
    add(m[3]!, String(MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1), m[2]!);
  }
  return [...found].sort();
}

/**
 * The load-time date check for one meeting. A date from 2000 through three years after `now` is
 * kept as is, even when the title names another date: titles carry other dates on purpose
 * ("Revised Agenda 11/24/2026", "Postponed until 10/27/2026", "Rescheduled from 01/27/2026"), so
 * a disagreeing title only wins when it names exactly one date, itself in range, and either the
 * platform's date is out of range or it is the title's day more than three years later (a year
 * typo, corrected the same way whenever it is re-loaded).
 */
export function checkMeetingDate(
  meeting: Pick<ParsedMeeting, "meetingDate" | "title">,
  now: Date,
): { meetingDate: string; flag: MeetingDateFlag | null } {
  const latest = latestSaneMeetingDate(now);
  const sane = (d: string) => d >= EARLIEST_SANE_MEETING_DATE && d <= latest;
  const listed = meeting.meetingDate;
  const fromTitle = titleDates(meeting.title);
  const only = fromTitle.length === 1 ? fromTitle[0]! : null;
  // The same day, more than MAX_MEETING_YEARS_AHEAD years after the title's: a year typo. Decided
  // without `now`, so a correction never undoes itself: "Agenda 01/10/2020" listed 2030-01-10 is
  // out of range in 2026 but in range from 2027-01-10, when a re-load would move it back to 2030.
  // A one-year gap is a stale title, not a typo (CivicClerk lists 2027-01-12 as
  // "Planning Commission - 1/12/2026").
  const yearTypo =
    only !== null &&
    sane(only) &&
    only.slice(4) === listed.slice(4) &&
    Number(listed.slice(0, 4)) - Number(only.slice(0, 4)) > MAX_MEETING_YEARS_AHEAD;
  if (sane(listed) && !yearTypo) return { meetingDate: listed, flag: null };
  if (only !== null && sane(only)) return { meetingDate: only, flag: "title_date" };
  return {
    meetingDate: meeting.meetingDate,
    flag: meeting.meetingDate < EARLIEST_SANE_MEETING_DATE ? "before_2000" : "over_3_years",
  };
}

// ── Placeholders ────────────────────────────────────────────────────────────────────────────

/**
 * Whole titles (trimmed, case-insensitive) that name a vendor's holding entry, not a meeting:
 * CivicClerk boards park items under "Future Agenda Items" / "Pending Agenda Items" (dated 2030,
 * 2035), "Rejected and Abandoned Items" (2036), "Dashboard Organizational Agenda -- PLANNING
 * ONLY" (2075), "BOC Agenda Items (Date to be Determined)". Anchored on purpose: "Planning
 * Commission - Cancelled - No Agenda Items" is a real (cancelled) meeting.
 */
const PLACEHOLDER_TITLE_RES = [
  /^(?:future|pending|upcoming)\s{1,3}agenda\s{1,3}items?[.:]?$/i,
  /^rejected\s{1,3}and\s{1,3}abandoned\s{1,3}items?[.:]?$/i,
];
/**
 * Title endings that mark a holding entry only when nothing is attached: not anchored at the start,
 * so a real session titled "Comprehensive Plan Committee (Planning Only)" with an agenda stays.
 */
const EMPTY_PLACEHOLDER_TITLE_RES = [
  /[-–—:(]\s{0,3}planning\s{1,3}only\)?$/i,
  /\bagenda\s{1,3}items\s{0,3}\(date\s{1,3}to\s{1,3}be\s{1,3}determined\)$/i,
];
/**
 * Public events a city posts on its meetings portal so that officials may attend: Whitewater WI
 * lists its weekly city market, a parade, open houses and ribbon cuttings under "Common Council",
 * 46 of its 250 rows on 2026-12-23. Only a title that names an event and no body or session is one:
 * "Library Board Open House Planning Meeting" stays.
 */
const EVENT_TITLE_RE =
  /\b(?:(?:city|farmers'?|holiday|night) market|parade|festival|(?:truck|music|beer) fest|rally|open house|ribbon cutting|ground ?breaking|grand (?:re-?)?opening|expo|pancake breakfast|plaque presentation|ballot name draw|round table|(?:equipment|voting|public) (?:public )?test)\b/i;
const SESSION_TITLE_RE =
  /\b(?:meeting|board|council|commission|committee|session|hearing|authority|trustees|supervisors|selectmen|aldermen|quorum)\b/i;
export function isEventTitle(title: string | null): boolean {
  const t = (title ?? "").slice(0, MAX_TITLE_SCAN);
  return EVENT_TITLE_RE.test(t) && !SESSION_TITLE_RE.test(t);
}

/**
 * CivicClerk's default event name. Most "One Time Event" rows are real meetings with agendas (316
 * of 487 on 2026-11-27), so the name alone decides nothing; with no file and a date more than
 * MAX_MEETING_YEARS_AHEAD out (2030, 2055, 2065) it is a parked entry.
 */
const VENDOR_DEFAULT_TITLE_RE = /^one\s{1,3}time\s{1,3}event$/i;
/**
 * A date this many years after the load, with no agenda, minutes or video, is a sentinel (Contra
 * Costa's Legistar 2099-09-09 / 2100-10-10 / 2199-09-09, CivicClerk's 2099-12-25), not a schedule.
 */
export const PLACEHOLDER_YEARS_AHEAD = 10;

function addYears(now: Date, years: number): string {
  const d = new Date(now.getTime());
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}

/**
 * Whether a meeting a platform lists is a vendor placeholder, not a meeting: a holding-entry title
 * (PLACEHOLDER_TITLE_RES), or — with no agenda, minutes or video — a holding-entry ending
 * (EMPTY_PLACEHOLDER_TITLE_RES), a sentinel date more than
 * PLACEHOLDER_YEARS_AHEAD out, or CivicClerk's default name more than MAX_MEETING_YEARS_AHEAD out.
 * An entry its parser calls a public event is left out too (Municode Meetings, isEventTitle).
 * A far-future row WITH a file is kept and flagged (a 2092 AgendaCenter agenda is a real meeting
 * with a mistyped date). `meetingDate` is the date after the title-date correction.
 */
export function isPlaceholderMeeting(
  meeting: Pick<
    ParsedMeeting,
    "title" | "meetingDate" | "agendaUrl" | "minutesUrl" | "videoUrl" | "event"
  >,
  now: Date,
): boolean {
  if (meeting.event) return true;
  const title = (meeting.title ?? "").slice(0, MAX_TITLE_SCAN).trim();
  if (PLACEHOLDER_TITLE_RES.some((re) => re.test(title))) return true;
  if (meeting.agendaUrl || meeting.minutesUrl || meeting.videoUrl) return false;
  if (EMPTY_PLACEHOLDER_TITLE_RES.some((re) => re.test(title))) return true;
  if (meeting.meetingDate > addYears(now, PLACEHOLDER_YEARS_AHEAD)) return true;
  return VENDOR_DEFAULT_TITLE_RE.test(title) && meeting.meetingDate > latestSaneMeetingDate(now);
}

export interface MeetingDateChecks {
  /** The meetings, with a `title_date` correction applied and placeholders left out. */
  meetings: ParsedMeeting[];
  /** Date flags of the meetings kept (a dropped placeholder is not counted here). */
  counts: Record<MeetingDateFlag, number>;
  /** The first MAX_DATE_FLAG_EXAMPLES flagged meetings: id, flag, the platform's date, the kept date. */
  examples: { vendorEventId: string; flag: MeetingDateFlag; listed: string; kept: string }[];
  /** Listed entries left out as vendor placeholders (isPlaceholderMeeting). */
  placeholders: number;
  /** Every placeholder's vendor id, so a copy stored before the check existed can be removed. */
  placeholderIds: string[];
  /** The first MAX_DATE_FLAG_EXAMPLES placeholders: id, title, the platform's date. */
  placeholderExamples: { vendorEventId: string; title: string | null; listed: string }[];
}

/**
 * The load-time pass over a parsed listing (the api and the loader's dry run both apply it):
 * checkMeetingDate on each meeting, then isPlaceholderMeeting on the result, dropping placeholders.
 */
export function checkMeetingDates(
  meetings: readonly ParsedMeeting[],
  now: Date,
): MeetingDateChecks {
  const counts = Object.fromEntries(MEETING_DATE_FLAGS.map((f) => [f, 0])) as Record<
    MeetingDateFlag,
    number
  >;
  const examples: MeetingDateChecks["examples"] = [];
  const placeholderExamples: MeetingDateChecks["placeholderExamples"] = [];
  let placeholders = 0;
  const placeholderIds: string[] = [];
  const out = meetings.flatMap((m) => {
    const { meetingDate, flag } = checkMeetingDate(m, now);
    if (isPlaceholderMeeting({ ...m, meetingDate }, now)) {
      placeholders++;
      placeholderIds.push(m.vendorEventId);
      if (placeholderExamples.length < MAX_DATE_FLAG_EXAMPLES) {
        placeholderExamples.push({
          vendorEventId: m.vendorEventId,
          title: m.title,
          listed: m.meetingDate,
        });
      }
      return [];
    }
    if (!flag) return [m];
    counts[flag]++;
    if (examples.length < MAX_DATE_FLAG_EXAMPLES) {
      examples.push({
        vendorEventId: m.vendorEventId,
        flag,
        listed: m.meetingDate,
        kept: meetingDate,
      });
    }
    return [meetingDate === m.meetingDate ? m : { ...m, meetingDate }];
  });
  return { meetings: out, counts, examples, placeholders, placeholderIds, placeholderExamples };
}

/**
 * Removes the copies of placeholders a load stored before the placeholder check existed (Contra
 * Costa's Legistar 2199-09-09 row, loaded 2026-11-26, stayed after the 2026-12-05 check because an
 * upsert never deletes). Only this source's rows, only ids the listing just classified as
 * placeholders, and only a row nothing else points at (documents, agenda items, hand checks).
 * Returns the number removed.
 */
async function removeStoredPlaceholders(
  db: D1Database,
  sourceId: number,
  vendorEventIds: readonly string[],
): Promise<number> {
  let removed = 0;
  for (let i = 0; i < vendorEventIds.length; i += 90) {
    const chunk = vendorEventIds.slice(i, i + 90);
    const guard = `meeting_source_id = ? AND vendor_event_id IN (${chunk.map(() => "?").join(",")})
           AND NOT EXISTS (SELECT 1 FROM meeting_documents x WHERE x.meeting_id = meetings.id)
           AND NOT EXISTS (SELECT 1 FROM meeting_checks x WHERE x.meeting_id = meetings.id)
           AND NOT EXISTS (SELECT 1 FROM agenda_items x WHERE x.meeting_id = meetings.id)`;
    // The details row is only the loader's own bookkeeping (type, last seen), so it goes first.
    await db
      .prepare(
        `DELETE FROM meeting_details WHERE meeting_id IN (SELECT id FROM meetings WHERE ${guard})`,
      )
      .bind(sourceId, ...chunk)
      .run();
    const res = await db
      .prepare(`DELETE FROM meetings WHERE ${guard}`)
      .bind(sourceId, ...chunk)
      .run();
    removed += res.meta?.changes ?? 0;
  }
  return removed;
}

/**
 * Hides the stored copies removeStoredPlaceholders must keep because documents, agenda items or
 * checks point at them: `withdrawn_at`, with the listing that classified them as evidence. A later
 * load that takes the entry for a meeting again restores it, like any meeting listed again.
 */
async function withdrawStoredPlaceholders(
  db: D1Database,
  sourceId: number,
  vendorEventIds: readonly string[],
  snapshotId: number,
  at: string,
): Promise<number> {
  let withdrawn = 0;
  for (let i = 0; i < vendorEventIds.length; i += 90) {
    const chunk = vendorEventIds.slice(i, i + 90);
    const res = await db
      .prepare(
        `UPDATE meeting_details SET withdrawn_at = ?, withdrawn_snapshot_id = ?, updated_at = ?
         WHERE withdrawn_at IS NULL AND meeting_id IN (
           SELECT id FROM meetings WHERE meeting_source_id = ?
             AND vendor_event_id IN (${chunk.map(() => "?").join(",")}))`,
      )
      .bind(at, snapshotId, at, sourceId, ...chunk)
      .run();
    withdrawn += res.meta?.changes ?? 0;
  }
  return withdrawn;
}

// ── D1: sources ─────────────────────────────────────────────────────────────────────────────

/** A location whose portal the evidence gives to another government (meeting-ownership.ts). */
export interface MeetingSourceHold {
  governmentId: string;
  locationId: number;
  platform: MeetingPlatform;
  tenant: string;
  reason: MeetingHoldReason;
  /** The government the portal looks to be. Null for `tenant_state`: the tenant says which state, not which government. */
  otherGovernmentId: string | null;
}

export interface MeetingSourceRefresh {
  scanned: number;
  /** Sources added, or moved to the government's current website (layer 1 changed it). */
  changed: number;
  /** Locations whose URL names no tenant we can read (a city page that embeds the vendor). */
  noTenant: number;
  /** Locations on a platform whose hand check has not passed (UNCHECKED_MEETING_PLATFORMS): no source. */
  unchecked: number;
  /** AgendaCenter locations on another host than the government's own website. */
  offSite: number;
  /** Locations whose tenant other governments' locations name too (recorded, never loaded). */
  shared: number;
  /** Sole claimants recorded `shared` because the portal is another government's (`holds`). */
  held: number;
  holds: MeetingSourceHold[];
  /** Cursor for the next call: the last essential_locations.id read, or null when done. */
  nextAfterId: number | null;
}

/** An ISO timestamp `since` may name (what Date#toISOString writes, or a bare date). */
const SINCE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z?)?$/;

/** True when `s` is a timestamp refreshMeetingSources accepts as `since`. */
export function isRefreshSince(s: unknown): s is string {
  return typeof s === "string" && SINCE_RE.test(s);
}

function tenantKey(platform: MeetingPlatform, tenant: string): string {
  return `${platform}|${platform === "agendacenter" ? bareHost(tenant) : tenant}`;
}

const CURRENT_MEETINGS_LOCATIONS = `
  FROM essential_locations el
  JOIN government_websites gw
    ON gw.government_id = el.government_id AND gw.status = 'found'
   AND gw.candidate_id = el.website_candidate_id
  WHERE el.category = 'meetings' AND el.verdict = 'confirmed'`;

/**
 * An upsert moves a source to the incoming location when layer 1 changed the website, or when the
 * location it recorded is no longer confirmed (another confirmed location still names the tenant).
 */
const REPOINT = `(website_candidate_id IS NOT excluded.website_candidate_id
  OR NOT EXISTS (SELECT 1 FROM essential_locations x
                 WHERE x.id = meeting_sources.essential_location_id AND x.verdict = 'confirmed'))`;

/**
 * The locations, of governments that alone claim their tenant, whose portal is another
 * government's (meeting-ownership.ts):
 *   subpage_of_other  AgendaCenter: the claimant's website is a page on a host whose homepage is
 *                     another government's website. A path alone is not enough: some governments
 *                     own a site whose homepage has one (lampasas.org/1/Home).
 *   tenant_other      Legistar, CivicClerk, eScribe: the tenant is another government's name in
 *                     the claimant's state and not the claimant's.
 *   tenant_state      Municode Meetings: the tenant ends in another state than the claimant's.
 * Reads only the hosts and states a location puts in doubt, which is few of them.
 */
async function heldLocations(
  db: D1Database,
  locations: {
    governmentId: string;
    locationId: number;
    platform: MeetingPlatform;
    tenant: string;
    websiteUrl: string | null;
  }[],
): Promise<MeetingSourceHold[]> {
  const holds: MeetingSourceHold[] = [];
  const hold = (l: (typeof locations)[number], reason: MeetingHoldReason, other: string | null) =>
    holds.push({
      governmentId: l.governmentId,
      locationId: l.locationId,
      platform: l.platform,
      tenant: l.tenant,
      reason,
      otherGovernmentId: other,
    });

  const subpages = locations.filter(
    (l) => l.platform === "agendacenter" && l.websiteUrl !== null && !isHomePage(l.websiteUrl),
  );
  const hosts = [...new Set(subpages.map((l) => bareHost(l.tenant)!))];
  const ownerOf = new Map<string, string>();
  for (let i = 0; i < hosts.length; i += 40) {
    const needles = hosts.slice(i, i + 40).flatMap((h) => [`//${h}`, `//www.${h}`]);
    const { results } = await db
      .prepare(
        `SELECT gw.government_id, gw.website_url FROM government_websites gw
         JOIN governments g ON g.id = gw.government_id AND g.is_active = 1
         WHERE gw.status = 'found'
           AND (${needles.map(() => "instr(lower(gw.website_url), ?) > 0").join(" OR ")})
         ORDER BY gw.government_id`,
      )
      .bind(...needles)
      .all<{ government_id: string; website_url: string }>();
    for (const r of results) {
      const h = bareHost(r.website_url);
      if (h !== null && !ownerOf.has(h) && isHomePage(r.website_url))
        ownerOf.set(h, r.government_id);
    }
  }
  for (const l of subpages) {
    // Never the claimant itself: its own website is a page there, not the homepage.
    const owner = ownerOf.get(bareHost(l.tenant)!);
    if (owner !== undefined) hold(l, "subpage_of_other", owner);
  }

  const vendor = locations.filter((l) => l.platform !== "agendacenter");
  const govs = new Map<string, GovName & { state: string }>();
  const ids = [...new Set(vendor.map((l) => l.governmentId))];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT id, name, gov_type AS govType, state FROM governments
         WHERE id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(...chunk)
      .all<GovName & { state: string }>();
    for (const g of results) govs.set(g.id, g);
  }
  const states = new Map<string, GovName[]>();
  for (const l of vendor) {
    const g = govs.get(l.governmentId);
    if (!g) continue;
    if (l.platform === "municode_meetings" && tenantOfOtherState(l.tenant, g.state)) {
      hold(l, "tenant_state", null);
      continue;
    }
    if (tenantSpells(l.tenant, g.state, g)) continue;
    let all = states.get(g.state);
    if (!all) {
      const { results } = await db
        .prepare(
          `SELECT id, name, gov_type AS govType FROM governments
           WHERE state = ? AND is_active = 1 ORDER BY id`,
        )
        .bind(g.state)
        .all<GovName>();
      states.set(g.state, (all = results));
    }
    const other = tenantOfOther(l.tenant, g.state, g, all);
    if (other) hold(l, "tenant_other", other.id);
  }
  return holds;
}

/**
 * The tenant each government's AgendaCenter site is already recorded under, by
 * `government|tenantKey`: www.x.gov and x.gov are one site, so a location that spells the host the
 * other way updates that row instead of adding a second source with the same meetings. The oldest
 * row wins (three sites were loaded under both before this); else the first location's spelling.
 */
async function agendaCenterSpellings(
  db: D1Database,
  wanted: readonly { row: { government_id: string }; platform: MeetingPlatform; tenant: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const sites = wanted.filter((w) => w.platform === "agendacenter");
  const keep = (governmentId: string, tenant: string) => {
    const key = `${governmentId}|${tenantKey("agendacenter", tenant)}`;
    if (!out.has(key)) out.set(key, tenant);
  };
  const ids = [...new Set(sites.map((w) => w.row.government_id))];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT government_id, tenant FROM meeting_sources
         WHERE platform = 'agendacenter' AND government_id IN (${chunk.map(() => "?").join(",")})
         ORDER BY id`,
      )
      .bind(...chunk)
      .all<{ government_id: string; tenant: string }>();
    for (const r of results) keep(r.government_id, r.tenant);
  }
  for (const w of sites) keep(w.row.government_id, w.tenant);
  return out;
}

/**
 * A government's AgendaCenter moved with its website (website-moves.ts): the source on the old
 * domain takes the new one, so its meetings stay the same rows. A second source would list every
 * meeting twice. Only for a source whose host the log says the website moved from, and only while
 * the government has no source on the new host. A new portal that is not `clear` (shared, or held as
 * another government's) moves nothing, or the meetings already published would be hidden with it:
 * its location is `waiting`, and gets no source of its own either.
 */
async function moveAgendaCenters(
  db: D1Database,
  wanted: readonly {
    row: { id: number; government_id: string; website_candidate_id: number; url: string };
    platform: MeetingPlatform;
    tenant: string;
  }[],
  clear: (locationId: number) => boolean,
  at: string,
): Promise<{ moved: number; waiting: Set<number> }> {
  const sites = wanted.filter((w) => w.platform === "agendacenter");
  const ids = [...new Set(sites.map((w) => w.row.government_id))];
  const moves = new Map<string, Set<string>>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT subject_id, json_extract(detail, '$.from') AS host FROM flow_runs
         WHERE flow = '${MOVED_FLOW}' AND subject_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(...chunk)
      .all<{ subject_id: string; host: string }>();
    for (const r of results)
      moves.set(r.subject_id, (moves.get(r.subject_id) ?? new Set()).add(r.host));
  }
  let moved = 0;
  const waiting = new Set<number>();
  for (const w of sites) {
    const from = moves.get(w.row.government_id);
    if (!from) continue;
    const { results: sources } = await db
      .prepare(
        `SELECT id, tenant, status FROM meeting_sources
         WHERE government_id = ? AND platform = 'agendacenter' ORDER BY id`,
      )
      .bind(w.row.government_id)
      .all<{ id: number; tenant: string; status: string }>();
    if (sources.some((s) => bareHost(s.tenant) === bareHost(w.tenant))) continue;
    const old = sources.find((s) => s.status !== "shared" && from.has(bareHost(s.tenant) ?? ""));
    if (!old) continue;
    if (!clear(w.row.id)) {
      waiting.add(w.row.id);
      continue;
    }
    await db.batch([
      db
        .prepare(
          `UPDATE meeting_sources SET tenant = ?, portal_url = ?, essential_location_id = ?,
                  website_candidate_id = ?, status = 'active', last_outcome = NULL
           WHERE id = ? AND tenant = ?`,
        )
        .bind(w.tenant, w.row.url, w.row.id, w.row.website_candidate_id, old.id, old.tenant),
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, detail, ran_at)
           VALUES (?, ?, 'moved', ?, ?)`,
        )
        .bind(
          SOURCE_MOVED_FLOW,
          `meeting_source:${old.id}`,
          JSON.stringify({ from: old.tenant, to: w.tenant, location_id: w.row.id }),
          at,
        ),
    ]);
    moved++;
  }
  return { moved, waiting };
}

/** The addresses an AgendaCenter source had before it moved, its present one left out. */
async function formerTenants(db: D1Database, source: SourceRecord): Promise<string[]> {
  if (source.platform !== "agendacenter") return [];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT json_extract(detail, '$.from') AS tenant FROM flow_runs
       WHERE flow = '${SOURCE_MOVED_FLOW}' AND subject_id = ?`,
    )
    .bind(`meeting_source:${source.id}`)
    .all<{ tenant: string }>();
  return results.map((r) => r.tenant).filter((t) => t !== source.tenant);
}

/** How far a site may have moved a meeting's date for its two rows to be flagged as one meeting. */
const MAYBE_TWICE_MS = 60 * 86_400_000;

/** The number a listing gives a meeting, without the host meetingsAfterMove may have added. */
export const listedEventId = (vendorEventId: string): string =>
  vendorEventId.replace(/^(\d+)@.*$/, "$1");

/**
 * The meetings an AgendaCenter lists after it moved (`former` addresses), each under the id its row
 * has. A site that numbers its agendas anew gives an old meeting's number to another one: when the
 * dates differ and the stored row was never listed at the present address, the listed meeting gets
 * `<number>@<host>` instead, on this load and every later one, so the old row keeps its meeting,
 * documents and items. A site that kept its numbers lists the same dates, and nothing changes. (A
 * meeting whose date the site changed between our last load and the move becomes a second row: the
 * listing does not tell the two apart. `maybeTwice` names the ones that look like it, once, when the
 * second row is added.)
 */
async function meetingsAfterMove(
  db: D1Database,
  source: SourceRecord,
  former: readonly string[],
  meetings: ParsedMeeting[],
): Promise<{ meetings: ParsedMeeting[]; renumbered: number; maybeTwice: string[] }> {
  if (former.length === 0) return { meetings, renumbered: 0, maybeTwice: [] };
  const keysOf = (id: string) => [
    id,
    ...[source.tenant, ...former].map((t) => `${id}@${bareHost(t)}`),
  ];
  interface Stored {
    vendor_event_id: string;
    body: string | null;
    title: string | null;
    meeting_date: string;
    agenda_url: string | null;
    minutes_url: string | null;
  }
  const { results } = await db
    .prepare(
      `SELECT vendor_event_id, body, title, meeting_date, agenda_url, minutes_url FROM meetings
       WHERE meeting_source_id = ? AND vendor_event_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(source.id, JSON.stringify(meetings.flatMap((m) => keysOf(m.vendorEventId))))
    .all<Stored>();
  const stored = new Map(results.map((r) => [r.vendor_event_id, r]));
  // The load may have corrected the date a link gives (checkMeetingDate), so both count.
  const datesOf = (date: string, ...urls: (string | null)[]) => [
    date,
    ...urls.flatMap((u) => {
      const d = /\/_(\d{2})(\d{2})(\d{4})-\d+/.exec(u ?? "");
      return d ? [`${d[3]}-${d[1]}-${d[2]}`] : [];
    }),
  ];
  let renumbered = 0;
  const maybeTwice: string[] = [];
  const out = meetings.map((m) => {
    const [plain, own] = keysOf(m.vendorEventId) as [string, string];
    const dates = datesOf(m.meetingDate, m.agendaUrl, m.minutesUrl);
    const listedBefore = (key: string) => {
      const r = stored.get(key);
      return (
        r && datesOf(r.meeting_date, r.agenda_url, r.minutes_url).some((d) => dates.includes(d))
      );
    };
    const old = stored.get(plain);
    const here =
      old && bareHost(old.agenda_url ?? old.minutes_url ?? "") === bareHost(source.tenant);
    const key = stored.has(own)
      ? own
      : (keysOf(plain).find(listedBefore) ?? (!old || here ? plain : own));
    if (key === plain) return m;
    renumbered++;
    // New beside an old one with its number, board, title and nearly its date: the same, perhaps.
    if (
      old &&
      key === own &&
      !stored.has(own) &&
      old.body === m.body &&
      old.title === m.title &&
      Math.abs(Date.parse(old.meeting_date) - Date.parse(m.meetingDate)) <= MAYBE_TWICE_MS
    )
      maybeTwice.push(`source ${source.id}: ${old.meeting_date} and ${m.meetingDate}`);
    return { ...m, vendorEventId: key };
  });
  return { meetings: out, renumbered, maybeTwice };
}

/**
 * Turns meetings locations (layer 2) into meeting sources: every CONFIRMED location on the website
 * layer 1 currently stands behind, whose URL is a supported platform. AgendaCenter must be on the
 * government's own site (a county's AgendaCenter its towns link to lists the county's boards). A
 * tenant that more than one government's locations name is recorded `shared` and never loaded:
 * nothing tells whose meetings its listing holds. So is a sole claimant's when the portal looks to be
 * another government's (heldLocations): judged afresh on every pass that reads the location, so the
 * hold lasts while the evidence does and ends with it. Resumable by `afterId`; re-running changes
 * nothing, except to move a source to the government's current website and location.
 *
 * `since` (ISO time) reads only the locations confirmed at or after it: what one discovery chunk
 * verified, in place of every confirmed location (~18k, a D1 load the essentials cron shares). A
 * tenant one of them makes shared is marked shared on every claimant's source, as a full pass
 * would. Only a full pass moves sources whose own location was rejected or whose website changed.
 */
export async function refreshMeetingSources(
  db: D1Database,
  opts: {
    afterId?: number;
    limit?: number;
    since?: string;
    now?: Date;
    /** UNCHECKED_MEETING_PLATFORMS, for a test of a platform still on it. */
    unchecked?: readonly MeetingPlatform[];
  } = {},
): Promise<MeetingSourceRefresh> {
  const limit = Math.min(Math.max(opts.limit ?? MEETING_REFRESH_PAGE, 1), MEETING_REFRESH_PAGE);
  if (opts.since !== undefined && !isRefreshSince(opts.since))
    throw new Error(`since must be an ISO timestamp, not ${JSON.stringify(opts.since)}`);
  const since = opts.since ?? null;
  const { results } = await db
    .prepare(
      `SELECT el.id, el.government_id, el.website_candidate_id, el.url, gw.website_url
       ${CURRENT_MEETINGS_LOCATIONS} AND el.id > ?
       ${since === null ? "" : "AND el.verified_at >= ?"}
       ORDER BY el.id LIMIT ?`,
    )
    .bind(...(since === null ? [opts.afterId ?? 0, limit] : [opts.afterId ?? 0, since, limit]))
    .all<{
      id: number;
      government_id: string;
      website_candidate_id: number;
      url: string;
      website_url: string | null;
    }>();
  const at = (opts.now ?? new Date()).toISOString();
  let noTenant = 0;
  let unchecked = 0;
  let offSite = 0;
  const wanted: {
    row: (typeof results)[number];
    platform: MeetingPlatform;
    tenant: string;
    host: string;
  }[] = [];
  for (const r of results) {
    const t = meetingTenant(r.url);
    if (!t) {
      noTenant++;
      continue;
    }
    if ((opts.unchecked ?? UNCHECKED_MEETING_PLATFORMS).includes(t.platform)) {
      unchecked++;
      continue;
    }
    if (t.platform === "agendacenter" && bareHost(t.tenant) !== bareHost(r.website_url ?? "")) {
      offSite++;
      continue;
    }
    wanted.push({ row: r, ...t, host: new URL(r.url).hostname.toLowerCase() });
  }

  // Which governments name each tenant, across every current confirmed location (not this page),
  // with the same rules as above: a town's off-site link into its county's AgendaCenter is no
  // claim on it. Every host spelling of a tenant counts (x.legistar.com / x.legistar1.com,
  // x.portal / x.api.civicclerk.com, www / bare AgendaCenter host).
  const claimants = new Map<string, Set<string>>();
  // With `since`, the other claimants' locations, so a tenant newly shared is marked on them too.
  const claimantRows = new Map<string, (typeof results)[number][]>();
  // One scan of the locations that can name a platform at all, matched here: asking for this page's
  // tenants by name read every confirmed meetings location once or twice a page.
  if (wanted.length > 0) {
    const { results: others } = await db
      .prepare(
        `SELECT el.id, el.government_id, el.website_candidate_id, el.url, gw.website_url
           ${CURRENT_MEETINGS_LOCATIONS}
           AND (${Object.values(PLATFORM_URL_MARKER)
             .map((m) => `instr(lower(el.url), '${m}') > 0`)
             .join(" OR ")})
         ORDER BY el.id`,
      )
      .all<(typeof results)[number]>();
    for (const o of others) {
      const t = meetingTenant(o.url);
      if (!t) continue;
      if (t.platform === "agendacenter" && bareHost(t.tenant) !== bareHost(o.website_url ?? "")) {
        continue;
      }
      const key = tenantKey(t.platform, t.tenant);
      if (!claimants.has(key)) claimants.set(key, new Set());
      claimants.get(key)!.add(o.government_id);
      if (since !== null) {
        if (!claimantRows.has(key)) claimantRows.set(key, []);
        claimantRows.get(key)!.push(o);
      }
    }
  }
  if (since !== null) {
    // Each newly shared tenant's other claimants join this page's upserts (as shared).
    const seen = new Set(wanted.map((w) => w.row.id));
    for (const w of [...wanted]) {
      const key = tenantKey(w.platform, w.tenant);
      if ((claimants.get(key)?.size ?? 1) < 2) continue;
      for (const o of claimantRows.get(key) ?? []) {
        if (seen.has(o.id)) continue;
        seen.add(o.id);
        const t = meetingTenant(o.url)!;
        wanted.push({ row: o, ...t, host: new URL(o.url).hostname.toLowerCase() });
      }
    }
  }

  const claimedByOthers = (w: (typeof wanted)[number]) =>
    (claimants.get(tenantKey(w.platform, w.tenant))?.size ?? 1) > 1;
  const holds = await heldLocations(
    db,
    wanted
      .filter((w) => !claimedByOthers(w))
      .map((w) => ({
        governmentId: w.row.government_id,
        locationId: w.row.id,
        platform: w.platform,
        tenant: w.tenant,
        websiteUrl: w.row.website_url,
      })),
  );
  const held = new Set(holds.map((h) => h.locationId));
  const byOthers = new Set(wanted.filter(claimedByOthers).map((w) => w.row.id));
  const centers = await moveAgendaCenters(
    db,
    wanted,
    (id) => !byOthers.has(id) && !held.has(id),
    at,
  );
  const spelling = await agendaCenterSpellings(db, wanted);

  let shared = 0;
  const statements: D1PreparedStatement[] = [];
  for (const w of wanted) {
    const others = byOthers.has(w.row.id);
    if (others) shared++;
    if (centers.waiting.has(w.row.id)) continue;
    const isShared = others || held.has(w.row.id);
    const r = w.row;
    statements.push(
      db
        .prepare(
          `INSERT INTO meeting_sources (government_id, website_candidate_id, essential_location_id,
                                        platform, tenant, portal_url, status, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT (government_id, platform, tenant) DO UPDATE SET
             essential_location_id = CASE WHEN ${REPOINT} THEN excluded.essential_location_id
                                          ELSE essential_location_id END,
             portal_url = CASE WHEN ${REPOINT} THEN excluded.portal_url ELSE portal_url END,
             website_candidate_id = excluded.website_candidate_id,
             status = CASE WHEN excluded.status = 'shared' THEN 'shared'
                           WHEN status = 'shared' THEN 'active' ELSE status END
           WHERE ${REPOINT} OR (status = 'shared') <> (excluded.status = 'shared')`,
        )
        .bind(
          r.government_id,
          r.website_candidate_id,
          r.id,
          w.platform,
          spelling.get(`${r.government_id}|${tenantKey(w.platform, w.tenant)}`) ?? w.tenant,
          r.url,
          isShared ? "shared" : "active",
          at,
        ),
    );
  }
  let changed = centers.moved;
  for (let i = 0; i < statements.length; i += 50) {
    const out = (await db.batch(statements.slice(i, i + 50))) as {
      meta?: { changes?: number };
    }[];
    for (const o of out) changed += o.meta?.changes ?? 0;
  }
  return {
    scanned: results.length,
    changed,
    noTenant,
    unchecked,
    offSite,
    shared,
    held: holds.length,
    holds,
    nextAfterId: results.length === limit ? results[results.length - 1]!.id : null,
  };
}

export interface MeetingSourceRow {
  id: number;
  government_id: string;
  platform: MeetingPlatform;
  tenant: string;
  portal_url: string;
  status: MeetingSourceStatus;
  last_fetched_at: string | null;
  /** The government's USPS state. */
  state: string;
}

/** A USPS state code as `governments.state` holds it ("CO"). */
export function isStateCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value);
}

/**
 * Sources to load, least recently fetched first (never-fetched first): not shared, on the website
 * layer 1 still stands behind, from a location layer 2 still confirms (a location rejected later
 * stops its source). `state` narrows to one state's governments; `offset` pages past
 * MAX_MEETING_SOURCES_PAGE. The order moves as sources are loaded, so read every page before
 * loading any (scripts/meetings-load.mjs does).
 */
export async function listMeetingSources(
  db: D1Database,
  opts: {
    platform?: MeetingPlatform | null;
    state?: string | null;
    limit?: number;
    offset?: number;
    now?: Date;
  } = {},
): Promise<MeetingSourceRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), MAX_MEETING_SOURCES_PAGE);
  const offset = Math.max(Math.trunc(opts.offset ?? 0), 0);
  const { results } = await db
    .prepare(
      `SELECT ms.id, ms.government_id, ms.platform, ms.tenant, ms.portal_url, ms.status,
              ms.last_fetched_at, g.state
       FROM meeting_sources ms
       JOIN governments g ON g.id = ms.government_id
       JOIN government_websites gw
         ON gw.government_id = ms.government_id AND gw.status = 'found'
        AND gw.candidate_id = ms.website_candidate_id
       JOIN essential_locations el
         ON el.id = ms.essential_location_id AND el.verdict = 'confirmed'
       WHERE ms.status <> 'shared' AND (?1 IS NULL OR ms.platform = ?1)
         AND (?2 IS NULL OR g.state = ?2)
         AND ${clientOpenSql("ms", opts.now ?? new Date())}
       ORDER BY COALESCE(ms.last_fetched_at, ''), ms.id
       LIMIT ?3 OFFSET ?4`,
    )
    .bind(opts.platform ?? null, opts.state ?? null, limit, offset)
    .all<MeetingSourceRow>();
  return results;
}

// ── D1: loading a response ──────────────────────────────────────────────────────────────────

export interface MeetingResponseInput {
  meetingSourceId: number;
  /** The URL the response came from (checked against the source's tenant). */
  url: string;
  contentType: string;
  body: string;
}

export interface MeetingFailureInput {
  meetingSourceId: number;
  url: string;
  /** Short reason: http_404, robots, timeout, wall, ... */
  reason: string;
}

export interface MeetingLoadResult {
  outcome: MeetingLoadOutcome;
  snapshotId: number | null;
  duplicate: boolean;
  inserted: number;
  updated: number;
  unchanged: number;
  skipped: number;
  nextUrl: string | null;
  /** The listing named a next page that was refused (ParsedListing.nextRefused): not whole. */
  nextRefused: boolean;
  /** Meetings the load-time date check flagged, by flag (checkMeetingDate). */
  dateFlags: Record<MeetingDateFlag, number>;
  /** Listed entries left out as vendor placeholders (isPlaceholderMeeting). */
  placeholders: number;
  /** Every id this page lists, placeholders included: the sweep needs those of all pages. */
  listedIds: string[];
  /** meeting_documents rows added or changed by this response. */
  documents: number;
  /** Listed meetings whose number another stored meeting has (meetingsAfterMove). */
  renumbered?: number;
  /** Of those, new rows that look like the old meeting with its date changed. */
  maybeTwice?: string[];
  /**
   * The api's clock when it took this response: every meeting it listed has
   * meeting_details.last_seen_at at or after it. The loader passes its first page's value to
   * recordMeetingListingComplete.
   */
  loadedAt: string;
  error?: string;
}

export class MeetingInputError extends Error {}

interface SourceRecord {
  id: number;
  government_id: string;
  platform: string;
  tenant: string;
}

async function loadSource(
  db: D1Database,
  id: number,
): Promise<SourceRecord & { platform: MeetingPlatform }> {
  const src = await db
    .prepare(`SELECT id, government_id, platform, tenant, status FROM meeting_sources WHERE id = ?`)
    .bind(id)
    .first<SourceRecord & { status: string }>();
  if (!src) throw new MeetingInputError(`unknown meeting_source_id ${id}`);
  if (src.status === "shared") {
    throw new MeetingInputError(
      `meeting source ${id} is shared by several governments, or held as another's`,
    );
  }
  if (!isMeetingPlatform(src.platform)) {
    throw new MeetingInputError(`meeting source ${id} has unsupported platform ${src.platform}`);
  }
  return src as SourceRecord & { platform: MeetingPlatform };
}

async function markSource(
  db: D1Database,
  id: number,
  outcome: MeetingLoadOutcome,
  at: string,
): Promise<void> {
  const status: MeetingSourceStatus = outcome === "loaded" ? "active" : "failing";
  await db
    .prepare(
      // A refresh may have marked the source shared meanwhile: that status wins.
      `UPDATE meeting_sources SET status = CASE WHEN status = 'shared' THEN status ELSE ? END,
              last_outcome = ?, last_fetched_at = ?
       WHERE id = ?`,
    )
    .bind(status, outcome, at, id)
    .run();
}

function safeName(text: string): string {
  return text
    .replace(/^https?:\/\//, "")
    .replace(/[^a-zA-Z0-9.-]+/g, "_")
    .slice(0, 80);
}

/**
 * One raw listing response from the loader: stored raw (R2 + source_snapshots, source
 * `meetings_<platform>`), then parsed and upserted. A row whose values did not change keeps the
 * snapshot it was first read from; a changed row moves to this one.
 */
export async function recordMeetingSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  input: MeetingResponseInput,
  now: Date = new Date(),
): Promise<MeetingLoadResult> {
  const src = await loadSource(db, input.meetingSourceId);
  if (!urlMatchesTenant(src.platform, src.tenant, input.url)) {
    throw new MeetingInputError(`url is not ${src.platform} tenant ${src.tenant}: ${input.url}`);
  }
  const data = new TextEncoder().encode(input.body);
  if (data.byteLength > MAX_MEETING_RESPONSE_BYTES) {
    throw new MeetingInputError(`response over ${MAX_MEETING_RESPONSE_BYTES} bytes`);
  }
  const at = now.toISOString();
  const ext = meetingListingFormat(src.platform);
  const snap = await storeUploadedSnapshot(
    db,
    bucket,
    {
      source: `meetings_${src.platform}`,
      sourceUrl: input.url,
      filename: `${safeName(src.tenant)}-${at.slice(11, 19).replace(/:/g, "")}.${ext}`,
      contentType: input.contentType || "application/octet-stream",
    },
    data.buffer as ArrayBuffer,
    now,
  );
  const subjectId = `meeting_source:${src.id}`;

  let parsed: ParsedListing;
  try {
    parsed = parseMeetingListing(src.platform, src.tenant, input.body);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await recordFlowRun(db, {
      flow: MEETINGS_LOAD_FLOW,
      subjectId,
      status: "parse_failed",
      failureReason: error.slice(0, 200),
      detail: { snapshotId: snap.snapshotId, url: input.url },
    });
    await markSource(db, src.id, "parse_failed", at);
    return {
      outcome: "parse_failed",
      snapshotId: snap.snapshotId,
      duplicate: snap.duplicate,
      inserted: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      nextUrl: null,
      nextRefused: false,
      dateFlags: checkMeetingDates([], now).counts,
      placeholders: 0,
      listedIds: [],
      documents: 0,
      loadedAt: at,
      error,
    };
  }

  // Before anything goes by the ids: a placeholder's stored copy is removed by its id too.
  const former = await formerTenants(db, src);
  const {
    meetings: listed,
    renumbered,
    maybeTwice,
  } = await meetingsAfterMove(db, src, former, parsed.meetings);
  const dates = checkMeetingDates(listed, now);
  const meetings = dates.meetings;
  const ids = meetings.map((m) => m.vendorEventId);
  const existing = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT vendor_event_id FROM meetings
         WHERE meeting_source_id = ? AND vendor_event_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(src.id, ...chunk)
      .all<{ vendor_event_id: string }>();
    for (const r of results) existing.add(r.vendor_event_id);
  }

  const upserts = meetings.map((m) =>
    db
      .prepare(
        `INSERT INTO meetings (meeting_source_id, government_id, platform, vendor_event_id, body,
                               title, meeting_date, meeting_time, cancelled, agenda_url,
                               minutes_url, video_url, detail_url, vendor_last_modified,
                               snapshot_id, first_seen_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)
         ON CONFLICT (meeting_source_id, vendor_event_id) DO UPDATE SET
           body = excluded.body, title = excluded.title, meeting_date = excluded.meeting_date,
           meeting_time = excluded.meeting_time, cancelled = excluded.cancelled,
           agenda_url = excluded.agenda_url, minutes_url = excluded.minutes_url,
           video_url = excluded.video_url, detail_url = excluded.detail_url,
           vendor_last_modified = excluded.vendor_last_modified,
           snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at
         WHERE body IS NOT excluded.body OR title IS NOT excluded.title
            OR meeting_date IS NOT excluded.meeting_date
            OR meeting_time IS NOT excluded.meeting_time OR cancelled IS NOT excluded.cancelled
            OR agenda_url IS NOT excluded.agenda_url OR minutes_url IS NOT excluded.minutes_url
            OR video_url IS NOT excluded.video_url OR detail_url IS NOT excluded.detail_url
            OR vendor_last_modified IS NOT excluded.vendor_last_modified`,
      )
      .bind(
        src.id,
        src.government_id,
        src.platform,
        m.vendorEventId,
        m.body,
        m.title,
        m.meetingDate,
        m.meetingTime,
        m.cancelled ? 1 : 0,
        m.agendaUrl,
        m.minutesUrl,
        m.videoUrl,
        m.detailUrl,
        m.vendorLastModified,
        snap.snapshotId,
        at,
      ),
  );
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  for (let i = 0; i < upserts.length; i += 50) {
    const out = (await db.batch(upserts.slice(i, i + 50))) as { meta?: { changes?: number } }[];
    out.forEach((o, j) => {
      const id = meetings[i + j]!.vendorEventId;
      const changed = (o.meta?.changes ?? 0) > 0;
      if (!existing.has(id)) {
        if (changed) inserted++;
        existing.add(id); // a repeated id in one response counts once
      } else if (changed) updated++;
      else unchanged++;
    });
  }

  const documents = await writeMeetingDepth(db, src, former, meetings, snap.snapshotId, at);
  const placeholdersRemoved = await removeStoredPlaceholders(db, src.id, dates.placeholderIds);
  const placeholdersWithdrawn = await withdrawStoredPlaceholders(
    db,
    src.id,
    dates.placeholderIds,
    snap.snapshotId,
    at,
  );

  await recordFlowRun(db, {
    flow: MEETINGS_LOAD_FLOW,
    subjectId,
    status: "loaded",
    detail: {
      snapshotId: snap.snapshotId,
      duplicate: snap.duplicate,
      meetings: meetings.length,
      inserted,
      updated,
      documents,
      skipped: parsed.skipped,
      ...(renumbered > 0 ? { renumbered } : {}),
      ...(maybeTwice.length > 0 ? { maybeTwice } : {}),
      ...(dates.examples.length > 0
        ? { dateFlags: dates.counts, dateFlagged: dates.examples }
        : {}),
      ...(dates.placeholders > 0
        ? {
            placeholders: dates.placeholders,
            placeholdersRemoved,
            placeholdersWithdrawn,
            placeholderExamples: dates.placeholderExamples,
          }
        : {}),
    },
  });
  await markSource(db, src.id, "loaded", at);
  return {
    outcome: "loaded",
    snapshotId: snap.snapshotId,
    duplicate: snap.duplicate,
    inserted,
    updated,
    unchanged,
    skipped: parsed.skipped,
    nextUrl: parsed.nextUrl,
    nextRefused: parsed.nextRefused === true,
    dateFlags: dates.counts,
    placeholders: dates.placeholders,
    listedIds: [...new Set(listed.map((m) => m.vendorEventId))],
    documents,
    ...(renumbered > 0 ? { renumbered } : {}),
    ...(maybeTwice.length > 0 ? { maybeTwice } : {}),
    loadedAt: at,
  };
}

/** Bound parameters per statement (D1 allows 100). */
const MAX_BOUND_PARAMS = 96;

/** Runs multi-row statements in batches of 50; returns the rows they changed. */
async function runBatched(db: D1Database, statements: D1PreparedStatement[]): Promise<number> {
  let changed = 0;
  for (let i = 0; i < statements.length; i += 50) {
    const out = (await db.batch(statements.slice(i, i + 50))) as { meta?: { changes?: number } }[];
    for (const o of out) changed += o.meta?.changes ?? 0;
  }
  return changed;
}

/** One multi-row INSERT per chunk of rows, each chunk within MAX_BOUND_PARAMS. */
function multiRow(
  db: D1Database,
  rows: unknown[][],
  sql: (values: string) => string,
): D1PreparedStatement[] {
  if (rows.length === 0) return [];
  const width = rows[0]!.length;
  const per = Math.floor(MAX_BOUND_PARAMS / width);
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const values = chunk.map(() => `(${Array(width).fill("?").join(", ")})`).join(", ");
    out.push(db.prepare(sql(values)).bind(...chunk.flat()));
  }
  return out;
}

/**
 * Migration 0021's per-meeting writes for one response: a meeting_details row per listed meeting
 * (type, location; a meeting listed again is no longer withdrawn). A row that says the same is not
 * written, so last_seen_at is when the row was last written, not when the meeting was last listed
 * (that is MEETINGS_COMPLETE_FLOW). Also
 * and a meeting_documents row per listed document. A document a later listing drops is kept (rows
 * are never deleted); a changed kind, label or format moves it to this snapshot. Multi-row
 * statements keep a 1,000-meeting page to a few dozen queries. Returns documents added or changed.
 * A document listed again after its AgendaCenter moved (`former` addresses) keeps its row, with the
 * new address: the address is what tells two documents apart.
 */
async function writeMeetingDepth(
  db: D1Database,
  source: SourceRecord,
  former: readonly string[],
  meetings: readonly ParsedMeeting[],
  snapshotId: number,
  at: string,
): Promise<number> {
  const idOf = new Map<string, number>();
  const vendorIds = [...new Set(meetings.map((m) => m.vendorEventId))];
  for (let i = 0; i < vendorIds.length; i += 90) {
    const chunk = vendorIds.slice(i, i + 90);
    const { results } = await db
      .prepare(
        `SELECT id, vendor_event_id FROM meetings
         WHERE meeting_source_id = ? AND vendor_event_id IN (${chunk.map(() => "?").join(",")})`,
      )
      .bind(source.id, ...chunk)
      .all<{ id: number; vendor_event_id: string }>();
    for (const r of results) idOf.set(r.vendor_event_id, r.id);
  }
  // A repeated id in one response: the last listing of it wins, as in the meetings upsert.
  const byId = new Map<number, ParsedMeeting>();
  for (const m of meetings) {
    const id = idOf.get(m.vendorEventId);
    if (id !== undefined) byId.set(id, m);
  }
  const detailRows = [...byId].map(([id, m]) => [
    id,
    m.meetingType,
    m.location,
    at,
    snapshotId,
    at,
  ]);
  const docRows = [...byId].flatMap(([id, m]) =>
    m.documents.map((d) => [id, d.kind, d.label, d.url, d.format, snapshotId, at, at]),
  );
  // Only the rows still at a former address: none, once each was listed again.
  const readdressed: D1PreparedStatement[] = [];
  const meetingIds = former.length > 0 ? [...byId.keys()] : [];
  for (const tenant of former) {
    for (let i = 0; i < meetingIds.length; i += 90) {
      const { results: old } = await db
        .prepare(
          `SELECT id, meeting_id, substr(url, length(?1) + 1) AS path FROM meeting_documents
           WHERE substr(url, 1, length(?1)) = ?1
             AND meeting_id IN (SELECT value FROM json_each(?2))`,
        )
        .bind(tenant, JSON.stringify(meetingIds.slice(i, i + 90)))
        .all<{ id: number; meeting_id: number; path: string }>();
      for (const o of old) {
        const url = source.tenant + o.path;
        if (!byId.get(o.meeting_id)?.documents.some((d) => d.url === url)) continue;
        readdressed.push(
          db
            .prepare(
              `UPDATE OR IGNORE meeting_documents SET url = ?, snapshot_id = ?, updated_at = ?
               WHERE id = ?`,
            )
            .bind(url, snapshotId, at, o.id),
        );
      }
    }
  }
  await runBatched(db, readdressed);
  await runBatched(
    db,
    multiRow(
      db,
      detailRows,
      (values) =>
        `INSERT INTO meeting_details (meeting_id, meeting_type, location, last_seen_at,
                                      last_seen_snapshot_id, updated_at)
         VALUES ${values}
         ON CONFLICT (meeting_id) DO UPDATE SET
           updated_at = excluded.updated_at,
           meeting_type = excluded.meeting_type, location = excluded.location,
           last_seen_at = excluded.last_seen_at,
           last_seen_snapshot_id = excluded.last_seen_snapshot_id,
           withdrawn_at = NULL, withdrawn_snapshot_id = NULL
         WHERE meeting_type IS NOT excluded.meeting_type OR location IS NOT excluded.location
            OR withdrawn_at IS NOT NULL`,
    ),
  );
  return runBatched(
    db,
    multiRow(
      db,
      docRows,
      (values) =>
        `INSERT INTO meeting_documents (meeting_id, kind, label, url, format, snapshot_id,
                                        first_seen_at, updated_at)
         VALUES ${values}
         ON CONFLICT (meeting_id, url) DO UPDATE SET
           kind = excluded.kind, label = excluded.label, format = excluded.format,
           snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at
         WHERE kind IS NOT excluded.kind OR label IS NOT excluded.label
            OR format IS NOT excluded.format`,
    ),
  );
}

// ── D1: withdrawn meetings ──────────────────────────────────────────────────────────────────

/**
 * Platforms whose listing is a whole date window (from `since`, eScribe to its end date), so a
 * meeting in the window that a complete load no longer lists has been withdrawn. AgendaCenter's
 * page shows each board's most recent year only: a missing row says nothing there.
 */
export const WITHDRAWAL_PLATFORMS: readonly MeetingPlatform[] = [
  "legistar",
  "civicclerk",
  "escribe",
  "municode_meetings",
  "iqm2",
];

/** `needs_lookup`: nothing was written; ask for each of `lookupIds` first (meetings-lookup.ts). */
export const MEETING_COMPLETE_OUTCOMES = [
  "swept",
  "skipped",
  "would_sweep",
  "needs_lookup",
] as const;

/**
 * A load's pages can be taken by different Worker machines whose clocks differ slightly: a meeting
 * counts as unseen only when it was last seen this long before the load's first response, so a
 * later page stamped by a clock a little behind never withdraws what it listed. Loads are days
 * apart, so the margin hides nothing real.
 */
export const WITHDRAWAL_CLOCK_MARGIN_MS = 5 * 60_000;

/**
 * One load withdraws at most this share of a source's meetings in the window (past
 * WITHDRAWAL_FREE_COUNT); more is reported `suspicious` and nothing is withdrawn, for a person to
 * look at: a platform answering part of the window looks exactly like mass withdrawal.
 */
export const WITHDRAWAL_MAX_SHARE = 0.25;
export const WITHDRAWAL_FREE_COUNT = 10;

export interface MeetingListingCompleteInput {
  meetingSourceId: number;
  /** The window the load asked for: YYYY-MM-DD, and its end for a bounded listing (eScribe). */
  since: string;
  until: string | null;
  /** The `loadedAt` of the load's first response (the api's clock, not the loader's). */
  loadedFrom: string;
  /** The load's last response snapshot: the evidence a meeting was no longer listed. */
  snapshotId: number;
  /** The latest `loadedAt` of the load's responses. */
  loadedThrough: string;
  /** Every id the load listed, from all its pages (MeetingLoadResult.listedIds). */
  listedIds: readonly string[];
  /** Only say what a sweep would do (outcome `would_sweep`); nothing is written. */
  dryRun?: boolean;
  /** The loader can look meetings up: answer `needs_lookup` when that could settle held ones. */
  canLookUp?: boolean;
  /** The platform's answers for the ids `needs_lookup` named, and for the controls. */
  lookup?: readonly LookupAnswer[];
}

export interface MeetingListingCompleteResult {
  outcome: (typeof MEETING_COMPLETE_OUTCOMES)[number];
  /** Why nothing was swept: platform | newer_load | empty_listing | evidence_not_own | suspicious. */
  reason?: string;
  /** `suspicious`: the meetings the load did not list. `would_sweep`: those a sweep would mark. */
  unseen?: number;
  /** When something is held: the window's meetings the load did list. */
  listed?: number;
  /** Meetings of the source this load listed. */
  seen: number;
  /** Meetings newly marked withdrawn. */
  withdrawn: number;
  /** Of the meetings marked (or that would be), those that had no details row. */
  undetailed?: number;
  /** Unlisted meetings with no details row, not marked because they are too many (the 25% rule). */
  heldUndetailed?: number;
  /** `needs_lookup`: the ids to ask for. */
  lookupIds?: string[];
  /** Held, with more meetings to look up than MAX_LOOKUPS: this many. */
  overLookupCap?: number;
  /** Held, with fewer listed meetings than LOOKUP_CONTROLS to check the platform's answers by. */
  tooFewListed?: boolean;
  /** After a lookup: the held meetings asked for, and of those marked because they answered 404. */
  lookedUp?: number;
  gone?: number;
  /** Unlisted meetings left unmarked: a lookup opened them (they are looked up again each time). */
  open?: number;
  /**
   * Unlisted past meetings with a stored agenda or minutes that a lookup leaves unmarked. Later
   * sweeps leave them too, once a lookup has settled the source; until then the 25% rule decides.
   */
  kept?: number;
  /** Ids of a lookup this api had not found unlisted itself: never marked. */
  refused?: number;
}

/**
 * Called by the loader after it read EVERY page of a source's listing without a failure (never
 * after a truncated or failed load): records the complete load (MEETINGS_COMPLETE_FLOW), and each
 * meeting of the source in the window that is not among the ids the load listed gets
 * `withdrawn_at` and the load's last snapshot as evidence. Rows are kept; a meeting listed again is
 * restored by the next load. Refuses to sweep when the load listed none of the source's meetings
 * (an empty answer is more likely the platform's fault than every meeting being withdrawn), and
 * when the source was asked again since (a saved sweep: that load's own sweep is the one to trust).
 *
 * A meeting with no details row was stored before migration 0021 and has been listed by no load
 * since: it gets a details row that is already withdrawn, last seen when the snapshot its row came
 * from was fetched. (620 public CivicClerk meetings were in this state on 2026-12-22; 40 of 40
 * checked were gone from the platform.)
 *
 * Meetings the 25% rule holds are settled by asking the platform for each (meetings-lookup.ts;
 * `bucket` stores the answers): those that answer 404 are marked, with the stored answers as
 * evidence. One that opens, or a past one with a stored agenda or minutes, is not, by this load or
 * a later one: MEETINGS_LOOKUP_FLOW names them, and every sweep reads that.
 */
export async function recordMeetingListingComplete(
  db: D1Database,
  input: MeetingListingCompleteInput,
  now: Date = new Date(),
  bucket?: R2Bucket,
): Promise<MeetingListingCompleteResult> {
  const out = await sweepMeetings(db, input, now, bucket);
  if (input.dryRun !== true && out.reason !== "newer_load" && out.outcome !== "needs_lookup") {
    const full =
      Date.parse(input.loadedFrom) - Date.parse(input.since) >= FULL_DAYS_BACK * 86_400_000;
    await recordFlowRun(db, {
      flow: MEETINGS_COMPLETE_FLOW,
      subjectId: `meeting_source:${input.meetingSourceId}`,
      status: out.outcome,
      method: full ? "full" : "recent",
      failureReason: out.reason ?? null,
      // The listing's time, not the sweep's: a saved sweep can be applied later.
      ranAt: input.loadedThrough,
      detail: {
        since: input.since,
        until: input.until,
        loadedFrom: input.loadedFrom,
        snapshotId: input.snapshotId,
        listed: input.listedIds.length,
        withdrawn: out.withdrawn,
        ...(out.unseen === undefined ? {} : { unseen: out.unseen }),
        ...(out.heldUndetailed === undefined ? {} : { heldUndetailed: out.heldUndetailed }),
        ...(out.open === undefined ? {} : { open: out.open }),
        ...(out.kept === undefined ? {} : { kept: out.kept }),
        ...(out.lookedUp === undefined ? {} : { lookedUp: out.lookedUp, gone: out.gone }),
      },
    });
  }
  return out;
}

/** The meetings earlier lookups of a source left unmarked, by why. */
async function sparedByLookups(
  db: D1Database,
  meetingSourceId: number,
): Promise<{ open: Set<string>; kept: Set<string> }> {
  const { results } = await db
    .prepare(
      `SELECT 'open' kind, i.value id FROM flow_runs r, json_each(r.detail, '$.openIds') i
       WHERE r.flow = ?1 AND r.subject_id = ?2
       UNION
       SELECT 'kept', i.value FROM flow_runs r, json_each(r.detail, '$.keptIds') i
       WHERE r.flow = ?1 AND r.subject_id = ?2`,
    )
    .bind(MEETINGS_LOOKUP_FLOW, `meeting_source:${meetingSourceId}`)
    .all<{ kind: string; id: string }>();
  const of = (kind: string) => new Set(results.filter((r) => r.kind === kind).map((r) => r.id));
  return { open: of("open"), kept: of("kept") };
}

async function sweepMeetings(
  db: D1Database,
  input: MeetingListingCompleteInput,
  now: Date,
  bucket: R2Bucket | undefined,
): Promise<MeetingListingCompleteResult> {
  const src = await loadSource(db, input.meetingSourceId);
  if (!isoDate(input.since) || input.since.length !== 10) {
    throw new MeetingInputError("since must be YYYY-MM-DD");
  }
  if (input.until !== null && (!isoDate(input.until) || input.until.length !== 10)) {
    throw new MeetingInputError("until must be YYYY-MM-DD or null");
  }
  const from = Date.parse(input.loadedFrom);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(input.loadedFrom) || !Number.isFinite(from)) {
    throw new MeetingInputError("loaded_from must be the loadedAt of the load's first response");
  }
  if (from > now.getTime()) throw new MeetingInputError("loaded_from is in the future");
  const through = Date.parse(input.loadedThrough);
  if (!Number.isFinite(through) || through < from) {
    throw new MeetingInputError("loaded_through must be the latest loadedAt of the load");
  }
  // Written by this load or a later one: at or after its start, less WITHDRAWAL_CLOCK_MARGIN_MS.
  const seenFrom = new Date(from - WITHDRAWAL_CLOCK_MARGIN_MS).toISOString();
  const snap = await db
    .prepare(`SELECT id, source_url FROM source_snapshots WHERE id = ? AND source = ?`)
    .bind(input.snapshotId, `meetings_${src.platform}`)
    .first<{ id: number; source_url: string }>();
  if (!snap) {
    throw new MeetingInputError(`snapshot ${input.snapshotId} is not a ${src.platform} listing`);
  }
  if (!WITHDRAWAL_PLATFORMS.includes(src.platform)) {
    return { outcome: "skipped", reason: "platform", seen: 0, withdrawn: 0 };
  }
  const asked = await db
    .prepare(`SELECT last_fetched_at at FROM meeting_sources WHERE id = ?`)
    .bind(src.id)
    .first<{ at: string | null }>();
  if (asked?.at && Date.parse(asked.at) > through) {
    return { outcome: "skipped", reason: "newer_load", seen: 0, withdrawn: 0 };
  }
  const ids = JSON.stringify([...new Set(input.listedIds)]);
  const seen =
    (
      await db
        .prepare(
          `SELECT COUNT(*) n FROM meetings
           WHERE meeting_source_id = ? AND vendor_event_id IN (SELECT value FROM json_each(?))`,
        )
        .bind(src.id, ids)
        .first<{ n: number }>()
    )?.n ?? 0;
  if (seen === 0) return { outcome: "skipped", reason: "empty_listing", seen, withdrawn: 0 };
  // The evidence must be this source's own listing. A response byte-identical to another tenant's
  // (an empty page) is stored once, under the first tenant's URL: then there is no own evidence,
  // and nothing is withdrawn (seen on 2026-12-01: 9 Legistar clients answering "[]").
  if (!urlMatchesTenant(src.platform, src.tenant, snap.source_url)) {
    return { outcome: "skipped", reason: "evidence_not_own", seen, withdrawn: 0 };
  }
  // The window's meetings not yet withdrawn. Unlisted: not among the load's ids, nor written since
  // it began.
  const inWindow = `FROM meetings m
      LEFT JOIN meeting_details d ON d.meeting_id = m.id
      LEFT JOIN source_snapshots ss ON ss.id = m.snapshot_id AND d.meeting_id IS NULL
    WHERE m.meeting_source_id = ?1 AND m.meeting_date >= ?2
      AND (?3 IS NULL OR m.meeting_date <= ?3) AND d.withdrawn_at IS NULL`;
  const unlisted = `(m.vendor_event_id NOT IN (SELECT value FROM json_each(?5))
      AND COALESCE(d.last_seen_at, ss.fetched_at) < ?4)`;
  // Left unmarked by an earlier lookup and still not listed: outside the rule and the marking below.
  const asks = isLookupPlatform(src.platform) ? src.platform : null;
  const canLookUp = asks !== null;
  if (input.lookup && !canLookUp) {
    throw new MeetingInputError(`${src.platform} meetings are not looked up`);
  }
  const listedIds = new Set(input.listedIds);
  const earlier = canLookUp
    ? await sparedByLookups(db, src.id)
    : { open: new Set<string>(), kept: new Set<string>() };
  const spared = [...earlier.open, ...earlier.kept].filter((id) => !listedIds.has(id));
  const window = [src.id, input.since, input.until, seenFrom, ids, JSON.stringify(spared)] as const;
  const inRule = `${inWindow} AND m.vendor_event_id NOT IN (SELECT value FROM json_each(?6))`;
  const counts = await db
    .prepare(
      `SELECT SUM(${unlisted} AND d.meeting_id IS NOT NULL) detailed,
              SUM(${unlisted} AND d.meeting_id IS NULL) undetailed,
              SUM(NOT ${unlisted}) listed
       ${inRule}`,
    )
    .bind(...window)
    .first<Record<"detailed" | "undetailed" | "listed", number | null>>();
  const detailed = counts?.detailed ?? 0;
  const old = counts?.undetailed ?? 0;
  const listed = counts?.listed ?? 0;
  // A partial answer (a tenant capping or ignoring the window) must not withdraw half its meetings.
  const tooMany = (n: number) =>
    n > WITHDRAWAL_FREE_COUNT && n > (n + listed) * WITHDRAWAL_MAX_SHARE;
  // Meetings with no details row pile up from before 0021: too many of them hold only themselves.
  const holdOld = tooMany(detailed + old);
  const holdAll = tooMany(detailed) || (holdOld && detailed === 0);

  // What a lookup could settle: the held meetings, and those an earlier lookup opened.
  let ask: string[] = [];
  let keep: string[] = [];
  let openBefore = 0;
  if (canLookUp && (holdOld || spared.length > 0)) {
    const { results } = await db
      .prepare(
        `SELECT m.vendor_event_id id, d.meeting_id IS NULL old,
                m.meeting_date < ?6 AND (m.agenda_url IS NOT NULL OR m.minutes_url IS NOT NULL
                  OR EXISTS (SELECT 1 FROM meeting_documents x WHERE x.meeting_id = m.id
                             AND x.kind IN ('agenda', 'packet', 'minutes'))) past
         ${inWindow} AND ${unlisted}`,
      )
      .bind(src.id, input.since, input.until, seenFrom, ids, input.loadedFrom.slice(0, 10))
      .all<{ id: string; old: number; past: number }>();
    const mine = results.filter(
      (r) =>
        earlier.open.has(r.id) || earlier.kept.has(r.id) || holdAll || (holdOld && r.old === 1),
    );
    // One kept as past can have been listed again on a new date since: then it is asked for.
    ask = mine.filter((r) => r.past !== 1).map((r) => r.id);
    keep = mine.filter((r) => r.past === 1).map((r) => r.id);
    openBefore = ask.filter((id) => earlier.open.has(id) || earlier.kept.has(id)).length;
  }
  const before = {
    ...(openBefore > 0 ? { open: openBefore } : {}),
    ...(keep.length > 0 ? { kept: keep.length } : {}),
  };
  const tooManyToAsk = ask.length > MAX_LOOKUPS;
  const tooFewListed = ask.length > 0 && listedIds.size < LOOKUP_CONTROLS;
  if (
    input.canLookUp === true &&
    input.dryRun !== true &&
    !input.lookup &&
    ask.length > 0 &&
    !tooManyToAsk &&
    !tooFewListed
  ) {
    const unseen = ask.length + keep.length;
    return { outcome: "needs_lookup", seen, withdrawn: 0, unseen, listed, lookupIds: ask };
  }

  let proven: { gone: string[]; open: string[]; refused: number } | null = null;
  if (input.lookup && asks && input.dryRun !== true) {
    const judged = judgeLookup(input.lookup, {
      platform: asks,
      tenant: src.tenant,
      listedIds,
      after: through - WITHDRAWAL_CLOCK_MARGIN_MS,
      before: now.getTime() + WITHDRAWAL_CLOCK_MARGIN_MS,
    });
    if ("error" in judged) throw new MeetingInputError(judged.error);
    const gone = ask.filter((id) => judged.gone.has(id));
    const open = ask.filter((id) => judged.open.has(id));
    if (gone.length + open.length < ask.length) {
      throw new MeetingInputError("the lookup does not cover every held meeting");
    }
    const refused = judged.gone.size + judged.open.size - ask.length;
    proven = { gone, open, refused };
  }

  const why = {
    ...(tooManyToAsk ? { overLookupCap: ask.length } : {}),
    ...(tooFewListed ? { tooFewListed } : {}),
  };
  if (holdAll && !proven) {
    const unseen = detailed + old;
    const skipped = { outcome: "skipped", reason: "suspicious" } as const;
    return { ...skipped, seen, withdrawn: 0, unseen, listed, ...before, ...why };
  }
  const held = holdOld && !proven ? { heldUndetailed: old, listed, ...before, ...why } : before;
  if (input.dryRun === true) {
    const undetailed = holdOld ? 0 : old;
    const unseen = detailed + undetailed;
    return { outcome: "would_sweep", seen, withdrawn: 0, unseen, undetailed, ...held };
  }
  const at = now.toISOString();
  // Marks the unlisted meetings among `rows`: those with a details row, or those without.
  const mark = (detailedRows: boolean, rows: string, ...more: (string | number)[]) =>
    db
      .prepare(
        detailedRows
          ? `UPDATE meeting_details
             SET withdrawn_at = ?7, withdrawn_snapshot_id = ?8, updated_at = ?7
             WHERE meeting_id IN (SELECT m.id ${rows} AND d.meeting_id IS NOT NULL AND ${unlisted})`
          : `INSERT INTO meeting_details (meeting_id, last_seen_at, last_seen_snapshot_id,
                                          withdrawn_at, withdrawn_snapshot_id, updated_at)
             SELECT m.id, ss.fetched_at, m.snapshot_id, ?7, ?8, ?7
             ${rows} AND d.meeting_id IS NULL AND ${unlisted}`,
      )
      .bind(...window, at, ...more);
  const statements: { old: boolean; run: D1PreparedStatement }[] = [];
  if (!holdAll) statements.push({ old: false, run: mark(true, inRule, input.snapshotId) });
  if (!holdOld) statements.push({ old: true, run: mark(false, inRule, input.snapshotId) });
  if (proven && asks && ask.length > 0) {
    // Stored, and what stays unmarked written down, before anything is marked on its word.
    if (!bucket || !input.lookup) throw new Error("a lookup needs a bucket for its answers");
    const file = JSON.stringify({
      source: src.id,
      tenant: src.tenant,
      listingSnapshotId: input.snapshotId,
      answers: input.lookup,
    });
    const snap = await storeUploadedSnapshot(
      db,
      bucket,
      {
        source: LOOKUP_SOURCE,
        sourceUrl: meetingLookupBase(asks, src.tenant),
        filename: `${safeName(src.tenant)}-${at.slice(11, 19).replace(/:/g, "")}.json`,
        contentType: "application/json",
      },
      new TextEncoder().encode(file).buffer as ArrayBuffer,
      now,
    );
    await recordFlowRun(db, {
      flow: MEETINGS_LOOKUP_FLOW,
      subjectId: `meeting_source:${src.id}`,
      status: "settled",
      ranAt: at,
      detail: {
        snapshotId: snap.snapshotId,
        listingSnapshotId: input.snapshotId,
        lookedUp: ask.length,
        gone: proven.gone.length,
        openIds: proven.open,
        keptIds: keep,
      },
    });
    const goneRows = `${inWindow} AND m.vendor_event_id IN (SELECT value FROM json_each(?9))`;
    const gone = JSON.stringify(proven.gone);
    statements.push(
      { old: false, run: mark(true, goneRows, snap.snapshotId, gone) },
      { old: true, run: mark(false, goneRows, snap.snapshotId, gone) },
    );
  }
  const done = statements.length > 0 ? await db.batch(statements.map((x) => x.run)) : [];
  const changed = (oldRows: boolean) =>
    done.reduce((n, x, i) => n + (statements[i]!.old === oldRows ? (x.meta?.changes ?? 0) : 0), 0);
  const undetailed = changed(true);
  const withdrawn = changed(false) + undetailed;
  return {
    outcome: "swept",
    seen,
    withdrawn,
    undetailed,
    ...held,
    ...(proven
      ? {
          lookedUp: ask.length,
          gone: proven.gone.length,
          open: proven.open.length,
          kept: keep.length,
          refused: proven.refused,
        }
      : {}),
  };
}

/** One page the loader read, as the api answered it (MeetingLoadResult). */
export interface LoadedPage {
  outcome: MeetingLoadOutcome;
  loadedAt: string;
  snapshotId: number | null;
  nextRefused: boolean;
  /** The page's ids; undefined from an api that does not send them. */
  listedIds: readonly string[] | undefined;
}

/**
 * The `/admin/meetings/complete` body for a load, or null when the load was not whole: no page, a
 * page that did not load or came without its ids, a refused next page, or a listing cut at
 * MAX_LISTING_PAGES (`truncated`). The ids of every page ride along, so a part of a listing can
 * never pass for all of it. scripts/meetings-load.mjs posts exactly this.
 */
export function meetingSweepBody(load: {
  meetingSourceId: number;
  platform: MeetingPlatform;
  since: string;
  /** meetingListingUrl's first page (eScribe's window end rides in its query). */
  firstUrl: string;
  pages: readonly LoadedPage[];
  truncated: boolean;
}): {
  meeting_source_id: number;
  since: string;
  until: string | null;
  loaded_from: string;
  loaded_through: string;
  listed_ids: string[];
  snapshot_id: number;
} | null {
  if (load.truncated) return null;
  const first = load.pages[0];
  const last = load.pages[load.pages.length - 1];
  if (!first || !last || last.snapshotId === null) return null;
  const listed = new Set<string>();
  for (const p of load.pages) {
    if (p.outcome !== "loaded" || p.nextRefused || !p.listedIds) return null;
    for (const id of p.listedIds) listed.add(id);
  }
  let until: string | null = null;
  try {
    until = new URL(load.firstUrl).searchParams.get("calendarEndDate");
  } catch {
    return null;
  }
  return {
    meeting_source_id: load.meetingSourceId,
    since: load.since,
    until,
    loaded_from: first.loadedAt,
    // Pages can be stamped by machines whose clocks differ a little.
    loaded_through: load.pages
      .map((p) => p.loadedAt)
      .sort()
      .at(-1)!,
    listed_ids: [...listed],
    snapshot_id: last.snapshotId,
  };
}

/** Most ids one complete load may list: MAX_LISTING_PAGES of the longest page, with room. */
export const MAX_LISTED_IDS = 25_000;

/** Validates the body of `POST /admin/meetings/complete`. */
export function parseMeetingComplete(
  body: unknown,
): { ok: true; input: MeetingListingCompleteInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const id = b.meeting_source_id;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
    return { ok: false, error: "meeting_source_id must be a positive integer" };
  }
  const snapshotId = b.snapshot_id;
  if (typeof snapshotId !== "number" || !Number.isInteger(snapshotId) || snapshotId < 1) {
    return { ok: false, error: "snapshot_id must be a positive integer" };
  }
  if (typeof b.since !== "string") return { ok: false, error: "since is required" };
  if (b.until !== undefined && b.until !== null && typeof b.until !== "string") {
    return { ok: false, error: "until must be a string or null" };
  }
  if (typeof b.loaded_from !== "string") return { ok: false, error: "loaded_from is required" };
  if (typeof b.loaded_through !== "string") {
    return { ok: false, error: "loaded_through is required" };
  }
  // Without the ids every meeting would look unlisted: a loader that does not send them is refused.
  const listed = b.listed_ids;
  if (
    !Array.isArray(listed) ||
    listed.length > MAX_LISTED_IDS ||
    !listed.every((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 200)
  ) {
    return { ok: false, error: `listed_ids must be at most ${MAX_LISTED_IDS} ids` };
  }
  if (b.dry_run !== undefined && typeof b.dry_run !== "boolean") {
    return { ok: false, error: "dry_run must be true or false" };
  }
  if (b.can_look_up !== undefined && typeof b.can_look_up !== "boolean") {
    return { ok: false, error: "can_look_up must be true or false" };
  }
  const lookup = b.lookup === undefined ? undefined : parseLookupAnswers(b.lookup);
  if (lookup === null) {
    return { ok: false, error: `lookup must be at most ${MAX_LOOKUPS} answers and the controls` };
  }
  return {
    ok: true,
    input: {
      meetingSourceId: id,
      since: b.since,
      until: typeof b.until === "string" ? b.until : null,
      loadedFrom: b.loaded_from,
      loadedThrough: b.loaded_through,
      listedIds: listed,
      snapshotId,
      ...(b.dry_run === true ? { dryRun: true } : {}),
      ...(b.can_look_up === true ? { canLookUp: true } : {}),
      ...(lookup === undefined ? {} : { lookup }),
    },
  };
}

// ── D1: status ──────────────────────────────────────────────────────────────────────────────

export interface MeetingPlatformStatus {
  platform: string;
  sources: Record<string, number>;
  /** Sources fetched (any outcome) in the last 7 days, and the latest fetch. */
  fetchedLast7d: number;
  lastFetchedAt: string | null;
  meetings: number;
  governments: number;
  withAgenda: number;
  withMinutes: number;
  withVideo: number;
  cancelled: number;
  /** Meetings dated today (UTC) or later. */
  upcoming: number;
  /** Meetings with a meeting_details row (read under the 0021 loader), and of those withdrawn. */
  withDetails: number;
  withdrawn: number;
  withType: number;
  withLocation: number;
  /** Meetings with at least one document of each kind. */
  documentMeetings: Record<string, number>;
  documents: number;
}

export interface MeetingsIndexStatus {
  generatedAt: string;
  platforms: MeetingPlatformStatus[];
  /** meetings_load flow runs of the last 7 days, by status. */
  loadsLast7d: Record<string, number>;
  lastLoadAt: string | null;
  extractions: { extractorVersion: string; rows: number; governments: number; locations: number }[];
  checks: { sample: string; target: string; verdict: string; n: number }[];
}

/**
 * Read-only counts of the whole meetings index (`GET /admin/meetings/status`), so the depth trial
 * is measured without the D1 connector: sources by platform and status, meetings and their links,
 * migration 0021's details, documents, extractions and hand checks. Aggregates only.
 */
export async function meetingsIndexStatus(
  db: D1Database,
  now: Date = new Date(),
): Promise<MeetingsIndexStatus> {
  const today = now.toISOString().slice(0, 10);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const [sources, meetingRows, details, docs, loads, extractions, checks] = await db.batch([
    db
      .prepare(
        `SELECT platform, status, COUNT(*) n, MAX(last_fetched_at) last_fetched_at,
                SUM(CASE WHEN last_fetched_at >= ?1 THEN 1 ELSE 0 END) fetched_7d
         FROM meeting_sources GROUP BY platform, status`,
      )
      .bind(weekAgo),
    db
      .prepare(
        `SELECT platform, COUNT(*) meetings, COUNT(DISTINCT government_id) governments,
                SUM(agenda_url IS NOT NULL) with_agenda, SUM(minutes_url IS NOT NULL) with_minutes,
                SUM(video_url IS NOT NULL) with_video, SUM(cancelled) cancelled,
                SUM(meeting_date >= ?1) upcoming
         FROM meetings GROUP BY platform`,
      )
      .bind(today),
    db.prepare(
      `SELECT m.platform, COUNT(*) with_details, SUM(d.withdrawn_at IS NOT NULL) withdrawn,
              SUM(d.meeting_type IS NOT NULL) with_type, SUM(d.location IS NOT NULL) with_location
       FROM meeting_details d JOIN meetings m ON m.id = d.meeting_id GROUP BY m.platform`,
    ),
    db.prepare(
      `SELECT m.platform, d.kind, COUNT(*) documents, COUNT(DISTINCT d.meeting_id) meetings
       FROM meeting_documents d JOIN meetings m ON m.id = d.meeting_id
       WHERE d.kind <> '${PACKET_MINUTES_KIND}'  -- found by us, not listed by the platform
       GROUP BY m.platform, d.kind`,
    ),
    db
      .prepare(
        `SELECT status, COUNT(*) n, MAX(ran_at) last FROM flow_runs
         WHERE flow = ?1 AND ran_at >= ?2 GROUP BY status`,
      )
      .bind(MEETINGS_LOAD_FLOW, weekAgo),
    db.prepare(
      `SELECT extractor_version, COUNT(*) n, COUNT(DISTINCT government_id) governments,
              COUNT(DISTINCT essential_location_id) locations
       FROM page_meeting_extractions p
       -- Each location's latest stored copy only (migration 0022): an older copy's rows stay.
       WHERE p.snapshot_id = (SELECT MAX(q.snapshot_id) FROM page_meeting_extractions q
                              WHERE q.essential_location_id = p.essential_location_id
                                AND q.extractor_version = p.extractor_version)
       GROUP BY extractor_version ORDER BY extractor_version`,
    ),
    db.prepare(
      `SELECT c.sample, CASE WHEN c.meeting_id IS NOT NULL THEN COALESCE(m.platform, 'unknown')
                             ELSE 'self_hosted' END target, c.verdict, COUNT(*) n
       FROM meeting_checks c LEFT JOIN meetings m ON m.id = c.meeting_id
       GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    ),
  ]);
  type Row = Record<string, unknown>;
  const rows = (r: unknown) => (r as { results?: Row[] } | undefined)?.results ?? [];
  const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const byPlatform = new Map<string, MeetingPlatformStatus>();
  const of = (platform: unknown): MeetingPlatformStatus => {
    const p = String(platform);
    if (!byPlatform.has(p)) {
      byPlatform.set(p, {
        platform: p,
        sources: Object.fromEntries(MEETING_SOURCE_STATUSES.map((s) => [s, 0])),
        fetchedLast7d: 0,
        lastFetchedAt: null,
        meetings: 0,
        governments: 0,
        withAgenda: 0,
        withMinutes: 0,
        withVideo: 0,
        cancelled: 0,
        upcoming: 0,
        withDetails: 0,
        withdrawn: 0,
        withType: 0,
        withLocation: 0,
        documentMeetings: Object.fromEntries(MEETING_DOCUMENT_KINDS.map((k) => [k, 0])),
        documents: 0,
      });
    }
    return byPlatform.get(p)!;
  };
  for (const p of MEETING_PLATFORMS) of(p);
  for (const r of rows(sources)) {
    const s = of(r.platform);
    s.sources[String(r.status)] = num(r.n);
    s.fetchedLast7d += num(r.fetched_7d);
    const last = text(r.last_fetched_at);
    if (last && (!s.lastFetchedAt || last > s.lastFetchedAt)) s.lastFetchedAt = last;
  }
  for (const r of rows(meetingRows)) {
    Object.assign(of(r.platform), {
      meetings: num(r.meetings),
      governments: num(r.governments),
      withAgenda: num(r.with_agenda),
      withMinutes: num(r.with_minutes),
      withVideo: num(r.with_video),
      cancelled: num(r.cancelled),
      upcoming: num(r.upcoming),
    });
  }
  for (const r of rows(details)) {
    Object.assign(of(r.platform), {
      withDetails: num(r.with_details),
      withdrawn: num(r.withdrawn),
      withType: num(r.with_type),
      withLocation: num(r.with_location),
    });
  }
  for (const r of rows(docs)) {
    const s = of(r.platform);
    s.documentMeetings[String(r.kind)] = num(r.meetings);
    s.documents += num(r.documents);
  }
  let lastLoadAt: string | null = null;
  const loadsLast7d: Record<string, number> = Object.fromEntries(
    MEETING_LOAD_OUTCOMES.map((o) => [o, 0]),
  );
  for (const r of rows(loads)) {
    loadsLast7d[String(r.status)] = num(r.n);
    const last = text(r.last);
    if (last && (!lastLoadAt || last > lastLoadAt)) lastLoadAt = last;
  }
  return {
    generatedAt: now.toISOString(),
    platforms: [...byPlatform.values()],
    loadsLast7d,
    lastLoadAt,
    extractions: rows(extractions).map((r) => ({
      extractorVersion: String(r.extractor_version),
      rows: num(r.n),
      governments: num(r.governments),
      locations: num(r.locations),
    })),
    checks: rows(checks).map((r) => ({
      sample: String(r.sample),
      target: String(r.target),
      verdict: String(r.verdict),
      n: num(r.n),
    })),
  };
}

/** A fetch the loader could not make (HTTP error, robots, wall, timeout): logged, source failing. */
export async function recordMeetingFetchFailure(
  db: D1Database,
  input: MeetingFailureInput,
  now: Date = new Date(),
): Promise<void> {
  const src = await loadSource(db, input.meetingSourceId);
  if (!/^[a-z0-9_:.-]{1,60}$/i.test(input.reason)) {
    throw new MeetingInputError("reason must be a short token (http_404, robots, timeout, ...)");
  }
  await recordFlowRun(db, {
    flow: MEETINGS_LOAD_FLOW,
    subjectId: `meeting_source:${src.id}`,
    status: "fetch_failed",
    failureReason: input.reason,
    detail: { url: input.url.slice(0, 500) },
  });
  const from = bareHost(src.tenant);
  // An answer from the address the source had when the load began: it has moved since.
  if (
    src.platform === "agendacenter" &&
    bareHost(input.url) !== from &&
    (await formerTenants(db, src)).some((t) => bareHost(t) === bareHost(input.url))
  )
    return;
  await markSource(db, src.id, "fetch_failed", now.toISOString());
  if (src.platform !== "agendacenter" || input.reason !== "redirected_off_tenant") return;
  // The website's own AgendaCenter answers from another host: maybe the website moved.
  const website = await db
    .prepare(
      `SELECT website_url, candidate_id FROM government_websites
       WHERE government_id = ? AND status = 'found'`,
    )
    .bind(src.government_id)
    .first<{ website_url: string | null; candidate_id: number | null }>();
  if (!website || from === null || bareHost(website.website_url ?? "") !== from) return;
  await recordFlowRun(db, {
    flow: FORWARDED_FLOW,
    subjectId: src.government_id,
    status: "agendacenter",
    detail: { from, website_candidate_id: website.candidate_id, meeting_source_id: src.id },
    ranAt: now.toISOString(),
  });
}

/** Validates the body of `POST /admin/meetings/responses`. */
export function parseMeetingPost(
  body: unknown,
):
  | { ok: true; kind: "response"; input: MeetingResponseInput }
  | { ok: true; kind: "failure"; input: MeetingFailureInput }
  | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  const id = b.meeting_source_id;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
    return { ok: false, error: "meeting_source_id must be a positive integer" };
  }
  if (typeof b.url !== "string" || b.url.length === 0 || b.url.length > 2000) {
    return { ok: false, error: "url is required" };
  }
  if (typeof b.failure === "string") {
    return {
      ok: true,
      kind: "failure",
      input: { meetingSourceId: id, url: b.url, reason: b.failure },
    };
  }
  if (typeof b.body !== "string")
    return { ok: false, error: "body (the raw response text) or failure is required" };
  return {
    ok: true,
    kind: "response",
    input: {
      meetingSourceId: id,
      url: b.url,
      contentType: typeof b.content_type === "string" ? b.content_type.slice(0, 200) : "",
      body: b.body,
    },
  };
}

// ── Re-shape from the stored answer (no new read) ─────────────────────────────────────────────

/** Meetings scanned per page of reshapeMeetings (one R2 read and parse per distinct snapshot). */
export const MAX_MEETING_RESHAPE_PAGE = 200;
/** Changed meetings a reshape page returns for reading by hand (all of them are counted). */
export const MAX_MEETING_RESHAPE_SAMPLES = 40;
/** flow_runs.flow of an applied reshape page (apart from the loader's meetings_load). */
export const MEETINGS_RESHAPE_FLOW = "meetings_reshape";

/** What a reshape writes: a row's body and title, or its cancelled flag. Never both at once. */
export const MEETING_RESHAPE_FIELDS = ["text", "cancelled"] as const;
export type MeetingReshapeField = (typeof MEETING_RESHAPE_FIELDS)[number];

export function isMeetingReshapeField(v: unknown): v is MeetingReshapeField {
  return typeof v === "string" && (MEETING_RESHAPE_FIELDS as readonly string[]).includes(v);
}

/** A row's reshaped values; `cancelled` only when that is the field being reshaped. */
export interface MeetingReshapeValues {
  body: string | null;
  title: string | null;
  cancelled?: boolean;
}

export interface MeetingReshapeChange {
  meetingId: number;
  before: MeetingReshapeValues;
  after: MeetingReshapeValues;
}

export interface MeetingReshapeResult {
  platform: MeetingPlatform;
  dryRun: boolean;
  scanned: number;
  /** Meetings whose stored answer is missing, unparseable, or no longer lists them. */
  unreadable: number;
  /** Meetings whose reshaped field differs from today's parse of their own stored answer. */
  changed: number;
  bodyChanged: number;
  titleChanged: number;
  /** field "cancelled": meetings the listing says were cancelled whose row does not, and the reverse. */
  cancelledSet: number;
  cancelledCleared: number;
  /** Changed meetings actually written (dry run: 0; a row a load changed meanwhile is skipped). */
  written: number;
  samples: MeetingReshapeChange[];
  /** The last meeting id scanned: the next page's after_id; null when the scan is done. */
  nextAfterId: number | null;
}

/**
 * Re-shapes one platform's meetings' body and title from the stored listing answer each row was
 * last written from (meetings.snapshot_id) with today's parser: no request to the platform, and
 * the row keeps that snapshot (it is still where the value comes from). A row whose values did
 * not change keeps the first snapshot that gave them, so re-parsing it gives what a re-read would
 * give, parser changes aside. Only one field is written: body and title (the vendor audit's fixes;
 * the default), or the cancelled flag (meeting-flags.ts); every other column stays the loader's. A
 * document the platform listed after that answer is not in it: the next load reads it. A write applies only if the row still holds what was read, so a
 * load landing in between is never overwritten. Pages by meeting id.
 */
export async function reshapeMeetings(
  db: D1Database,
  bucket: R2Bucket,
  opts: {
    platform: MeetingPlatform;
    afterId: number;
    limit: number;
    dryRun: boolean;
    field?: MeetingReshapeField;
  },
  now: Date = new Date(),
): Promise<MeetingReshapeResult> {
  const field = opts.field ?? "text";
  const limit = Math.min(Math.max(opts.limit, 1), MAX_MEETING_RESHAPE_PAGE);
  const { results: rows } = await db
    .prepare(
      `SELECT m.id, m.vendor_event_id, m.body, m.title, m.cancelled, m.snapshot_id, s.tenant, ss.r2_key
       FROM meetings m
       JOIN meeting_sources s ON s.id = m.meeting_source_id
       LEFT JOIN source_snapshots ss ON ss.id = m.snapshot_id AND ss.source = ?3
       WHERE m.platform = ?4 AND m.id > ?1
       ORDER BY m.id LIMIT ?2`,
    )
    .bind(opts.afterId, limit, `meetings_${opts.platform}`, opts.platform)
    .all<{
      id: number;
      vendor_event_id: string;
      body: string | null;
      title: string | null;
      cancelled: number;
      snapshot_id: number;
      tenant: string;
      r2_key: string | null;
    }>();
  const out: MeetingReshapeResult = {
    platform: opts.platform,
    dryRun: opts.dryRun,
    scanned: rows.length,
    unreadable: 0,
    changed: 0,
    bodyChanged: 0,
    titleChanged: 0,
    cancelledSet: 0,
    cancelledCleared: 0,
    written: 0,
    samples: [],
    nextAfterId: rows.length === limit ? rows[rows.length - 1]!.id : null,
  };
  // One read and parse per stored answer (a CivicClerk page lists 15 meetings, eScribe a year).
  const parsedOf = new Map<string, Map<string, ParsedMeeting> | null>();
  const listing = async (r2Key: string, tenant: string) => {
    const key = `${tenant}\n${r2Key}`;
    if (!parsedOf.has(key)) {
      let byId: Map<string, ParsedMeeting> | null = null;
      try {
        const obj = await bucket.get(r2Key);
        if (obj) {
          // A repeated id in one answer: the last listing wins, as in the loader's upsert.
          const parsed = parseMeetingListing(opts.platform, tenant, await obj.text());
          byId = new Map(parsed.meetings.map((m) => [m.vendorEventId, m]));
        }
      } catch {
        byId = null;
      }
      parsedOf.set(key, byId);
    }
    return parsedOf.get(key)!;
  };
  const at = now.toISOString();
  const writes: D1PreparedStatement[] = [];
  for (const r of rows) {
    const parsed = r.r2_key
      ? (await listing(r.r2_key, r.tenant))?.get(listedEventId(r.vendor_event_id))
      : null;
    if (!parsed) {
      out.unreadable++;
      continue;
    }
    if (field === "cancelled") {
      const was = r.cancelled === 1;
      if (was === parsed.cancelled) continue;
      out.changed++;
      if (parsed.cancelled) out.cancelledSet++;
      else out.cancelledCleared++;
      if (out.samples.length < MAX_MEETING_RESHAPE_SAMPLES) {
        const text = { body: r.body, title: r.title };
        out.samples.push({
          meetingId: r.id,
          before: { ...text, cancelled: was },
          after: { ...text, cancelled: parsed.cancelled },
        });
      }
      writes.push(
        db
          .prepare(
            `UPDATE meetings SET cancelled = ?1, updated_at = ?2
             WHERE id = ?3 AND cancelled = ?4 AND snapshot_id = ?5`,
          )
          .bind(parsed.cancelled ? 1 : 0, at, r.id, r.cancelled, r.snapshot_id),
      );
      continue;
    }
    const bodyDiffers = r.body !== parsed.body;
    const titleDiffers = r.title !== parsed.title;
    if (!bodyDiffers && !titleDiffers) continue;
    out.changed++;
    if (bodyDiffers) out.bodyChanged++;
    if (titleDiffers) out.titleChanged++;
    if (out.samples.length < MAX_MEETING_RESHAPE_SAMPLES) {
      out.samples.push({
        meetingId: r.id,
        before: { body: r.body, title: r.title },
        after: { body: parsed.body, title: parsed.title },
      });
    }
    writes.push(
      db
        .prepare(
          `UPDATE meetings SET body = ?1, title = ?2, updated_at = ?3
           WHERE id = ?4 AND body IS ?5 AND title IS ?6 AND snapshot_id = ?7`,
        )
        .bind(parsed.body, parsed.title, at, r.id, r.body, r.title, r.snapshot_id),
    );
  }
  if (opts.dryRun || writes.length === 0) return out;
  out.written = await runBatched(db, writes);
  await recordFlowRun(db, {
    flow: MEETINGS_RESHAPE_FLOW,
    subjectId: `meetings:${opts.platform}`,
    status: "loaded",
    method: "reshape",
    detail: {
      field,
      afterId: opts.afterId,
      scanned: out.scanned,
      changed: out.changed,
      written: out.written,
      bodyChanged: out.bodyChanged,
      titleChanged: out.titleChanged,
      cancelledSet: out.cancelledSet,
      cancelledCleared: out.cancelledCleared,
    },
  });
  return out;
}
