// Re-discovery of meeting platforms for governments whose governing body went quiet in the
// sources we read (meetings-stale.ts): read the government's homepage (and its own-site meetings
// pages) for links into a platform the loader reads (`meetingTenant`: Legistar, CivicClerk,
// eScribe, AgendaCenter) that is not yet one of its sources. Each one is proposed through the
// essentials research path (POST /admin/essentials/research: a `pending` meetings location with
// the page that links it as evidence), so verification judges it and the source refresh turns a
// confirmed one into a meeting source, as for any other location. Nothing here writes; the script
// (scripts/meetings-rediscover.mjs) fetches politely and posts.
import { withoutRefusing } from "./site-refusals.js";
import { extractOutboundLinksWithText } from "./html.js";
import {
  MEETING_PLATFORMS,
  MEETING_PLATFORM_VENDOR,
  PLATFORM_URL_MARKER,
  UNCHECKED_MEETING_PLATFORMS,
  bareHost,
  meetingTenant,
} from "./meetings.js";
import type { MeetingPlatform } from "./meetings.js";
import type { GoverningStaleness } from "./meetings-stale.js";
import { VENDOR_FINGERPRINTS } from "./vendors.js";
import { isPrivateUrl } from "./refused-urls.js";

/** What re-discovery found for one government (the script's report; completeness-tested). */
export const REDISCOVERY_OUTCOMES = [
  "new_platform", // a link into a platform we read that is not yet a source: proposed
  "other_platform", // no new platform we read, but a link into a meetings platform we do not read
  "known_platforms_only", // links only into platforms it already has as sources
  "no_platform_link", // pages read, no link into a platform we read
  "unreachable", // no page could be read (HTTP error, no answer)
  "blocked", // robots.txt or a wall refused every page: never worked around
] as const;
export type RediscoveryOutcome = (typeof REDISCOVERY_OUTCOMES)[number];

/**
 * Pages read per government: its homepage plus at most this many own-site meetings pages. The
 * stale source's own page counts (an AgendaCenter that says "agendas have moved to ...").
 */
export const MAX_REDISCOVERY_MEETING_PAGES = 3;
/** Governments one queue page lists. */
export const MAX_REDISCOVERY_QUEUE = 200;
/**
 * Most stale governments one read lists: more than the governments with a meeting source (~3,050 on
 * 2026-12-22), so a scan reads its whole list in one call. Every stale read classifies every
 * government (governingStaleness reads ~940k rows) whatever its page size, and offsets into a list
 * recomputed per page skip a government when one before it stops being stale.
 */
export const MAX_STALE_REDISCOVERY_QUEUE = 5000;

/**
 * Which governments the queue lists (`GET /admin/meetings/rediscover-queue?scope=`):
 * `stale` — flagged by meetings-stale.ts (a governing body gone quiet in the sources we read, or
 * a source that answers but holds no meeting);
 * `no_source` — a found website and no meeting source at all (discovery: the first platform).
 */
export const REDISCOVERY_SCOPES = ["stale", "no_source"] as const;
export type RediscoveryScope = (typeof REDISCOVERY_SCOPES)[number];

/**
 * Meetings platforms the loader does not read, by link: the layer-2 vendor list for meetings
 * (vendors.ts) less those we read, plus hosts seen on governments' meetings pages that the
 * vendor list does not name. Only says why a government stays stale; nothing is proposed. Each
 * label must have an entry in meeting-platforms.ts, the public registry (tested).
 */
const READ_VENDOR_LABELS = new Set<string>(Object.values(MEETING_PLATFORM_VENDOR));
/** meetingTenant, for the platforms we load: one still waiting for its hand check is not read yet. */
function loadedTenant(url: string): ReturnType<typeof meetingTenant> {
  const t = meetingTenant(url);
  return t && UNCHECKED_MEETING_PLATFORMS.includes(t.platform) ? null : t;
}
export const UNREAD_MEETING_PLATFORMS: readonly { label: string; re: RegExp }[] = [
  ...VENDOR_FINGERPRINTS.meetings
    .filter((v) => !READ_VENDOR_LABELS.has(v.label))
    .map((v) => ({ label: v.label, re: new RegExp(v.pattern, "i") })),
  ...UNCHECKED_MEETING_PLATFORMS.map((p) => ({
    label: MEETING_PLATFORM_VENDOR[p],
    re: new RegExp(PLATFORM_URL_MARKER[p], "i"),
  })),
  { label: "civicweb", re: /\.civicweb\.net/i },
  {
    label: "diligent",
    re: /\.(?:diligent\.community|community\.(?:diligentoneplatform|highbond)\.com|communitybydiligent\.com)/i,
  },
  { label: "boardbook", re: /boardbook\.org/i },
  { label: "agendaquick", re: /(?:agendaquick|destinyhosted)\.com/i },
];

/** Labels of the meetings platforms we do not read that a page links to (each once, sorted). */
export function unreadPlatformsOn(html: string, pageUrl: string): string[] {
  const out = new Set<string>();
  for (const l of extractOutboundLinksWithText(html, pageUrl)) {
    if (loadedTenant(l.url)) continue;
    for (const v of UNREAD_MEETING_PLATFORMS) if (v.re.test(l.url)) out.add(v.label);
  }
  return [...out].sort();
}

/**
 * The address to propose for a tenant: the platform's own front page for it, not whichever deep
 * link the page had (a meeting's media page, a calendar filtered to one year), so verification
 * judges the portal.
 */
export function platformPortalUrl(platform: MeetingPlatform, tenant: string): string {
  switch (platform) {
    case "civicclerk":
      return `https://${tenant}.portal.civicclerk.com/`;
    case "legistar":
      return `https://${tenant}.legistar.com/Calendar.aspx`;
    case "escribe":
      return `https://${tenant}.escribemeetings.com/`;
    case "municode_meetings":
      return `https://${tenant}.municodemeetings.com/`;
    case "iqm2":
      return `https://${tenant}.iqm2.com/Citizens/Calendar.aspx`;
    case "agendacenter":
      return `${tenant}/AgendaCenter`;
  }
}

/** A link into a platform we read, as found on one page. */
export interface PlatformLink {
  platform: MeetingPlatform;
  tenant: string;
  /** The link as the page has it (absolute). */
  url: string;
  /** Its visible text. */
  text: string;
  /** The page it was found on. */
  foundOn: string;
}

/** platform|tenant, with an AgendaCenter tenant keyed by its bare host (www and apex are one). */
export function platformKey(platform: MeetingPlatform, tenant: string): string {
  return `${platform}|${platform === "agendacenter" ? (bareHost(tenant) ?? tenant) : tenant.toLowerCase()}`;
}

/** Every link on a page into a platform we read, one per tenant (the first seen). */
export function platformLinksOn(html: string, pageUrl: string): PlatformLink[] {
  const out = new Map<string, PlatformLink>();
  for (const l of extractOutboundLinksWithText(html, pageUrl)) {
    const t = loadedTenant(l.url);
    if (!t) continue;
    const key = platformKey(t.platform, t.tenant);
    if (!out.has(key)) out.set(key, { ...t, url: l.url, text: l.text, foundOn: pageUrl });
  }
  return [...out.values()];
}

/**
 * The links worth proposing: tenants the government has no source for, and AgendaCenter only on
 * its own website's host (refreshMeetingSources skips any other: a county's AgendaCenter its towns
 * link to lists the county's boards). One per tenant, in the order found.
 */
export function newPlatformLinks(
  links: readonly PlatformLink[],
  known: readonly { platform: string; tenant: string }[],
  websiteUrl: string,
): PlatformLink[] {
  const have = new Set(
    known
      .filter((k): k is { platform: MeetingPlatform; tenant: string } =>
        (MEETING_PLATFORMS as readonly string[]).includes(k.platform),
      )
      .map((k) => platformKey(k.platform, k.tenant)),
  );
  const site = bareHost(websiteUrl);
  const out = new Map<string, PlatformLink>();
  for (const l of links) {
    const key = platformKey(l.platform, l.tenant);
    if (have.has(key) || out.has(key)) continue;
    if (l.platform === "agendacenter" && bareHost(l.tenant) !== site) continue;
    out.set(key, l);
  }
  return [...out.values()];
}

/** One government re-discovery reads (the queue route's item). */
export interface RediscoveryTarget {
  government_id: string;
  name: string;
  state: string;
  population: number | null;
  website_url: string;
  website_candidate_id: number;
  /** Its meeting sources (any status). */
  sources: { platform: string; tenant: string }[];
  /**
   * Confirmed own-site meetings pages (an own-site AgendaCenter included), at most
   * MAX_REDISCOVERY_MEETING_PAGES, the homepage left out (always read).
   */
  pages: string[];
  governing_latest: string | null;
  other_latest: string | null;
  /** Why it is listed: its staleness reason, or `no_source` (scope no_source). */
  reason: GoverningStaleness["reason"] | "no_source";
}

/** What rediscoveryTargets needs of each listed government. */
type ListedGovernment = Pick<
  RediscoveryTarget,
  "government_id" | "name" | "state" | "population" | "governing_latest" | "other_latest" | "reason"
>;

/**
 * The flagged governments re-discovery reads, with what it needs: the current website and its
 * candidate id (the research route checks it), existing sources, own-site meetings pages. Without
 * those whose website refused us (site-refusals.ts).
 */
export async function rediscoveryTargets(
  db: D1Database,
  flagged: readonly ListedGovernment[],
): Promise<RediscoveryTarget[]> {
  const out: RediscoveryTarget[] = [];
  for (let i = 0; i < flagged.length; i += 50) {
    const chunk = flagged.slice(i, i + 50);
    const ids = chunk.map((f) => f.government_id);
    const marks = ids.map(() => "?").join(",");
    const [sites, sources, pages] = await db.batch<Record<string, unknown>>([
      db
        .prepare(
          `SELECT government_id, website_url, candidate_id FROM government_websites
           WHERE status = 'found' AND website_url IS NOT NULL AND candidate_id IS NOT NULL
             AND government_id IN (${marks})`,
        )
        .bind(...ids),
      db
        .prepare(
          `SELECT government_id, platform, tenant FROM meeting_sources
           WHERE government_id IN (${marks}) ORDER BY id`,
        )
        .bind(...ids),
      db
        .prepare(
          `SELECT el.government_id, el.url FROM essential_locations el
           JOIN government_websites gw ON gw.government_id = el.government_id
            AND gw.status = 'found' AND gw.candidate_id = el.website_candidate_id
           WHERE el.category = 'meetings' AND el.verdict = 'confirmed'
             AND el.host_kind = 'own_site' AND el.government_id IN (${marks})
           ORDER BY el.id`,
        )
        .bind(...ids),
    ]);
    const site = new Map(
      (
        sites!.results as { government_id: string; website_url: string; candidate_id: number }[]
      ).map((r) => [r.government_id, r]),
    );
    const srcOf = new Map<string, { platform: string; tenant: string }[]>();
    for (const r of sources!.results as {
      government_id: string;
      platform: string;
      tenant: string;
    }[]) {
      const list = srcOf.get(r.government_id) ?? [];
      list.push({ platform: r.platform, tenant: r.tenant });
      srcOf.set(r.government_id, list);
    }
    const pagesOf = new Map<string, string[]>();
    for (const r of pages!.results as { government_id: string; url: string }[]) {
      if (r.url === site.get(r.government_id)?.website_url) continue; // read anyway
      const list = pagesOf.get(r.government_id) ?? [];
      if (list.length < MAX_REDISCOVERY_MEETING_PAGES && !list.includes(r.url)) list.push(r.url);
      pagesOf.set(r.government_id, list);
    }
    for (const f of chunk) {
      const s = site.get(f.government_id);
      if (!s) continue; // no current website: nothing to read
      out.push({
        government_id: f.government_id,
        name: f.name,
        state: f.state,
        population: f.population,
        website_url: s.website_url,
        website_candidate_id: s.candidate_id,
        sources: srcOf.get(f.government_id) ?? [],
        pages: pagesOf.get(f.government_id) ?? [],
        governing_latest: f.governing_latest,
        other_latest: f.other_latest,
        reason: f.reason,
      });
    }
  }
  return withoutRefusing(
    db,
    out,
    (t) => t.government_id,
    (t) => [t.website_url, ...t.pages],
  );
}

/** Active governments with a found website and no meeting source (any status) of any platform. */
const NO_SOURCE_FROM = `FROM government_websites gw
  JOIN governments g ON g.id = gw.government_id AND g.is_active = 1
  WHERE gw.status = 'found' AND gw.website_url IS NOT NULL AND gw.candidate_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM meeting_sources ms WHERE ms.government_id = gw.government_id)`;

/**
 * Where the next page of scope `no_source` starts: the last listed government's population (or
 * `null`) and id, as `<population|null>:<id>`. Keyset, not offset: governments leave the queue
 * while a run goes on (another lane adds a source), and an offset would then skip the ones that
 * moved up.
 */
export function discoveryCursor(population: number | null, governmentId: string): string {
  return `${population ?? "null"}:${governmentId}`;
}

/** A cursor from discoveryCursor, or null when it is not one. */
export function parseDiscoveryCursor(
  raw: string,
): { population: number | null; government_id: string } | null {
  const m = /^(null|\d{1,10}):([0-9A-Za-z_-]{1,40})$/.exec(raw);
  if (!m) return null;
  return { population: m[1] === "null" ? null : Number(m[1]), government_id: m[2]! };
}

/**
 * One page of scope `no_source`, most populous first (unknown population last, then by id): what
 * re-discovery reads for a government that has no meeting source yet. `after` is the previous
 * page's `next_cursor` (none for the first page); `total` counts the whole queue now, on the first
 * page only (null on the others).
 */
export async function discoveryTargets(
  db: D1Database,
  opts: { after?: { population: number | null; government_id: string }; limit: number },
): Promise<{ total: number | null; items: RediscoveryTarget[]; next_cursor: string | null }> {
  const a = opts.after;
  const [keyset, keyBinds]: [string, unknown[]] = !a
    ? ["", []]
    : a.population === null
      ? ["AND g.population IS NULL AND g.id > ?", [a.government_id]]
      : [
          `AND (g.population IS NULL OR g.population < ?
                OR (g.population = ? AND g.id > ?))`,
          [a.population, a.population, a.government_id],
        ];
  // The count reads the whole queue (about 50k rows, 2026-12-21): only the first page pays it, so
  // a 2,500-government chunk does not read it 13 times (the run overloaded D1).
  const page = db
    .prepare(
      `SELECT g.id AS government_id, g.name, g.state, g.population ${NO_SOURCE_FROM} ${keyset}
         ORDER BY g.population IS NULL, g.population DESC, g.id LIMIT ?`,
    )
    .bind(...keyBinds, opts.limit);
  const [rows, count] = a
    ? [await page.all<Record<string, unknown>>(), null]
    : await db.batch<Record<string, unknown>>([
        page,
        db.prepare(`SELECT COUNT(*) AS n ${NO_SOURCE_FROM}`),
      ]);
  const total = count ? Number((count.results[0] as { n: number } | undefined)?.n ?? 0) : null;
  const listed = (
    rows.results as {
      government_id: string;
      name: string;
      state: string;
      population: number | null;
    }[]
  ).map((r) => ({
    ...r,
    governing_latest: null,
    other_latest: null,
    reason: "no_source" as const,
  }));
  // Listed rows, not returned items, set the cursor: rediscoveryTargets drops a government whose
  // website changed between the two reads, and the next page must still start after it.
  const last = listed[listed.length - 1];
  const items = await rediscoveryTargets(db, listed);
  return {
    total,
    items,
    next_cursor:
      last && listed.length === opts.limit
        ? discoveryCursor(last.population, last.government_id)
        : null,
  };
}

/** The research file entry (POST /admin/essentials/research) proposing one link. */
export function rediscoveryResearchItem(
  target: Pick<RediscoveryTarget, "government_id" | "website_candidate_id" | "governing_latest"> &
    Partial<Pick<RediscoveryTarget, "reason">>,
  link: PlatformLink,
): {
  government_id: string;
  website_candidate_id: number;
  category: "meetings";
  url: string;
  evidence: { url: string; note: string }[];
  note: string;
} {
  const shown = link.text ? ` ("${link.text.slice(0, 120)}")` : "";
  // The link as the page has it, unless it carries an address or a token (refused-urls.ts): the
  // research file is stored byte for byte.
  const linked = isPrivateUrl(link.url) ? platformPortalUrl(link.platform, link.tenant) : link.url;
  return {
    government_id: target.government_id,
    website_candidate_id: target.website_candidate_id,
    category: "meetings",
    url: platformPortalUrl(link.platform, link.tenant),
    evidence: [
      {
        url: link.foundOn,
        note: `This page links ${linked}${shown}, a ${link.platform} meetings portal not yet read for this government.`,
      },
    ],
    note:
      target.reason === "no_source"
        ? "Platform discovery (scripts/meetings-rediscover.mjs --scope no_source): no meeting " +
          "source yet for this government."
        : target.reason === "source_empty"
          ? "Platform re-discovery (scripts/meetings-rediscover.mjs): a meeting source answers, " +
            "but no meeting was loaded from it (only the loaded window is read)."
          : `Platform re-discovery (scripts/meetings-rediscover.mjs): the governing body's latest ` +
            `meeting in the sources read is ${target.governing_latest ?? "none"}.`,
  };
}

/**
 * Proposals split into research files the route accepts: it refuses a file that names one
 * government and category twice, so a government's second link goes in the second file, and so
 * on; each file holds at most `max` items.
 */
export function researchFiles<T extends { government_id: string; category: string }>(
  items: readonly T[],
  max: number,
): T[][] {
  const rounds: T[][] = [];
  const seen = new Map<string, number>();
  for (const it of items) {
    const key = `${it.government_id}|${it.category}`;
    const round = seen.get(key) ?? 0;
    seen.set(key, round + 1);
    (rounds[round] ??= []).push(it);
  }
  return rounds.flatMap((r) => {
    const out: T[][] = [];
    for (let i = 0; i < r.length; i += max) out.push(r.slice(i, i + max));
    return out;
  });
}
