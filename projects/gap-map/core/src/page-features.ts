/**
 * What a page says, without its scripts and site chrome: the title, the h1–h3 headings and the
 * visible body text. Shared by the crawl (is a probed page only the homepage again?) and the
 * verifier (does the page serve the category?). Pure.
 * @module
 */

export interface PageFeatures {
  title: string;
  /** h1–h3 text, in page order. */
  headings: string[];
  /** Visible text of the page body, without navigation, header and footer chrome. */
  text: string;
}

const entities: Record<string, string> = {
  amp: "&",
  nbsp: " ",
  quot: '"',
  apos: "'",
  "#39": "'",
  "#160": " ",
  lt: "<",
  gt: ">",
};
const decode = (s: string) => s.replace(/&(#?\w+);/g, (m, e: string) => entities[e] ?? m);
const textOf = (html: string) =>
  decode(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();

/** The title, headings and body text of a page, minus scripts, styles and site chrome. */
export function pageFeatures(html: string): PageFeatures {
  const title = textOf(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    // A page cut at MAX chars can end inside a <style> or <script>: drop to the end.
    .replace(/<(script|style|noscript|svg|template|select)\b[\s\S]*?(<\/\1>|$)/gi, " ")
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const headings = [...body.matchAll(/<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map((m) => textOf(m[2] ?? ""))
    .filter(Boolean);
  return { title, headings, text: textOf(body) };
}

/** A fetched page: the address asked for, where it ended up, and what it served. */
export interface EchoPage {
  url: string;
  finalUrl: string;
  body: string;
}

/** Origin + path without a trailing slash, a fragment or a home file (`/index.php`): one key per page. */
function pageKey(url: string): string | null {
  try {
    const u = new URL(url);
    const path = u.pathname
      .replace(/\/(home|index|default|main)(\.\w+)?$/i, "/")
      .replace(/\/+$/, "");
    return `${u.protocol}//${u.hostname.replace(/^www\./i, "").toLowerCase()}${path.toLowerCase()}${u.search}`;
  } catch {
    return null;
  }
}

/** Five-word shingles of a text: what two texts share, word order kept, case and punctuation not. */
function shingles(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 5 <= words.length; i++) out.add(words.slice(i, i + 5).join(" "));
  if (out.size === 0 && words.length > 0) out.add(words.join(" "));
  return out;
}

/** Jaccard similarity of two texts' shingles, 0–1. */
function similarity(a: string, b: string): number {
  const x = shingles(a);
  const y = shingles(b);
  let shared = 0;
  for (const s of x) if (y.has(s)) shared++;
  const union = x.size + y.size - shared;
  return union === 0 ? 1 : shared / union;
}

/**
 * Shingle similarity above which two pages with the same title and headings are one page. The
 * real Oswego pair scored 0.97: the homepage carried a "Parking Ban" alert the echo did not.
 */
export const HOME_ECHO_SIMILARITY = 0.9;

/**
 * Whether a page that is not the homepage only served the homepage: it redirected there, or it
 * answered 200 with the homepage's own title and headings and (nearly) its text. Oswego NY's
 * /budget (2026-11-30) is the same Revize page with other editor scripts and without the
 * homepage's floating alert. Such a page is a soft 404, whatever words the homepage holds
 * ("budget options" in a dining blurb). A real page has a heading of its own; without any
 * headings to compare, only the very same text counts. A page that is itself the homepage is
 * never an echo, nor is an empty one.
 */
export function isHomepageEcho(page: EchoPage, home: EchoPage): boolean {
  const asked = pageKey(page.url);
  const homeKeys = new Set([pageKey(home.url), pageKey(home.finalUrl)]);
  if (asked === null || homeKeys.has(asked)) return false;
  if (homeKeys.has(pageKey(page.finalUrl))) return true;
  // The very same bytes: a script shell served on every path, with no text to compare.
  if (page.body.trim() !== "" && page.body === home.body) return true;
  const a = pageFeatures(page.body);
  const b = pageFeatures(home.body);
  if (a.text === "" || a.title !== b.title || a.headings.join("|") !== b.headings.join("|"))
    return false;
  if (a.text === b.text) return true;
  return a.headings.length > 0 && similarity(a.text, b.text) >= HOME_ECHO_SIMILARITY;
}
