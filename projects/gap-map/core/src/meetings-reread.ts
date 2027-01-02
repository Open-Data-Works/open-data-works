/**
 * Reading own-site meetings pages again (scripts/meetings-page-reread.mjs, every day): a page is
 * sent back to verification once in REREAD_CYCLE_DAYS, the normal way (requeueLocations: it stays
 * confirmed and published while it waits, and only a definite answer changes that). The verify cron
 * fetches it with its own etiquette and stores the new copy; the next run reads that copy
 * (extractStateMeetingPages with location_ids). No page is fetched here.
 *
 * A row shows only once its links were checked, and one run cannot ask them all: what still waits is
 * worked out from the rows each day (uncheckedLinks), so no link depends on the run that found it.
 * @module
 */
import {
  MEETINGS_PAGE_EXTRACT_FLOW,
  PUBLIC_PAGE_VERSIONS_SQL,
  SUBPAGE_READ_FLOW,
  listPageExtractionsByGovernment,
} from "./meetings-page.js";
import { ESSENTIALS_REQUEUE_FLOW } from "./essentials-verify.js";
import { meetingTenant } from "./meetings.js";
import {
  LABELLED_LINK_MAX_AGE_DAYS,
  httpUrl,
  latestLinkChecks,
  publishableMeeting,
} from "./meetings-links.js";
import { siteHostOf } from "./site-refusals.js";

/** Each page is asked for again once in this many days. */
export const REREAD_CYCLE_DAYS = 21;
/** Pages sent in one run: some 16,700 pages (2026-12-23) over the cycle. */
export const REREAD_SEND_MAX = 800;
/** New copies read in one run. */
export const REREAD_READ_MAX = 1500;
/** `flow_runs.method` of a page this sent back. */
export const REREAD_REASON = "meetings-reread";

export interface RereadWork {
  /** Pages past the cycle, whether or not they fit in this run. */
  due: number;
  /** Locations to send back to verification now. */
  send: number[];
  /** Locations whose stored copy is newer than our last read of it. */
  read: number[];
}

/**
 * What one run does. The governments whose latest meeting is oldest come first (chief, 2026-12-23),
 * then the pages that never gave one; a page read again leaves the queue for a whole cycle, so a
 * dead page takes no other's turn. Only pages the extractor has read before: a page's first read is
 * meetings-extract.mjs. Left out: a platform's page (the loader reads those) and one whose rows came
 * from the pages one step below it (meetings-subpages.mjs reads those).
 */
export async function rereadWork(db: D1Database, now: Date = new Date()): Promise<RereadWork> {
  const { results } = await db
    .prepare(
      `SELECT el.id, el.url, el.verified_at,
              (SELECT MAX(r.ran_at) FROM flow_runs r
               WHERE r.flow = ?1 AND r.subject_id = el.government_id AND r.method IN (${PUBLIC_PAGE_VERSIONS_SQL})
                 AND json_extract(r.detail, '$.location_id') = el.id) read_at,
              (SELECT MAX(r.ran_at) FROM flow_runs r
               WHERE r.flow = ?3 AND r.subject_id = el.government_id AND r.method = ?4
                 AND json_extract(r.detail, '$.location_id') = el.id) sent_at,
              EXISTS (SELECT 1 FROM flow_runs r
                      WHERE r.flow = ?2 AND r.subject_id = el.government_id AND r.method IN (${PUBLIC_PAGE_VERSIONS_SQL})
                        AND r.status = 'extracted'
                        AND json_extract(r.detail, '$.location_id') = el.id) by_subpages,
              (SELECT p.meeting_date FROM page_meeting_extractions p
                 INDEXED BY idx_page_meeting_extractions_gov
               WHERE p.government_id = el.government_id AND p.meeting_date <= ?5
               ORDER BY p.meeting_date DESC LIMIT 1) latest
       FROM essential_locations el
       JOIN government_websites gw ON gw.government_id = el.government_id AND gw.status = 'found'
         AND gw.candidate_id = el.website_candidate_id
       WHERE el.category = 'meetings' AND el.verdict = 'confirmed' AND el.host_kind = 'own_site'
         AND el.verified_at IS NOT NULL AND el.evidence_r2_key IS NOT NULL
       ORDER BY latest IS NULL, latest, el.id`,
    )
    .bind(
      MEETINGS_PAGE_EXTRACT_FLOW,
      SUBPAGE_READ_FLOW,
      ESSENTIALS_REQUEUE_FLOW,
      REREAD_REASON,
      now.toISOString().slice(0, 10),
    )
    .all<{
      id: number;
      url: string;
      verified_at: string;
      read_at: string | null;
      sent_at: string | null;
      by_subpages: number;
    }>();
  const pages = results.filter(
    (r) => r.read_at !== null && r.by_subpages === 0 && meetingTenant(r.url) === null,
  );
  const cycle = new Date(now.getTime() - REREAD_CYCLE_DAYS * 86_400_000).toISOString();
  // A page that could not be read keeps its old date (recheckWaits): it waits a cycle all the same.
  const due = pages.filter((r) => r.verified_at < cycle && (r.sent_at ?? "") < cycle);
  const fresh = pages.filter((r) => r.verified_at > r.read_at!);
  return {
    due: due.length,
    send: due.slice(0, REREAD_SEND_MAX).map((r) => r.id),
    read: fresh.slice(0, REREAD_READ_MAX).map((r) => r.id),
  };
}

/** Rows one GET /admin/meetings/unchecked-links looks at. */
export const UNCHECKED_LINKS_PAGE = 2_000;

export interface UncheckedLinks {
  /** Links that alone keep a row from showing, with the row's government. */
  links: { government_id: string; url: string }[];
  /** Sites (siteHostOf) among these rows' links that a link check has asked before. */
  asked: string[];
  /** Where the next page starts; null on the last. */
  next: { gov: string; id: number } | null;
}

/**
 * The links that current rows wait for: never checked, or checked too long ago to show under any
 * label. Left out is a link whose check would show nothing: its row has a date that cannot be right,
 * no agenda or minutes to show, or another link that was checked and could not be judged.
 */
export async function uncheckedLinks(
  db: D1Database,
  after: { gov: string; id: number },
  now: Date = new Date(),
  limit: number = UNCHECKED_LINKS_PAGE,
): Promise<UncheckedLinks> {
  const { items, more } = await listPageExtractionsByGovernment(db, after, limit);
  const urlsOf = (r: (typeof items)[number]) =>
    ({ agenda: r.agenda_url, minutes: r.minutes_url, video: r.video_url }) as const;
  const all = items.flatMap((r) => Object.values(urlsOf(r)).filter((u) => u !== null));
  const checks = await latestLinkChecks(db, all);
  const links = new Map<string, string>();
  for (const r of items) {
    const p = publishableMeeting(r, checks, now, LABELLED_LINK_MAX_AGE_DAYS);
    const standings = Object.values(p.links);
    if (p.withheld === "wrong_date" || standings.includes("unknown")) continue;
    if (!(p.agendaUrl ?? p.minutesUrl)) continue;
    const waiting = (["agenda", "minutes", "video"] as const)
      .filter((k) => p.links[k] === "unchecked" || p.links[k] === "stale")
      .map((k) => urlsOf(r)[k]!);
    if (waiting.some((u) => httpUrl(u) === null)) continue;
    for (const u of waiting) links.set(u, r.government_id);
  }
  const last = items.at(-1);
  return {
    links: [...links].map(([url, government_id]) => ({ government_id, url })),
    asked: [...new Set([...checks.keys()].map(siteHostOf))].filter((s) => s !== null),
    next: more && last ? { gov: last.government_id, id: last.id } : null,
  };
}

/**
 * The order one run asks in: the links it found itself, then the rest in an order that is new each
 * day. An answer that says nothing (nothingNew) is not recorded, so in a fixed order the same silent
 * links would take every day's first places.
 */
export function uncheckedOrder(
  found: Iterable<string>,
  waiting: Iterable<string>,
  day: string,
): string[] {
  const first = new Set(found);
  const place = (url: string): number => {
    let h = 0x811c9dc5; // FNV-1a
    for (const c of `${day} ${url}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    // FNV alone leaves two days' orders alike for addresses that differ at the end only.
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  };
  const rest = [...new Set(waiting)]
    .filter((u) => !first.has(u))
    .map((u) => [place(u), u] as const);
  rest.sort(([a, x], [b, y]) => a - b || (x < y ? -1 : 1));
  return [...first, ...rest.map(([, u]) => u)];
}
