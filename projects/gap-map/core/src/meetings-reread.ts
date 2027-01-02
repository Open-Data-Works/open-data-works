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
  LINK_CHECK_MAX_AGE_DAYS,
  httpUrl,
  latestLinkChecks,
  nothingNew,
  withPublishDecisions,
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
export const UNCHECKED_LINKS_PAGE = 1_000;

export interface UncheckedLinks {
  /** Each row that waits for link checks only, with the links to ask: it needs them all. */
  rows: { government_id: string; urls: string[] }[];
  /** Sites (siteHostOf) among these rows' links that a link check has asked before. */
  asked: string[];
  /** Where the next page starts; null on the last. */
  next: { gov: string; id: number } | null;
}

/**
 * The current rows that do not show now and would if their waiting links worked. A link waits when it
 * was never checked, its check is too old for a read document's row, or the check said nothing
 * (nothingNew). Both questions go to the publish gate itself (withPublishDecisions), so a row held
 * for another reason (a wrong date, a scan, a link robots.txt closes) costs no site a request.
 */
export async function uncheckedLinks(
  db: D1Database,
  after: { gov: string; id: number },
  now: Date = new Date(),
  limit: number = UNCHECKED_LINKS_PAGE,
): Promise<UncheckedLinks> {
  const { items, more } = await listPageExtractionsByGovernment(db, after, limit);
  const urlsOf = (r: (typeof items)[number]) => [
    ...new Set([r.agenda_url, r.minutes_url, r.video_url].filter((u) => u !== null)),
  ];
  const checks = await latestLinkChecks(db, items.flatMap(urlsOf));
  const waits = (url: string, maxAgeDays: number): boolean => {
    if (httpUrl(url) === null) return false; // can be neither asked nor recorded
    const c = checks.get(url);
    const oldest = new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString();
    return !c || c.checkedAt < oldest || (c.status === "unknown" && nothingNew(c.reason ?? ""));
  };
  const some = items.filter((r) => urlsOf(r).some((u) => waits(u, LINK_CHECK_MAX_AGE_DAYS)));
  let hidden = (await withPublishDecisions(db, some, now, checks)).filter(
    (r) => !r.publish.reading,
  );
  const rows: UncheckedLinks["rows"] = [];
  // The older check is enough for a row whose documents nobody opened: its links are not asked again.
  for (const maxAgeDays of [LABELLED_LINK_MAX_AGE_DAYS, LINK_CHECK_MAX_AGE_DAYS]) {
    const answered = new Map(checks);
    for (const url of hidden.flatMap(urlsOf))
      if (waits(url, maxAgeDays))
        answered.set(url, { status: "live", reason: "ok", checkedAt: now.toISOString() });
    const shown = new Set(
      (await withPublishDecisions(db, hidden, now, answered))
        .filter((r) => r.publish.reading)
        .map((r) => r.id),
    );
    for (const r of hidden) {
      if (!shown.has(r.id)) continue;
      const { links } = r.publish;
      // The gate drops these whatever their check says.
      const needed = (["agenda", "minutes", "video"] as const)
        .filter((k) => links[k] !== "page" && links[k] !== "contradicts")
        .map((k) => r[`${k}_url`])
        .filter((u) => u !== null && waits(u, maxAgeDays));
      rows.push({ government_id: r.government_id, urls: [...new Set(needed)] as string[] });
    }
    hidden = hidden.filter((r) => !shown.has(r.id));
  }
  const last = items.at(-1);
  return {
    rows,
    asked: [...new Set([...checks.keys()].map(siteHostOf))].filter((s) => s !== null),
    next: more && last ? { gov: last.government_id, id: last.id } : null,
  };
}

/**
 * What one run asks, in order: the links it found itself, then the rest, sites and each site's links
 * in an order that is new each day. An answer that says nothing (nothingNew) is not recorded, so in a
 * fixed order the same silent links would take every day's first places; ordered by link alone,
 * silent sites with many links would. For the same reason a site not in `asked` has one link a day.
 */
export function uncheckedOrder(
  found: Iterable<string>,
  waiting: Iterable<string>,
  asked: ReadonlySet<string | null>,
  day: string,
): string[] {
  const place = (text: string): number => {
    let h = 0x811c9dc5; // FNV-1a
    for (const c of `${day} ${text}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    // FNV alone leaves two days' orders alike for addresses that differ at the end only.
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
    return (h ^ (h >>> 16)) >>> 0;
  };
  const first = new Set(found);
  const rest = [...new Set(waiting)]
    .filter((url) => !first.has(url))
    .map((url) => ({ url, site: place(siteHostOf(url) ?? ""), link: place(url) }))
    .sort((a, b) => a.site - b.site || a.link - b.link || (a.url < b.url ? -1 : 1));
  const met = new Set<string | null>();
  return [...first, ...rest.map((r) => r.url)].filter((url) => {
    const site = siteHostOf(url);
    if (asked.has(site)) return true;
    return !met.has(site) && met.add(site).size > 0;
  });
}
