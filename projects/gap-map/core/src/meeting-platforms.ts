/**
 * The meeting platforms governments post on, and whether we read each one: the one registry behind
 * the place page's line, the Data page's table and the directory file's `meetings_platform` column.
 *
 * Every reason states what we saw or what we have built, with the date we looked. It is about our
 * reader, never about the government or the company: say "we", state the fact, stop
 * (`PLAIN_WORDS_AVOIDED` is checked by a test over every public text here).
 *
 * To add a platform or change a reading: edit the entry, set `checked_on` to the day someone
 * looked, and bump MEETING_PLATFORM_RULE_VERSION if the column's values can change.
 * @module
 */
import type { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import {
  MEETING_PLATFORMS,
  UNCHECKED_MEETING_PLATFORMS,
  meetingTenant,
  unwrapLinkWrapper,
} from "./meetings.js";
import { isHomePage } from "./meeting-ownership.js";
import { MEETING_PLATFORM_RULE_VERSION } from "./meeting-platforms-version.js";
import { isPrivateUrl } from "./refused-urls.js";

export { MEETING_PLATFORM_RULE_VERSION };

/** How we stand with a platform. The words shown for each are in MEETING_PLATFORM_STATUS_TEXT. */
export const MEETING_PLATFORM_STATUSES = [
  "read", // the loader reads it
  "no_reader", // nothing we saw asks us not to read it; no reader yet
  "in_check", // a reader is built; nothing is loaded until its check passes (UNCHECKED_MEETING_PLATFORMS)
  "robots_disallow", // its robots.txt asks automated readers not to open pages
  "no_access", // our request got a no-access answer
  "no_answer", // our request got no answer
  "not_checked", // we have not read its robots.txt, so that is all we say
] as const;
export type MeetingPlatformStanding = (typeof MEETING_PLATFORM_STATUSES)[number];

/** The Data page's "Do we read it?" cell. */
export const MEETING_PLATFORM_STATUS_TEXT: Readonly<Record<MeetingPlatformStanding, string>> = {
  read: "Yes",
  no_reader: "Not yet",
  in_check: "Not yet",
  robots_disallow: "No",
  no_access: "No",
  no_answer: "Not yet",
  not_checked: "Not yet",
};

export interface MeetingPlatformEntry {
  /** The value in `meetings_platform`; for a platform we read, the loader's own id. */
  id: string;
  name: string;
  status: MeetingPlatformStanding;
  /** Why, in plain words with the date in them; null for a platform we read. */
  reason: string | null;
  /** The day we looked (YYYY-MM-DD). */
  checked_on: string;
  /** What we looked at. */
  source: string;
  /** Other names the data uses for it (essential_locations.vendor). */
  labels: readonly string[];
  /** Its addresses; for a platform we read, meetingTenant decides instead. */
  hosts: RegExp | null;
  /**
   * false: listed on the Data page only. Its addresses in our data did not pass the hand check, so no
   * place gets a line or a directory value for it until they are checked again.
   */
  perPlace?: false;
}

const LOOKED = "2026-12-23";
const ADR_LOOKED = "2026-12-01";
const ROBOTS = "robots.txt, read with our own User-Agent";
const READER = "our own list of meeting readers";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "December 23, 2026" */
export function longDate(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  return `${MONTHS[m! - 1]} ${day}, ${y}`;
}

const read = (id: string, name: string, labels: readonly string[]): MeetingPlatformEntry => ({
  id,
  name,
  status: "read",
  reason: null,
  checked_on: LOOKED,
  source: READER,
  labels,
  hosts: null,
});

/** Every platform, by name (alphabetical, so the order says nothing). */
export const MEETING_PLATFORM_REGISTRY: readonly MeetingPlatformEntry[] = [
  read("agendacenter", "AgendaCenter", ["civicplus"]),
  {
    id: "agendaquick",
    name: "AgendaQuick",
    status: "robots_disallow",
    reason: `On ${longDate(LOOKED)}, its robots.txt asked automated readers not to open its pages, so we do not read it.`,
    checked_on: LOOKED,
    source: `${ROBOTS}, on 2 hosts (one of them lists one address that may be opened)`,
    labels: [],
    hosts: /^(?:[^/]+\.)?(?:destinyhosted|agendaquick)\.com$/i,
  },
  {
    id: "boardbook",
    name: "BoardBook",
    status: "no_reader",
    reason: `As of ${longDate(LOOKED)}, we have not built a reader for it.`,
    checked_on: LOOKED,
    source: READER,
    labels: [],
    hosts: /^(?:[^/]+\.)?boardbook\.org$/i,
  },
  {
    id: "boarddocs",
    name: "BoardDocs",
    status: "no_access",
    reason: `On ${longDate(ADR_LOOKED)}, our request for its robots.txt got a no-access answer (HTTP 403), so we do not read it.`,
    checked_on: ADR_LOOKED,
    source: `${ROBOTS} (docs/adr/0026-meetings-index-depth-trial.md)`,
    labels: ["boarddocs"],
    hosts: /^(?:[^/]+\.)?boarddocs\.com$/i,
    // 3 of 8 places had moved (docs/audits/meeting-platforms-2026-12-23).
    perPlace: false,
  },
  read("civicclerk", "CivicClerk", ["civicclerk"]),
  {
    id: "civicweb",
    name: "CivicWeb",
    status: "robots_disallow",
    reason: `On ${longDate(LOOKED)}, the robots.txt of the CivicWeb sites we looked at asked automated readers not to open any page, so we do not read it.`,
    checked_on: LOOKED,
    source: `${ROBOTS}, on 7 sites (2 more gave no answer)`,
    labels: [],
    hosts: /^[^/]+\.civicweb\.net$/i,
  },
  {
    id: "diligent",
    name: "Diligent Community",
    status: "not_checked",
    reason: `As of ${longDate(LOOKED)}, we have not read its robots.txt or built a reader for it.`,
    checked_on: LOOKED,
    source: "its robots.txt address led to another address, so we did not read one",
    labels: [],
    hosts:
      /^[^/]+\.(?:diligent\.community|community\.diligentoneplatform\.com|community\.highbond\.com|communitybydiligent\.com)$/i,
  },
  read("escribe", "eScribe", ["escribemeetings"]),
  {
    id: "granicus",
    name: "Granicus",
    status: "robots_disallow",
    reason: `On ${longDate(LOOKED)}, the robots.txt of the Granicus sites we looked at asked automated readers not to open any page, so we do not read it.`,
    checked_on: LOOKED,
    source: ROBOTS,
    labels: ["granicus"],
    hosts: /^[^/]+\.granicus\.com$/i,
  },
  {
    id: "heygov",
    name: "HeyGov",
    status: "robots_disallow",
    reason: `On ${longDate(LOOKED)}, the robots.txt of its data service, api.heygov.com, asked automated readers not to open any page, so we link to the government's own meetings page and do not read the meeting list on it.`,
    checked_on: LOOKED,
    source: `${ROBOTS}, at api.heygov.com`,
    labels: [],
    hosts: null, // the list is on the government's own page, so no address names it
  },
  {
    id: "iqm2",
    name: "iQM2",
    status: "in_check",
    reason: `On ${longDate(LOOKED)}, its robots.txt allowed automated readers that wait 60 seconds between pages. We have built a reader and are checking it before we use it.`,
    checked_on: LOOKED,
    source: ROBOTS,
    labels: [],
    hosts: /^[^/]+\.iqm2\.com$/i,
  },
  read("legistar", "Legistar", ["legistar"]),
  read("municode_meetings", "Municode Meetings", []),
  {
    id: "novusagenda",
    name: "NovusAGENDA",
    status: "no_answer",
    reason: `On ${longDate(LOOKED)}, it did not answer our request for its robots.txt, so we do not read it yet.`,
    checked_on: LOOKED,
    source: "requests for robots.txt with our own User-Agent; the connection closed each time",
    labels: ["novusagenda"],
    hosts: /^[^/]+\.novusagenda\.com$/i,
  },
  {
    id: "primegov",
    name: "PrimeGov",
    status: "robots_disallow",
    reason: `On ${longDate(ADR_LOOKED)}, the robots.txt of the PrimeGov sites we looked at asked automated readers not to open any page, so we do not read it.`,
    checked_on: ADR_LOOKED,
    source: `${ROBOTS} (docs/adr/0026-meetings-index-depth-trial.md)`,
    labels: ["primegov"],
    hosts: /^[^/]+\.primegov\.com$/i,
  },
  {
    id: "swagit",
    name: "Swagit",
    status: "no_reader",
    reason: `On ${longDate(LOOKED)}, its robots.txt set no limits on automated readers. We have not built a reader for it yet.`,
    checked_on: LOOKED,
    source: ROBOTS,
    labels: ["swagit"],
    hosts: /^[^/]+\.swagit\.com$/i,
  },
];

const BY_ID = new Map(MEETING_PLATFORM_REGISTRY.map((p) => [p.id, p]));
export const meetingPlatform = (id: string): MeetingPlatformEntry | undefined => BY_ID.get(id);
export const isMeetingPlatformId = (id: unknown): boolean =>
  typeof id === "string" && DIRECTORY_PLATFORM_IDS.includes(id);

/** Words the public text never uses: each reads as blame, or as a claim about someone's motive. */
export const PLAIN_WORDS_AVOIDED: readonly string[] = [
  "refus",
  "block",
  "fail",
  "hid(?:e|es|ing|den)",
  "den(?:y|ies|ied)",
  "forbid",
  "prevent",
  "prohibit",
  "ban(?:s|ned)?",
  "wall",
  "restrict",
  "reject",
  "won't",
  "unfortunately",
  "should",
  "bad(?:ly)?",
  "poor",
  "worse",
  "worst",
  "wrong",
  "they",
  "their",
];
/** The avoided words a text uses (whole words, or word starts for the open-ended ones). */
export function avoidedWordsIn(text: string): string[] {
  return PLAIN_WORDS_AVOIDED.filter((w) =>
    new RegExp(
      `\\b${w}${/^(?:refus|block|fail|forbid|prevent|prohibit|restrict|reject)$/.test(w) ? "" : "\\b"}`,
      "i",
    ).test(text),
  );
}

/** The registry as the Data page shows it (GET /v1/dictionary, `meeting_platforms`). */
export function meetingPlatformDocs() {
  return MEETING_PLATFORM_REGISTRY.map((p) => ({
    id: p.id,
    name: p.name,
    status: p.status,
    read: MEETING_PLATFORM_STATUS_TEXT[p.status],
    reason: p.reason,
    checked_on: p.checked_on,
    source: p.source,
  }));
}

function parse(url: string): URL | null {
  try {
    const u = new URL(unwrapLinkWrapper(url) ?? url);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** The platform an address is on, or null when it is on none we list. */
export function meetingPlatformOf(url: string): MeetingPlatformEntry | null {
  const u = parse(url);
  if (!u) return null;
  const tenant = meetingTenant(u.href);
  if (tenant) return BY_ID.get(tenant.platform) ?? null;
  return MEETING_PLATFORM_REGISTRY.find((p) => p.hosts?.test(u.hostname)) ?? null;
}

/** One recorded video, document or meeting, not the portal that lists them. */
const ITEM_PATH: Readonly<Record<string, RegExp>> = {
  swagit: /^\/(?:play|videos|events)\//i,
  granicus: /^\/(?:MediaPlayer|AgendaViewer|MinutesViewer|DocumentViewer|player|event)\b/i,
  civicweb: /^\/(?:(?:filepro\/)?document\/|Portal\/MeetingInformation)/i,
  novusagenda: /\/(?:Display|MeetingView|CoverSheet)[^/]*$/i,
  iqm2: /\/(?:Detail_|FileOpen|SplitView|MediaPlayer)[^/]*$/i,
  primegov: /^\/(?:viewer|portal\/meeting|public\/CompiledDocument)\b/i,
};

/** The portal's front page for an address on it: never one video, one document or one year. */
function portalFront(id: string, u: URL): string {
  const path = u.pathname;
  switch (id) {
    case "swagit": {
      const view = /^\/views\/\d+/.exec(path);
      if (view) return u.origin + view[0];
      return /^\/(?:play|videos|events|live)\b/i.test(path) ? `${u.origin}/` : u.origin + path;
    }
    case "primegov":
      return (
        u.origin + (/^\/(?:public\/(?!CompiledDocument)|$)/i.test(path) ? path : "/public/portal")
      );
    case "civicweb":
      return ITEM_PATH["civicweb"]!.test(path) ? `${u.origin}/Portal/` : u.href;
    case "novusagenda":
      return ITEM_PATH["novusagenda"]!.test(path) ? `${u.origin}/agendapublic/` : u.href;
    case "iqm2":
      return `${u.origin}/Citizens/Default.aspx`;
    case "diligent":
      return `${u.origin}/Portal/`;
    default:
      return u.href;
  }
}

/** The vendor's own site, not a customer's portal: `www.granicus.com`, `boarddocs.com/`. */
function isVendorSite(id: string, u: URL): boolean {
  if (id === "agendacenter") return false; // it is on the government's own host, often www.
  if (id === "agendaquick" || id === "boardbook") return u.pathname === "/";
  return /^(?:www|info|support|help|blog)\./i.test(u.hostname);
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Census names: "CITY OF RYE", "CONSOLIDATED GOVERNMENT OF ..."; the words after the last "of". */
const bareWords = (name: string) =>
  name.replace(/^.*?\b(?:county|city|town|village|borough|township|government) of\s+/i, "").trim();
const bareName = (name: string) => letters(bareWords(name));

/** A school board's portal, linked from a government's site, holds no meetings of its own. */
const SCHOOL_RE = /\bschools?\b|\bboard of education\b/i;
/** A link to earlier years ("Meetings - BoardDocs (Old)") is not where meetings are posted now. */
const EARLIER_RE = /\bold\b|\barchived\b|\bprior\b/i;

/** Whether a link's words say so; the name comes out first ("Old Lyme Agendas"). */
function namesEarlierYears(label: string, governmentName: string): boolean {
  const place = bareWords(governmentName).toLowerCase();
  return EARLIER_RE.test(place ? label.toLowerCase().replaceAll(place, " ") : label);
}

/** The website is a page on someone else's site (a village's page on its county's). */
function isSubpage(website: string): boolean {
  const u = parse(website);
  return u !== null && !isHomePage(u.href) && !/\/home\/?$/i.test(u.pathname);
}

/** Pages of the governing body or its clerk, where a site links the meetings it holds now. */
const GOVERNING_PAGE_RE =
  /government|clerk|council|commission|board|trustee|supervisor|selectm[ae]n|meeting|agenda|(?:city|town|village)-?_?hall/i;

/**
 * Whether the government's own site points at the portal: a link on its homepage (or the page that
 * is its website) or on a page of the governing body. A portal known only from a web search, or
 * from a leftover link on another department's page or in a document list, is as likely the one it
 * used before: in the first check of 2026-12-23 every place that had moved was found that way
 * (docs/audits/meeting-platforms-2026-12-23).
 */
function linkedByGovernment(loc: MeetingLocation): boolean {
  if (loc.method === "research") return false;
  if (loc.found_on_url === "sitemap") return true; // the site's own list of its pages
  const from = parse(loc.found_on_url ?? "");
  if (!from) return false;
  const website = parse(loc.website_url ?? "");
  const same = (u: URL) => u.pathname.replace(/\/+$/, "").toLowerCase();
  if (isHomePage(from.origin + from.pathname) || (website && same(from) === same(website)))
    return true;
  return GOVERNING_PAGE_RE.test(from.pathname);
}

/** A government's meetings address as essential_locations holds it. */
export interface MeetingLocation {
  url: string;
  /** The text of the link that pointed at it. */
  label: string | null;
  /** How it was found (`research`: a web search), and the page that links to it. */
  method: string | null;
  found_on_url: string | null;
  /** The government's website. */
  website_url: string | null;
}

/**
 * The platform and portal address to show for a located meetings page, or null when it is on no
 * platform we list, is not linked where the government's own site would link its meetings, holds
 * earlier years only, or may be someone else's: a school board's portal, or
 * a portal whose address does not carry the government's name when the link is to one item (a
 * video, a document) or the government's website is a page on another site.
 */
export function platformPortal(
  loc: MeetingLocation,
  governmentName: string,
): { platform: MeetingPlatformEntry; url: string } | null {
  const platform = meetingPlatformOf(loc.url);
  const u = parse(loc.url);
  if (!platform || platform.perPlace === false || !u || SCHOOL_RE.test(loc.label ?? ""))
    return null;
  if (!linkedByGovernment(loc)) return null;
  if (isVendorSite(platform.id, u) || namesEarlierYears(loc.label ?? "", governmentName))
    return null;
  // One Granicus video or agenda does not say which of the site's lists is the portal.
  if (platform.id === "granicus" && ITEM_PATH["granicus"]!.test(u.pathname)) return null;
  if (ITEM_PATH[platform.id]?.test(u.pathname) || isSubpage(loc.website_url ?? "")) {
    const tenant = letters(u.hostname.split(".")[0]!);
    const name = bareName(governmentName);
    if (!name || !tenant.includes(name)) return null;
  }
  const url = platform.status === "read" ? u.href : portalFront(platform.id, u);
  return isPrivateUrl(url) ? null : { platform, url };
}

export interface LocatedPlatform {
  /** The platform of the source we read, else of the located page. */
  platform: MeetingPlatformEntry;
  /** Its portal; null when we read a source there (the sources carry their own address). */
  url: string | null;
  reading: boolean;
}

const MEETINGS_CATEGORY: (typeof ESSENTIAL_CATEGORIES)[number] = "meetings";

/**
 * The platform per government, for at most a page of them. First the sources whose meetings we
 * publish (every one but a `shared` portal; a failed load keeps what it had), the one at
 * the published meetings page, else the first recorded); then the published meetings page; then,
 * when none is confirmed, the best address the crawl or research found that we could not open
 * (`unreadable`: the usual case for a platform whose robots.txt we follow).
 */
export async function locatedMeetingPlatforms(
  db: D1Database,
  governmentIds: readonly string[],
): Promise<Map<string, LocatedPlatform>> {
  const out = new Map<string, LocatedPlatform>();
  if (!governmentIds.length) return out;
  const ids = JSON.stringify(governmentIds);
  const [sources, locations] = await Promise.all([
    db
      .prepare(
        `SELECT s.government_id, s.platform FROM meeting_sources s
         JOIN government_websites w ON w.government_id = s.government_id AND w.status = 'found'
          AND w.candidate_id = s.website_candidate_id
         JOIN essential_locations l ON l.id = s.essential_location_id AND l.verdict = 'confirmed'
         LEFT JOIN government_essentials e ON e.government_id = s.government_id
          AND e.category = ?2 AND e.location_id = s.essential_location_id
         WHERE s.status <> 'shared' AND s.government_id IN (SELECT value FROM json_each(?1))
         ORDER BY e.location_id IS NULL, s.id`,
      )
      .bind(ids, MEETINGS_CATEGORY)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT l.government_id, l.url, l.label, l.method, l.found_on_url, g.name, w.website_url FROM essential_locations l
         JOIN governments g ON g.id = l.government_id
         JOIN government_websites w ON w.government_id = l.government_id AND w.status = 'found'
          AND w.candidate_id = l.website_candidate_id
         LEFT JOIN government_essentials e ON e.government_id = l.government_id
          AND e.category = ?2 AND e.website_candidate_id = l.website_candidate_id
         WHERE l.government_id IN (SELECT value FROM json_each(?1)) AND l.category = ?2
           AND ((e.status = 'found' AND e.location_id = l.id AND l.verdict = 'confirmed')
             OR (COALESCE(e.status, '') <> 'found' AND l.verdict = 'unreadable'))
         ORDER BY l.score DESC, l.id`,
      )
      .bind(ids, MEETINGS_CATEGORY)
      .all<Record<string, unknown>>(),
  ]);
  for (const r of sources.results as { government_id: string; platform: string }[]) {
    const platform = BY_ID.get(r.platform);
    if (platform && !out.has(r.government_id))
      out.set(r.government_id, { platform, url: null, reading: true });
  }
  for (const r of locations.results as unknown as (MeetingLocation & {
    government_id: string;
    name: string;
  })[]) {
    if (out.has(r.government_id)) continue;
    const at = platformPortal(r, r.name);
    if (at) out.set(r.government_id, { ...at, reading: false });
  }
  return out;
}

/** The place page's line, for a government whose meetings are on a platform we do not read. */
export interface PlacePlatform {
  platform: string;
  name: string;
  status: MeetingPlatformStanding;
  line: string;
  url: string;
  checked_on: string;
}

/** The line's words: where the meetings page is, then why we do not read it. */
export function placePlatformLine(p: MeetingPlatformEntry): string {
  return `The meetings page we found for this place is on ${p.name}. ${p.reason ?? ""}`.trim();
}

/** The place page's platform line, or null: no located page, or a platform we read. */
export async function placeMeetingPlatform(
  db: D1Database,
  governmentId: string,
): Promise<PlacePlatform | null> {
  const at = (await locatedMeetingPlatforms(db, [governmentId])).get(governmentId);
  if (!at || at.reading || at.url === null || at.platform.status === "read") return null;
  const { id, name, status, checked_on } = at.platform;
  return {
    platform: id,
    name,
    status,
    line: placePlatformLine(at.platform),
    url: at.url,
    checked_on,
  };
}

/** The loader's platforms (a test keeps the registry's `read` entries equal to it). */
export const READ_PLATFORM_IDS: readonly string[] = MEETING_PLATFORMS.filter(
  (p) => !UNCHECKED_MEETING_PLATFORMS.includes(p),
);
/** Listed on the Data page, never named for one place: the download says so. */
export const TABLE_ONLY_PLATFORM_NAMES: readonly string[] = MEETING_PLATFORM_REGISTRY.filter(
  (p) => p.status !== "read" && (!p.hosts || p.perPlace === false),
).map((p) => p.name);

/** Every value `meetings_platform` can take. */
export const DIRECTORY_PLATFORM_IDS: readonly string[] = MEETING_PLATFORM_REGISTRY.filter(
  (p) => p.status === "read" || (p.hosts && p.perPlace !== false),
).map((p) => p.id);
