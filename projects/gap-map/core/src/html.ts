/**
 * HTML + link helpers for reading government pages, kept from the pre-reset meetings
 * extraction flow (validated live in July 2026 across 18+ governments).
 *
 * Deliberately regex-based and dependency-free: the job is "which links does this page
 * have, and what does each one say", not full DOM fidelity.
 * @module
 */
import { USER_AGENT } from "./polite-get.js";

const DEFAULT_TIMEOUT_MS = 10_000;

/** A `{pattern, label}` regex rule: the label names what the pattern detects. */
export interface PatternRule {
  pattern: string;
  label: string;
}

function resolveUrl(href: string, base: string): string | null {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

const BASE_HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

/**
 * The URL a page's relative links resolve against: its own `<base href>`, else where the fetch
 * ended (after redirects), else the URL asked for. Revize sites declare the host's root as the base
 * on every page and write each link from there: read against the page's own folder, every link of a
 * page below the root was a 404 (`/townships/evart/new_residents/…`, 2026-12-24).
 */
export function pageBaseUrl(
  html: string,
  finalUrl: string | null | undefined,
  url: string,
): string {
  const fetched = httpUrl(finalUrl ?? "") ?? url;
  const tag = /<base\s[^>]{0,500}>/i.exec(html)?.[0];
  const m = tag ? BASE_HREF_RE.exec(tag) : null;
  const href = m && decodeEntities((m[1] ?? m[2] ?? m[3] ?? "").trim());
  return (href && httpUrl(href, fetched)) || fetched;
}

function httpUrl(href: string, base?: string): string | null {
  try {
    const u = new URL(href, base);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Elements whose bodies carry no links: emptied (tags kept) when a page is over the cap. */
const EMPTIED_TAGS = ["script", "style", "svg"] as const;
/** A tag longer than this is attribute bulk (Squarespace's data-current-styles JSON, a 500 KB
 * keyword-stuffed meta description): only the attributes a link or label needs are kept. */
export const MAX_TAG_CHARS = 2_000;
const KEPT_ATTRS = new Set(["href", "src", "alt", "title", "aria-label", "http-equiv", "name"]);
const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** `<tag a=… b=…>` with only the attributes in KEPT_ATTRS, each value at most MAX_TAG_CHARS. */
function slimTag(tag: string): string {
  const inner = tag.slice(1, tag.endsWith("/>") ? -2 : -1);
  const name = /^[a-zA-Z][\w:-]*/.exec(inner)?.[0] ?? "";
  const kept: string[] = [];
  ATTR_RE.lastIndex = name.length;
  let m: RegExpExecArray | null;
  while ((m = ATTR_RE.exec(inner)) !== null) {
    const attr = m[1]!.toLowerCase();
    const value = m[2] ?? m[3] ?? m[4];
    if (!KEPT_ATTRS.has(attr) || value === undefined || value.length > MAX_TAG_CHARS) continue;
    kept.push(`${attr}="${value.replace(/"/g, "&quot;")}"`);
  }
  return `<${[name, ...kept].join(" ")}>`;
}

/**
 * A page cut to `max` characters, keeping its links. Only when the page is over `max`:
 * inline `<script>`, `<style>` and `<svg>` bodies and comments are emptied (their tags stay,
 * `src` included), and a tag over MAX_TAG_CHARS keeps only its link and label attributes.
 * juneau.org's homepage carries 970 KB of inline CSS and JS in its <head>, so a plain slice kept
 * no link at all (about 60 sites, Nov 2026); victoridaho.gov draws 630 KB of inline SVG paths
 * ahead of its menu, and Squarespace sites (garrisonmn.com) put 400 KB of style JSON in the
 * header's attributes (round 2, Nov 2026). Linear scan: no regex runs over the whole page.
 */
export function compactHtml(html: string, max: number): string {
  if (html.length <= max) return html;
  const lower = html.toLowerCase();
  const out: string[] = [];
  let i = 0;
  let gt = -1; // the first ">" at or after the current "<", reused while still ahead (linear)
  while (i < html.length) {
    const lt = lower.indexOf("<", i);
    if (lt < 0) {
      out.push(html.slice(i));
      break;
    }
    if (lower.startsWith("<!--", lt)) {
      out.push(html.slice(i, lt));
      const end = lower.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const tag = EMPTIED_TAGS.find(
      (t) => lower.startsWith(t, lt + 1) && /[\s>/]/.test(lower[lt + t.length + 1] ?? ""),
    );
    if (tag === undefined) {
      if (gt < lt) gt = lower.indexOf(">", lt) >>> 0; // -1 → beyond any page
      const open = gt;
      if (/[a-z]/.test(lower[lt + 1] ?? "") && open < html.length && open - lt > MAX_TAG_CHARS) {
        out.push(html.slice(i, lt), slimTag(html.slice(lt, open + 1)));
        i = open + 1;
        continue;
      }
      out.push(html.slice(i, lt + 1));
      i = lt + 1;
      continue;
    }
    const open = lower.indexOf(">", lt);
    if (open < 0) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, open + 1));
    const close = lower.indexOf(`</${tag}`, open + 1);
    if (close < 0) break; // an unclosed script runs to the end: nothing after it is markup
    out.push(`</${tag}`);
    i = close + tag.length + 2;
  }
  return out.join("").slice(0, max);
}

const HREF_RE = /href\s*=\s*["']([^"'#][^"']*)["']/gi;

/**
 * Extracts absolute outbound links from a page's HTML. Simple regex, same
 * dependency-free tradeoff as sitemap-scan's XML extraction — a full HTML
 * parser is unnecessary just to check "does this page link to a known vendor
 * domain".
 */
export function extractOutboundLinks(html: string, baseUrl: string): string[] {
  const links = new Set<string>();
  const base = pageBaseUrl(html, null, baseUrl);
  let match: RegExpExecArray | null;
  HREF_RE.lastIndex = 0;
  while ((match = HREF_RE.exec(html)) !== null) {
    const resolved = resolveUrl(match[1]!, base);
    if (resolved) links.add(resolved);
  }
  return [...links];
}

export interface OutboundLink {
  url: string;
  /** Visible anchor text, tags stripped and whitespace collapsed — the signal
   * the bounded second-hop check (below) uses, since a link's own domain
   * often gives no hint that it's the government's own legislative body on a
   * separate site (e.g. phlcouncil.com). */
  text: string;
}

const ANCHOR_RE = /<a\b([^>]*)>(.*?)<\/a>/gis;
/** href="…", href='…' or a bare href=… (seen on county sites, 2026-10 pilot). */
const ANCHOR_HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const ATTR_TEXT_RE = /\b(?:aria-label|title)\s*=\s*["']([^"']+)["']/i;
const IMG_ALT_RE = /<img\b[^>]*\balt\s*=\s*["']([^"']+)["']/gi;

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"');
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The words a link shows: its text, else its images' alt text, else its aria-label/title (a
 * menu of icon links has no text at all; Waterford VT's nav carried its labels only in title).
 */
function anchorText(attrs: string, inner: string): string {
  const text = stripTags(inner);
  if (text) return text;
  const alts = [...inner.matchAll(IMG_ALT_RE)].map((m) => m[1]!.trim()).join(" ");
  if (alts) return decodeEntities(alts);
  return decodeEntities(ATTR_TEXT_RE.exec(attrs)?.[1]?.trim() ?? "");
}

/** Same as extractOutboundLinks, but keeps each link's first-seen anchor text. */
export function extractOutboundLinksWithText(html: string, baseUrl: string): OutboundLink[] {
  const seen = new Map<string, string>();
  for (const { url, text } of outboundAnchors(html, baseUrl))
    // Keep the first text seen, but let a later labelled copy replace an unlabelled one.
    if (!seen.has(url) || (!seen.get(url) && text)) seen.set(url, text);
  return [...seen].map(([url, text]) => ({ url, text }));
}

/** Every link in page order, an address linked twice twice: a menu's words and the page's own. */
export function* outboundAnchors(html: string, baseUrl: string): Generator<OutboundLink> {
  const base = pageBaseUrl(html, null, baseUrl);
  for (const match of html.matchAll(ANCHOR_RE)) {
    const attrs = match[1]!;
    const h = ANCHOR_HREF_RE.exec(attrs);
    const href = h && decodeEntities(h[1] ?? h[2] ?? h[3] ?? "");
    if (!href || href.startsWith("#")) continue;
    const url = resolveUrl(href, base);
    if (url) yield { url, text: anchorText(attrs, match[2]!) };
  }
}

/** A document by file extension — shared with category-extraction.ts (budget/
 * ordinances). Meeting agendas/minutes are almost always PDF, occasionally a
 * bare Office doc; a category needing a different extension set is a real
 * reason to stop sharing this helper, not to parameterize it. */
const DOCUMENT_URL_RE = /\.(pdf|xlsx?|csv)(\?|#|$)/i;

export function isDocumentUrl(url: string): boolean {
  return DOCUMENT_URL_RE.test(url);
}

export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export interface VendorMatch {
  vendor: string;
  resolvedUrl: string;
}

/** First pattern (in priority order) that matches any link wins — mirrors sitemap_scan's "try candidates in order, stop at first hit". */
export function matchVendor(
  links: readonly string[],
  patterns: readonly PatternRule[],
): VendorMatch | null {
  for (const p of patterns) {
    const re = new RegExp(p.pattern, "i");
    const link = links.find((l) => re.test(l));
    if (link) return { vendor: p.label, resolvedUrl: link };
  }
  return null;
}

/**
 * Bounded-timeout HTML fetch, shared with budget-finance-extraction.ts (and
 * any future category-evidence flow) — the timeout/redirect/UA behavior is
 * identical across flows, only what's done with the HTML differs.
 *
 * Reads the body regardless of HTTP status. Validated live 2026-07-19 across
 * a diverse sample (18 governments, 7 states, populations 653–815,201):
 * antiochca.gov's own real meetings page (`/government/city-council-meetings/`)
 * returns HTTP 404 while still serving a full themed page whose nav holds the
 * actual `/AgendaCenter` link — a soft-404 pattern common enough across
 * government CMSs (WAF blocks, moved/gated pages that still render the shared
 * layout) that discarding the body on `!res.ok` was silently losing real,
 * generalizable evidence, not just failing on genuinely dead pages. A
 * fetch that throws (the real "unreachable" signal — DNS/connection failure)
 * is still handled by the caller's try/catch; this only stops treating the
 * HTTP status code itself as proof the body is worthless.
 */
export async function fetchHtml(
  fetchFn: typeof fetch,
  url: string,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const bounded = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(DEFAULT_TIMEOUT_MS)])
    : AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const res = await fetchFn(url, {
    redirect: "follow",
    headers: { "User-Agent": USER_AGENT },
    signal: bounded,
  });
  return res.text();
}
