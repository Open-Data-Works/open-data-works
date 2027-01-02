/**
 * Which pages one step below a government's meetings page to read. Many own-site meetings pages are
 * hubs: a link per year ("2026 Agendas"), per board, or per meeting, with no dated document on the
 * page itself, so extractPageMeetings (meetings-page.ts) finds nothing. `meetingSubpages` picks the
 * few links most likely to list dated agendas and minutes; `listUndatedPages` says which stored
 * pages to try; `recordSubpageRead` stores what scripts/meetings-subpages.mjs read and extracts it.
 *
 * Linear parsing: indexOf scans and bounded regexes over a bounded slice of site-supplied HTML, as
 * in meetings-page.ts.
 * @module
 */
import {
  MAX_PAGE_HTML,
  MEETINGS_PAGE_EXTRACT_FLOW,
  PAGE_EXTRACTOR_VERSION,
  PUBLIC_PAGE_VERSIONS_SQL,
  SUBPAGE_READ_FLOW,
  extractPageMeetings,
  insertRows,
  sha256Hex,
} from "./meetings-page.js";
import type { PageMeeting } from "./meetings-page.js";
import { recordFlowRun } from "./flow-runs.js";
import { pageBaseUrl } from "./html.js";
import { refusedUrl } from "./refused-urls.js";

/** Subpages read per meetings page, at most. */
export const MAX_MEETING_SUBPAGES = 2;
const MAX_LINKS = 5_000;
const MAX_LINK_HTML = 4_000;
const MAX_LABEL = 120;
const EARLIEST_YEAR = 2000;
/** Path words that count as naming the page: its last few. */
const PATH_WORDS = 8;

const FILE_RE = /\.(?:pdf|docx?|xlsx?|rtf|jpe?g|png|mp[34]|zip|ics)$/i;
const SKIPPED_PATH_RE =
  /\/(?:documentcenter|download|viewfile|wp-content|login|page\/\d{1,4}|tag|author)\b/i;
const KIND_RE = /\b(?:agendas?|minutes|meetings?|packets?)\b/i;
/** A label about something else, even if it says "meeting": a schedule, a video, a budget hearing. */
const OTHER_RE =
  /budget|audit|ordinance|resolution|newsletter|election|calendar|schedule|tax|holiday|permit|bids?\b|rfp|news\b|event|financ|report|fire|librar|video|notice|hearing|watch|livestream|streaming/i;
const GOVERNING_BODY_RE =
  /\b(?:council|commission(?:ers)?|board of (?:trustees|supervisors|selectmen|commissioners|aldermen)|(?:town|village|township|city|select|county|supervisors?|trustees?) ?(?:board|meetings?|council|commission)|trustees|supervisors|aldermen|selectboard)\b/i;
const OTHER_BOARD_RE =
  /planning|zoning|park|appeal|library|cemetery|sewer|water|historic|econom|development|committee|authority/i;
const BARE_YEAR_RE = /^(?:archives? ?)?20\d\d(?: ?(?:archives?|year))?$/i;
const DATED_RE =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b\.? \d{1,2}\b|\b\d{1,2}[/. -]\d{1,2}[/. -](?:20)?\d\d\b|\b20\d\d[ -]\d\d[ -]\d\d\b/i;

/** Why a subpage is worth reading, best first. */
export const SUBPAGE_KINDS = [
  "year",
  "governing_body",
  "list",
  "next_year",
  "dated",
  "other_board",
] as const;
export type SubpageKind = (typeof SUBPAGE_KINDS)[number];

export interface MeetingSubpage {
  url: string;
  label: string;
  kind: SubpageKind;
}

/** `html` without the named elements, contents included; an unclosed one ends the page. */
function withoutElements(html: string, names: readonly string[]): string {
  let out = html;
  for (const name of names) {
    const lower = out.toLowerCase();
    const open = `<${name}`;
    const close = `</${name}`;
    const parts: string[] = [];
    let from = 0;
    for (;;) {
      const at = lower.indexOf(open, from);
      if (at < 0) break;
      // "<nav" also opens "<navigation-menu>": only the element itself is cut.
      if (/[a-z0-9-]/.test(lower[at + open.length] ?? "")) {
        parts.push(out.slice(from, at + open.length));
        from = at + open.length;
        continue;
      }
      parts.push(out.slice(from, at), " ");
      const end = lower.indexOf(close, at);
      from = end < 0 ? out.length : end + close.length + 1;
    }
    parts.push(out.slice(from));
    out = parts.join("");
  }
  return out;
}

interface Anchor {
  tag: string;
  href: string;
  label: string;
}

function textOf(html: string): string {
  return html
    .replace(/<[^>]{0,2000}>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8211;|&ndash;/g, "-")
    .replace(/&#x?[0-9a-f]{1,6};|&[a-z]{1,10};/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function anchors(html: string): Anchor[] {
  const out: Anchor[] = [];
  const lower = html.toLowerCase();
  let at = 0;
  while (out.length < MAX_LINKS) {
    at = lower.indexOf("<a", at);
    if (at < 0) break;
    const gt = html.indexOf(">", at);
    if (gt < 0) break;
    if (!/\s/.test(html[at + 2] ?? "") || gt - at > MAX_LINK_HTML) {
      at += 2;
      continue;
    }
    const tag = html.slice(at, gt + 1);
    const inner = html.slice(gt + 1, gt + 1 + MAX_LINK_HTML);
    const end = inner.toLowerCase().indexOf("</a");
    const href = /\shref\s{0,5}=\s{0,5}(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const url = href && (href[1] ?? href[2] ?? href[3]);
    if (url)
      out.push({
        tag,
        href: url.replace(/&amp;/g, "&").trim(),
        label: textOf(end < 0 ? "" : inner.slice(0, end)).slice(0, MAX_LABEL),
      });
    at = gt + 1;
  }
  return out;
}

const siteOf = (u: URL): string => u.hostname.replace(/^www\./, "");

function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** What one link's label and address say it is, or null: not a page to read. */
function kindOf(
  label: string,
  path: string,
  underPage: boolean,
  thisYear: number,
): { kind: SubpageKind; year: number } | null {
  const words = path.replace(/[-_/.]+/g, " ");
  const about = KIND_RE.test(label) || KIND_RE.test(words.split(" ").slice(-PATH_WORDS).join(" "));
  const labelYears = label.match(/\b20\d\d\b/g);
  const years = (labelYears ?? words.match(/\b20\d\d\b/g) ?? [])
    .map(Number)
    .filter((y) => y >= EARLIEST_YEAR && y <= thisYear + 1);
  const year = years.length > 0 ? Math.max(...years) : 0;
  const dated = DATED_RE.test(label);
  const other = OTHER_RE.test(label);
  if (year > 0 && !dated && !other && (about || BARE_YEAR_RE.test(label)))
    return { kind: year > thisYear ? "next_year" : "year", year };
  if (dated && about) return { kind: "dated", year };
  const named = about || GOVERNING_BODY_RE.test(label);
  if (other || !named || !(underPage || KIND_RE.test(label))) return null;
  if (OTHER_BOARD_RE.test(label)) return { kind: "other_board", year: 0 };
  return { kind: GOVERNING_BODY_RE.test(label) ? "governing_body" : "list", year: 0 };
}

/**
 * The subpages of a meetings page to read, best first, at most `max`: the newest year's list, then
 * the governing body's page, a general list, next year's, single dated posts, other boards. Only
 * pages of the same site, never a file or a sign-in, and never a link that shows an email address.
 * A link in the site's menu, header or footer counts only when it is a year's list.
 */
export function meetingSubpages(
  html: string,
  pageUrl: string,
  now: Date = new Date(),
  max: number = MAX_MEETING_SUBPAGES,
): MeetingSubpage[] {
  const here = new URL(pageUrl);
  const base = pageBaseUrl(html, null, pageUrl);
  const thisYear = now.getUTCFullYear();
  const all = withoutElements(html.slice(0, MAX_PAGE_HTML), ["script", "style"]);
  const inBody = new Set(
    anchors(withoutElements(all, ["nav", "header", "footer"])).map((a) => a.tag),
  );
  const folder = here.pathname.replace(/\/[^/]*\.\w+$/, "").replace(/\/$/, "");
  const found = new Map<string, MeetingSubpage & { order: number[] }>();
  let position = 0;
  for (const a of anchors(all)) {
    position++;
    let u: URL;
    try {
      u = new URL(a.href, base);
    } catch {
      continue;
    }
    u.hash = "";
    if (!/^https?:$/.test(u.protocol) || siteOf(u) !== siteOf(here)) continue;
    if (u.pathname + u.search === here.pathname + here.search) continue;
    if (u.pathname === "/" && !u.search) continue;
    if (FILE_RE.test(u.pathname) || SKIPPED_PATH_RE.test(u.pathname)) continue;
    if (a.label.includes("@") || decoded(u.href).includes("@")) continue;
    const underPage = folder !== "" && u.pathname.startsWith(`${folder}/`);
    const k = kindOf(a.label, decoded(u.pathname), underPage, thisYear);
    if (!k || (!inBody.has(a.tag) && k.kind !== "year")) continue;
    const order = [
      SUBPAGE_KINDS.indexOf(k.kind),
      -k.year,
      OTHER_BOARD_RE.test(a.label) ? 1 : 0,
      position,
    ];
    const old = found.get(u.href);
    if (!old || compare(order, old.order) < 0)
      found.set(u.href, { url: u.href, label: a.label, kind: k.kind, order });
  }
  return [...found.values()]
    .sort((x, y) => compare(x.order, y.order))
    .slice(0, max)
    .map(({ url, label, kind }) => ({ url, label, kind }));
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

// ── The pages to try ────────────────────────────────────────────────────────────────────────

/** Most pages one GET /admin/meetings/undated-pages returns. */
export const MAX_UNDATED_PAGES = 500;

export interface UndatedPage {
  location_id: number;
  government_id: string;
  name: string;
  population: number | null;
  url: string;
  /** Agenda, minutes and video links the page itself has, none of them dated. */
  document_links: number;
}

/**
 * Read-only: one state's own-site meetings pages the current extractor read and found no dated
 * meeting on, for governments none of whose meetings pages gave one. In id order (`after_id`).
 */
export async function listUndatedPages(
  db: D1Database,
  opts: { state: string; afterId?: number; limit?: number },
): Promise<UndatedPage[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), MAX_UNDATED_PAGES);
  const { results } = await db
    .prepare(
      `SELECT el.id location_id, el.government_id, g.name, g.population, el.url,
              json_extract(f.detail, '$.document_links') document_links
       -- CROSS JOIN keeps this order: one state's governments, not every confirmed meetings page.
       FROM governments g
       CROSS JOIN essential_locations el ON el.government_id = g.id AND el.category = 'meetings'
       JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       JOIN flow_runs f ON f.id = (
         SELECT MAX(r.id) FROM flow_runs r
         WHERE r.flow = ?4 AND r.subject_id = el.government_id AND r.method IN (${PUBLIC_PAGE_VERSIONS_SQL})
           AND json_extract(r.detail, '$.location_id') = el.id)
       WHERE g.state = ?1 AND el.verdict = 'confirmed' AND el.host_kind = 'own_site'
         AND el.id > ?2 AND f.status = 'no_meetings'
         AND NOT EXISTS (
           SELECT 1 FROM flow_runs d
           WHERE d.flow = ?4 AND d.subject_id = el.government_id AND d.method IN (${PUBLIC_PAGE_VERSIONS_SQL})
             AND d.status = 'extracted')
       ORDER BY el.id
       LIMIT ?3`,
    )
    .bind(opts.state, opts.afterId ?? 0, limit, MEETINGS_PAGE_EXTRACT_FLOW)
    .all<UndatedPage>();
  return results;
}

// ── Storing a read ──────────────────────────────────────────────────────────────────────────

export { SUBPAGE_READ_FLOW };
export const SUBPAGE_SNAPSHOT_SOURCE = "meetings_subpages";
/** `other_site`: the page now answers from another site, so its meetings may be another government's. */
export const SUBPAGE_READ_STATUSES = [
  "extracted",
  "no_meetings",
  "stale_location",
  "other_site",
] as const;
/** All pages of one read together, in characters. */
export const MAX_SUBPAGE_READ_CHARS = 12_000_000;

/** One location's page and its subpages, as fetched in one visit. */
export interface SubpageRead {
  location_id: number;
  fetched_at: string;
  /** The meetings page first. `url` is where the page was served from. */
  pages: { url: string; html: string }[];
}

export interface SubpageReadResult {
  status: (typeof SUBPAGE_READ_STATUSES)[number];
  snapshot_id: number | null;
  rows: number;
  inserted: number;
}

/** The site a page is on, `www.` aside; null when the address is not http(s). */
export const siteOfUrl = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:"
      ? u.hostname.replace(/^www\./, "")
      : null;
  } catch {
    return null;
  }
};

export function parseSubpageRead(
  body: unknown,
): { ok: true; input: SubpageRead } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false, error }) as const;
  if (typeof body !== "object" || body === null) return bad("body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (!Number.isInteger(b.location_id) || (b.location_id as number) < 1)
    return bad("location_id must be a positive integer");
  if (typeof b.fetched_at !== "string" || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(b.fetched_at))
    return bad("fetched_at must be an ISO time in UTC");
  if (!Array.isArray(b.pages) || b.pages.length < 1 || b.pages.length > MAX_MEETING_SUBPAGES + 1)
    return bad(`pages must hold the meetings page and at most ${MAX_MEETING_SUBPAGES} subpages`);
  const pages: SubpageRead["pages"] = [];
  for (const p of b.pages as unknown[]) {
    const { url, html } = (p ?? {}) as Record<string, unknown>;
    if (typeof url !== "string" || typeof html !== "string") return bad("a page is {url, html}");
    if (siteOfUrl(url) === null || refusedUrl(url) !== null) return bad("a page's url is refused");
    pages.push({ url, html });
  }
  // The subpages must be the meetings page's own site: another site's pages are not this location.
  if (new Set(pages.map((p) => siteOfUrl(p.url))).size > 1)
    return bad("every page must be on one site");
  if (pages.reduce((n, p) => n + p.html.length, 0) > MAX_SUBPAGE_READ_CHARS)
    return bad(`pages hold more than ${MAX_SUBPAGE_READ_CHARS} characters`);
  return {
    ok: true,
    input: { location_id: b.location_id as number, fetched_at: b.fetched_at, pages },
  };
}

type VisitRow = PageMeeting & { pageUrl: string };

/** One row for a meeting two pages of a visit list: same date and a file in common. */
function mergeVisitRows(rows: readonly VisitRow[]): VisitRow[] {
  const byFile = new Map<string, VisitRow>();
  const out: VisitRow[] = [];
  for (const r of rows) {
    const keys = [r.agendaUrl, r.minutesUrl, r.videoUrl].flatMap((u) =>
      u === null ? [] : [`${r.meetingDate} ${u}`],
    );
    // Rows of one page stay as that page gives them.
    const same = keys.map((k) => byFile.get(k)).find((m) => m && m.pageUrl !== r.pageUrl);
    if (same) {
      same.body ??= r.body;
      same.title ??= r.title;
      same.agendaUrl ??= r.agendaUrl;
      same.minutesUrl ??= r.minutesUrl;
      same.videoUrl ??= r.videoUrl;
    } else out.push({ ...r });
    for (const k of keys) byFile.set(k, same ?? out.at(-1)!);
  }
  return out;
}

/**
 * Store one location's read raw (one file, one snapshot, however many pages) and extract each page
 * into page_meeting_extractions. Readers take a location's newest snapshot only, so the pages of one
 * visit stay together and the next visit replaces them. A read without a dated meeting adds no rows,
 * so the rows of the read before it stay current. The same pages posted again add nothing.
 */
export async function recordSubpageRead(
  db: D1Database,
  bucket: R2Bucket,
  input: SubpageRead,
  now: Date = new Date(),
): Promise<SubpageReadResult> {
  const loc = await db
    .prepare(
      `SELECT el.id, el.government_id, el.url FROM essential_locations el
       JOIN government_websites gw
         ON gw.government_id = el.government_id AND gw.status = 'found'
        AND gw.candidate_id = el.website_candidate_id
       WHERE el.id = ? AND el.category = 'meetings' AND el.verdict = 'confirmed'
         AND el.host_kind = 'own_site'`,
    )
    .bind(input.location_id)
    .first<{ id: number; government_id: string; url: string }>();
  // Rejected, or on a website the government no longer has: nothing says whose meetings these are.
  if (!loc) return { status: "stale_location", snapshot_id: null, rows: 0, inserted: 0 };
  if (siteOfUrl(input.pages[0]!.url) !== siteOfUrl(loc.url))
    return { status: "other_site", snapshot_id: null, rows: 0, inserted: 0 };
  const data = new TextEncoder().encode(JSON.stringify({ url: loc.url, ...input }));
  const sha256 = await sha256Hex(data.slice().buffer);
  const key = `sources/${SUBPAGE_SNAPSHOT_SOURCE}/${input.fetched_at.slice(0, 10)}/${loc.id}-${sha256.slice(0, 16)}.json`;
  await bucket.put(key, data, { httpMetadata: { contentType: "application/json" } });
  await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, note)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (r2_key) DO NOTHING`,
    )
    .bind(
      SUBPAGE_SNAPSHOT_SOURCE,
      loc.url,
      key,
      sha256,
      data.byteLength,
      input.fetched_at,
      `essential_locations ${loc.id}: ${input.pages.length} pages`,
    )
    .run();
  const snapshot = await db
    .prepare(`SELECT id FROM source_snapshots WHERE r2_key = ?`)
    .bind(key)
    .first<{ id: number }>();
  if (!snapshot) throw new Error(`snapshot for ${key} was not registered`);
  const out: SubpageReadResult = {
    status: "no_meetings",
    snapshot_id: snapshot.id,
    rows: 0,
    inserted: 0,
  };
  const rows = mergeVisitRows(
    input.pages.flatMap((page) => {
      const html = page.html.slice(0, MAX_PAGE_HTML);
      return extractPageMeetings(html, pageBaseUrl(html, page.url, page.url), now).meetings.map(
        (m) => ({ ...m, pageUrl: page.url }),
      );
    }),
  );
  out.rows = rows.length;
  // All of them or none: this snapshot is the current one from its first row on.
  out.inserted = await insertRows(db, loc, snapshot.id, rows, now.toISOString(), Infinity);
  if (out.rows > 0) out.status = "extracted";
  await recordFlowRun(db, {
    flow: SUBPAGE_READ_FLOW,
    subjectId: loc.government_id,
    status: out.status,
    method: PAGE_EXTRACTOR_VERSION,
    detail: { location_id: loc.id, pages: input.pages.length, ...out },
  });
  return out;
}
