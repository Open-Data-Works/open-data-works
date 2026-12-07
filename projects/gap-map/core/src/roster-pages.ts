// Officials roster: the government's own council page as a second source (docs/research/
// officials-roster/README.md, "Roster pages"; Sources rank 2). For governments whose meetings
// platform states no term (CivicClerk), the page that lists the governing body's current members
// is the only route to a verified official.
//
// What this module does NOT do: it never reads a name off the page to create a person. It only
// asks, for each official ODW already has from roll-call votes in that government, whether the
// page prints that exact name. So no name reaches D1 that a vote did not already put there, and
// nothing about a person beyond "listed on the page of this body on this date" is shaped
// (ruling odw-no-private-names). The raw page is stored byte for byte as every source is.
//
// Two steps, as every source (.claude/rules/sources.md):
//   storeRosterPage        — one raw page into R2 + source_snapshots (no shaping). Only a URL in
//                            ROSTER_PAGES, for its own government, is accepted.
//   shapeRosterPageTerms   — official_terms (source roster_page, body_kind governing) from the
//                            government's latest stored page: no request to the site.
//
// A roster_page term states no dates (start_date and end_date stay NULL: never inferred). Its
// "as of" is its snapshot's fetched_at. official-verify.ts reads it as covering the days from the
// official's first live vote in a meeting of that body up to that date (rosterTermSpan).
import { normalizeOfficialName } from "./officials.js";
import { sha256Hex } from "./sources.js";

/** official_terms.source and source_snapshots.source of a stored council page. */
export const ROSTER_PAGE_SOURCE = "roster_page";

/** Largest page stored (a council page with photos inline as data URIs can be big). */
export const MAX_ROSTER_PAGE_BYTES = 3_000_000;

export interface RosterPageEntry {
  /** governments.id */
  governmentId: string;
  /** The page, exactly as fetched: on the government's accepted website. */
  url: string;
  /** The governing body the page lists, as the government names it (official_terms.body). */
  body: string;
  /**
   * The labels its meetings carry on the meetings platform (meetings.body, exactly). A vote in a
   * meeting with one of these labels is a vote cast as a member of this body. A "Committee of the
   * Whole" is the whole body sitting as a committee, so it is listed where the platform has one.
   */
  meetingBodies: readonly string[];
  /** Why this page is the governing body's member list: who checked it, when, what it shows. */
  reviewed: string;
}

/** The review behind every entry below (one pass, one rule). */
const R =
  "2026-12-03, task odw-officials-civicclerk-rosters: fetched once and read; it names the " +
  "governing body's members (with district or office), and that body's CivicClerk meetings " +
  "carry meetingBodies";

/**
 * Reviewed council pages (task odw-officials-civicclerk-rosters, 2026-12-03). Each was fetched once
 * and read: it lists the governing body's current members by name, and the governing body is the
 * one whose CivicClerk meetings carry `meetingBodies`. Adding a page is a reviewed change: open it,
 * confirm it is the member list (not staff, not an appointed board), and name the labels.
 */
export const ROSTER_PAGES: readonly RosterPageEntry[] = [
  {
    governmentId: "100208", // Borough Of Fairbanks North Star, AK
    url: "https://www.co.fairbanks.ak.us/171/Borough-Assembly",
    body: "Borough Assembly",
    meetingBodies: ["Borough Assembly"],
    reviewed: R,
  },
  {
    governmentId: "101904", // County Of St Lucie, FL
    url: "https://www.stlucieco.gov/departments-and-services/board-of-county-commissioners",
    body: "Board of County Commissioners",
    meetingBodies: ["Board of County Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "101913", // County Of Sumter, FL
    url: "https://www.sumtercountyfl.gov/67/About-the-Commissioners",
    body: "Board of County Commissioners",
    meetingBodies: [
      "Board of County Commissioners",
      "Board of Sumter County Commissioners Budget Meeting",
    ],
    reviewed: R,
  },
  {
    governmentId: "102163", // County Of Macon-Bibb, GA
    url: "https://www.maconbibb.us/commissioners/",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "106061", // City Of Springfield, MA
    url: "https://www.springfield-ma.gov/cos/city-council-members",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "106296", // County Of Muskegon, MI
    url: "https://co.muskegon.mi.us/1965/Your-Muskegon-County-Commissioners",
    body: "Board of Commissioners",
    meetingBodies: ["Full Board"],
    reviewed: R,
  },
  {
    governmentId: "106740", // County Of Wright, MN
    url: "https://www.wrightcountymn.gov/314/County-Board",
    body: "Board of Commissioners",
    meetingBodies: ["County Board Meeting"],
    reviewed: R,
  },
  {
    governmentId: "113516", // County Of Polk, TX
    url: "https://www.polktx.gov/307/Commissioners-Court",
    body: "Commissioners Court",
    meetingBodies: ["Commissioner's Court"],
    reviewed: R,
  },
  {
    governmentId: "124405", // County Of Coweta, GA
    url: "https://www.coweta.ga.us/169/Board-of-Commissioners",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "124994", // City Of Bloomington, IL
    url: "https://www.bloomingtonil.gov/government/city-council",
    body: "City Council",
    meetingBodies: ["City Council", "Committee of the Whole"],
    reviewed: R,
  },
  {
    governmentId: "127813", // City Of Lake Charles, LA
    url: "https://www.cityoflakecharles.com/171/City-Council",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "131387", // Town Of North Hempstead, NY
    url: "https://www.northhempsteadny.gov/government/councilmembers/",
    body: "Town Board",
    meetingBodies: ["Town Board Meetings"],
    reviewed: R,
  },
  {
    governmentId: "134919", // City Of Bartlett, TN
    url: "https://www.cityofbartlett.org/61/Board-of-Mayor-and-Aldermen",
    body: "Board of Mayor and Aldermen",
    meetingBodies: ["Board of Mayor and Aldermen"],
    reviewed: R,
  },
  {
    governmentId: "136101", // City Of Kennewick, WA
    url: "https://www.go2kennewick.com/531/City-Council",
    body: "City Council",
    meetingBodies: ["City Council Regular Session"],
    reviewed: R,
  },
  {
    governmentId: "160690", // City Of Decatur, AL
    url: "https://www.decatur-al.gov/media_kit/index.php",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "161138", // City Of San Ramon, CA
    url: "https://www.sanramon.ca.gov/our_city/city_council",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "161356", // Town Of Parker, CO
    url: "https://www.parkerco.gov/90/Mayor-and-Town-Council",
    body: "Town Council",
    meetingBodies: ["Town Council"],
    reviewed: R,
  },
  {
    governmentId: "162229", // Village Of Arlington Heights, IL
    url: "https://www.vah.com/government/village_board.php",
    body: "Village Board",
    meetingBodies: ["Village Board of Trustees", "Committee of the Whole"],
    reviewed: R,
  },
  {
    governmentId: "164655", // County Of Riley, KS
    url: "https://www.rileycountyks.gov/67/Meet-the-Commissioners",
    body: "Board of County Commissioners",
    meetingBodies: ["Board of County Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "166592", // County Of Jackson, MI
    url: "https://mijackson.org/365/Jackson-County-Commissioners",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "166601", // County Of Midland, MI
    url: "https://midlandcountymi.gov/boc-meetings",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "167389", // City Of Blaine, MN
    url: "https://www.blainemn.gov/567/City-Council",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "168586", // County Of Pearl River, MS
    url: "https://pearlrivercounty.net/184/Board-of-Supervisors",
    body: "Board of Supervisors",
    meetingBodies: ["Board of Supervisors"],
    reviewed: R,
  },
  {
    governmentId: "171026", // Town Of Smithtown, NY
    url: "https://smithtownny.gov/232/Town-Council",
    body: "Town Board",
    meetingBodies: ["Town Board"],
    reviewed: R,
  },
  {
    governmentId: "171110", // County Of Pender, NC
    url: "https://www.pendercountync.gov/411/Board-of-County-Commissioners-BOCC",
    body: "Board of County Commissioners",
    meetingBodies: ["Board of County Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "171115", // County Of Stanly, NC
    url: "https://www.stanlycountync.gov/162/County-Commissioners",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "174959", // City Of Columbia, SC
    url: "https://citycouncil.columbiasc.gov/",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "176816", // City Of Vancouver, WA
    url: "https://www.cityofvancouver.us/departments/mayor-city-council/",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "177090", // City Of Green Bay, WI
    url: "https://www.greenbaywi.gov/617/Common-Council",
    body: "Common Council",
    meetingBodies: ["Common Council"],
    reviewed: R,
  },
  {
    governmentId: "183826", // City Of Hanford, CA
    url: "https://cityofhanfordca.com/1269/City-Council",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "184231", // County Of Chippewa, WI
    url: "https://www.chippewacountywi.gov/162/County-Board-Supervisors",
    body: "County Board of Supervisors",
    meetingBodies: ["County Board of Supervisors"],
    reviewed: R,
  },
  {
    governmentId: "191830", // County Of St Croix, WI
    url: "https://www.sccwi.gov/483/Districts-Supervisors",
    body: "County Board of Supervisors",
    meetingBodies: ["County Board of Supervisors", "Committee of The Whole"],
    reviewed: R,
  },
  {
    governmentId: "194809", // City Of Amarillo, TX
    url: "https://www.amarillo.gov/mayor-council-members/",
    body: "City Council",
    meetingBodies: ["Amarillo City Council"],
    reviewed: R,
  },
  {
    governmentId: "203966", // City Of Clovis, CA
    url: "https://www.clovisca.gov/government/city_council/index.php",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "204204", // County Of Carroll, GA
    url: "https://www.carrollcountyga.gov/182/Board-of-Commissioners",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "204206", // County Of Jackson, GA
    url: "https://www.jacksoncountygov.com/373/Board-of-Commissioners",
    body: "Board of Commissioners",
    meetingBodies: ["Board of Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "205577", // City Of Lynchburg, VA
    url: "https://www.lynchburgva.gov/560/City-Council",
    body: "City Council",
    meetingBodies: ["City Council"],
    reviewed: R,
  },
  {
    governmentId: "207651", // County Of Indian River, FL
    url: "https://indianriver.gov/government/board_of_county_commissioners/index.php",
    body: "Board of County Commissioners",
    meetingBodies: ["Board of County Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "211260", // Town Of Smyrna, TN
    url: "https://www.townofsmyrna.org/government/town_council.php",
    body: "Town Council",
    meetingBodies: ["Town Council"],
    reviewed: R,
  },
  {
    governmentId: "211663", // County Of Citrus, FL
    url: "https://www.citruscounty.gov/departments/commissioners/commissioners/",
    body: "Board of County Commissioners",
    meetingBodies: ["Board of County Commissioners"],
    reviewed: R,
  },
  {
    governmentId: "212654", // Charter Township Of Shelby, MI
    url: "https://www.shelbytwp.org/government/board-of-trustees",
    body: "Board of Trustees",
    meetingBodies: ["Board of Trustees"],
    reviewed: R,
  },
];

export class RosterPageInputError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 413 = 400,
  ) {
    super(message);
    this.name = "RosterPageInputError";
  }
}

/** The registry entry for a government, or undefined. */
export function rosterPageFor(governmentId: string): RosterPageEntry | undefined {
  return ROSTER_PAGES.find((p) => p.governmentId === governmentId);
}

/** A host without a leading "www.", lowercased. */
function bareHost(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Whether `url` is on the government's website: the same host (ignoring "www.") or a subdomain of
 * it (citycouncil.columbiasc.gov on columbiasc.gov). Never a parent domain: ca.gov is not on
 * sanramon.ca.gov.
 */
export function onWebsite(url: string, websiteUrl: string): boolean {
  const a = bareHost(url);
  const b = bareHost(websiteUrl);
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`);
}

// ── Page text and names ────────────────────────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  apos: "'",
  quot: '"',
  lt: "<",
  gt: ">",
  rsquo: "'",
  lsquo: "'",
  ndash: "-",
  mdash: "-",
  eacute: "é",
  aacute: "á",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  ntilde: "ñ",
  uuml: "ü",
  ouml: "ö",
  auml: "ä",
};

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** The boundary token between page blocks (list items, cells, paragraphs): no name spans it. */
const BOUNDARY = "|";

/**
 * A comparison form shared by page text and names: NFC, typographic apostrophes made plain,
 * lowercased, every run of characters that is not a letter, digit, apostrophe or hyphen made one
 * space, padded with a space each side (so " jane doe " matches whole words only). Periods
 * become spaces, as normalizeOfficialName's key drops them. Diacritics are kept. A "|" stays as
 * its own token: it marks a boundary no name may span (rosterPageText puts one between blocks).
 */
export function nameMatchForm(s: string): string {
  // Only single-pass character classes run over the text; edges are trimmed per token, so a long
  // run of "-" or "'" costs linear time (a backtracking regex here took seconds per 100k chars).
  const raw = s
    .normalize("NFC")
    .replace(/[‘’ʼ`´]/g, "'")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'|-]+/gu, " ")
    .replace(/\|/g, " | ")
    .split(" ");
  const tokens: string[] = [];
  for (const tok of raw) {
    let a = 0;
    let b = tok.length;
    while (a < b && (tok[a] === "'" || tok[a] === "-")) a++;
    while (b > a && (tok[b - 1] === "'" || tok[b - 1] === "-")) b--;
    const t = tok.slice(a, b);
    if (!t || (t === BOUNDARY && tokens[tokens.length - 1] === BOUNDARY)) continue;
    tokens.push(t);
  }
  return tokens.length ? ` ${tokens.join(" ")} ` : " ";
}

/**
 * Elements whose content is never shown. Not <head>: its end tag may be left out, and what it holds
 * that is not shown (title, script, style) is hidden on its own.
 */
const HIDDEN = new Set(["script", "style", "noscript", "template", "svg", "title"]);
/** Inline elements: a name may run across them ("Council Member <b>Jane</b> Doe"). */
const INLINE = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "em",
  "font",
  "i",
  "label",
  "mark",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
]);
const ALT_RE = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
/** Characters of an <img> tag searched for its alt text. */
const MAX_ALT_TAG_CHARS = 2_000;

/**
 * Where the end tag of `name` starts at or after `from` ("</script", any case, followed by space,
 * "/" or ">"; "</header" does not close "head"), or -1. Compares in place, never on a lowercased
 * copy, whose indexes can drift ("İ".toLowerCase() is two code units).
 */
function closingTag(html: string, name: string, from: number): number {
  for (let at = html.indexOf("</", from); at >= 0; at = html.indexOf("</", at + 2)) {
    if (html.slice(at + 2, at + 2 + name.length).toLowerCase() !== name) continue;
    const next = html[at + 2 + name.length];
    if (next === undefined || next === ">" || next === "/" || /\s/.test(next)) return at;
  }
  return -1;
}

/**
 * The words a page shows, in nameMatchForm: script, style, noscript, template, svg, head and
 * comments dropped; entities resolved; image alt text kept (some council pages name members only
 * under their photos). Every tag but an inline one (span, b, a, …) is a boundary, so two list
 * entries never read as one name ("Mary Smith</li><li>John Lee" holds no "smith john").
 *
 * A linear scan with indexOf, no regex over the whole page: site-supplied HTML with thousands of
 * unclosed comments or tags must not make it quadratic (a regex of that kind once froze a run).
 * An unclosed comment, tag or hidden element ends the text.
 */
export function rosterPageText(html: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out.push(html.slice(i));
      break;
    }
    out.push(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      // "<!-->" and "<!--->" are empty comments in HTML.
      if (html.startsWith("<!-->", lt) || html.startsWith("<!--->", lt)) {
        i = html.indexOf(">", lt + 4) + 1;
        continue;
      }
      const end = html.indexOf("-->", lt + 4);
      if (end < 0) break;
      out.push(" ");
      i = end + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    const tag = html.slice(lt + 1, gt);
    const name = /^\/?([a-z][a-z0-9-]*)/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    i = gt + 1;
    // Only <svg/> closes itself; "<script src=/a/>" is an open script.
    if (HIDDEN.has(name) && tag[0] !== "/" && !(name === "svg" && tag.endsWith("/"))) {
      const close = closingTag(html, name, i);
      if (close < 0) break;
      const closeEnd = html.indexOf(">", close);
      if (closeEnd < 0) break;
      out.push(` ${BOUNDARY} `);
      i = closeEnd + 1;
      continue;
    }
    if (name === "img") {
      // Bounded: a hostile tag of many unclosed alt=" must not make the alt search quadratic.
      const alt = ALT_RE.exec(tag.slice(0, MAX_ALT_TAG_CHARS));
      out.push(` ${BOUNDARY} ${alt ? (alt[1] ?? alt[2] ?? "") : ""} ${BOUNDARY} `);
      continue;
    }
    out.push(INLINE.has(name) ? " " : ` ${BOUNDARY} `);
  }
  return nameMatchForm(decode(out.join("")));
}

export interface RosterOfficial {
  id: number;
  /** officials.name_key */
  nameKey: string;
  displayName: string;
}

export interface RosterMatch {
  /** Officials whose full name the page prints. */
  listed: RosterOfficial[];
  /** Officials left alone because their name is not a full one (surname or initials only). */
  skipped: number;
}

/**
 * Which of a government's officials the page lists: the official's name key (the full normalized
 * name, suffixes kept) printed on the page as whole words. A name that is not a full name (one
 * word, or initials before a surname) never matches: "Smith" alone would match any Smith.
 */
export function matchRosterPage(
  pageText: string,
  officials: readonly RosterOfficial[],
): RosterMatch {
  const listed: RosterOfficial[] = [];
  let skipped = 0;
  for (const o of officials) {
    if (normalizeOfficialName(o.nameKey).form !== "full") {
      skipped++;
      continue;
    }
    if (nameOnPage(pageText, o.nameKey)) listed.push(o);
  }
  return { listed, skipped };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the page prints the name as whole words: exactly, with one middle initial the vote name
 * left out ("Stanley T. Grot" for a roll-call "Stanley Grot"), or in directory order ("Grot,
 * Stanley T."; the comma is gone in nameMatchForm). A first name that differs ("Rick" for
 * "Richard") is not matched: never a guess.
 */
export function nameOnPage(pageText: string, nameKey: string): boolean {
  const key = nameMatchForm(nameKey);
  const tokens = key.trim().split(" ").filter(Boolean);
  if (tokens.length < 2) return false;
  if (pageText.includes(key)) return true;
  const [first, ...rest] = tokens.map(escapeRe);
  const last = rest.join(" ");
  return new RegExp(` (?:${first} \\p{L} ${last}|${last} ${first}(?: \\p{L})?) `, "u").test(
    pageText,
  );
}

// ── Store ──────────────────────────────────────────────────────────────────────────────────

export interface RosterPageInput {
  governmentId: string;
  /** Must equal the government's ROSTER_PAGES url. */
  url: string;
  contentType: string;
  /** The page's bytes exactly as the site sent them (any charset). */
  bytes: Uint8Array;
}

export interface RosterPageStored {
  snapshotId: number;
  sourceUrl: string;
  r2Key: string;
  sha256: string;
  bytes: number;
  /**
   * The same bytes as the latest stored page of this URL. It is stored all the same: each fetch is
   * its own evidence, and its fetched_at is the date a roster term covers up to.
   */
  duplicate: boolean;
}

const GOV_ID_RE = /^[0-9A-Za-z_-]{1,32}$/;

/** Validates a store body; throws RosterPageInputError naming the first bad field. */
export function parseRosterPagePost(body: unknown): RosterPageInput {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new RosterPageInputError("body must be a JSON object");
  }
  const b = body as Record<string, unknown>;
  if (typeof b.government_id !== "string" || !GOV_ID_RE.test(b.government_id)) {
    throw new RosterPageInputError("government_id is required");
  }
  const entry = rosterPageFor(b.government_id);
  if (!entry) {
    throw new RosterPageInputError(
      `government ${b.government_id} has no reviewed roster page (core ROSTER_PAGES)`,
      404,
    );
  }
  if (b.url !== entry.url) {
    throw new RosterPageInputError(`url must be exactly ${entry.url} (the reviewed page)`);
  }
  if (
    typeof b.body_base64 !== "string" ||
    b.body_base64.length === 0 ||
    b.body_base64.length > Math.ceil(MAX_ROSTER_PAGE_BYTES / 3) * 4 + 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(b.body_base64)
  ) {
    throw new RosterPageInputError(
      `body_base64 (the raw page bytes, base64, at most ${MAX_ROSTER_PAGE_BYTES} bytes) is required`,
    );
  }
  let bytes: Uint8Array;
  try {
    const bin = atob(b.body_base64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    throw new RosterPageInputError("body_base64 is not base64");
  }
  if (bytes.byteLength === 0) throw new RosterPageInputError("body_base64 is empty");
  return {
    governmentId: b.government_id,
    url: entry.url,
    contentType: typeof b.content_type === "string" ? b.content_type.slice(0, 200) : "",
    bytes,
  };
}

/** The charset a Content-Type names, if TextDecoder knows it; else UTF-8. */
export function decodePage(
  bytes: ArrayBuffer | Uint8Array,
  contentType: string | undefined,
): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // As a browser: a byte-order mark first, then the Content-Type charset, then a <meta> charset
  // in the first 1,024 bytes, else UTF-8. An unknown label falls back to UTF-8.
  let cs: string | undefined;
  if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) cs = "utf-8";
  else if (u8[0] === 0xfe && u8[1] === 0xff) cs = "utf-16be";
  else if (u8[0] === 0xff && u8[1] === 0xfe) cs = "utf-16le";
  cs ??= /charset\s*=\s*"?([A-Za-z0-9._:-]+)/i.exec(contentType ?? "")?.[1];
  cs ??= /<meta\b[^>]{0,300}?charset\s*=\s*["']?\s*([A-Za-z0-9._:-]+)/i.exec(
    new TextDecoder("latin1").decode(u8.subarray(0, 1024)),
  )?.[1];
  try {
    return new TextDecoder(cs ?? "utf-8").decode(u8);
  } catch {
    return new TextDecoder("utf-8").decode(u8);
  }
}

/**
 * Stores one roster page raw in R2 and registers it in source_snapshots. Refuses a page not on
 * the government's accepted website (government_websites.website_url) and one over
 * MAX_ROSTER_PAGE_BYTES. Every fetch is stored, an unchanged page too (`duplicate` says so): a
 * roster term covers up to its page's fetched_at, so a re-fetch must move that date.
 */
export async function storeRosterPage(
  db: D1Database,
  bucket: R2Bucket,
  input: RosterPageInput,
  now: Date = new Date(),
): Promise<RosterPageStored> {
  const site = await db
    .prepare(`SELECT website_url FROM government_websites WHERE government_id = ?`)
    .bind(input.governmentId)
    .first<{ website_url: string | null }>();
  if (!site?.website_url) {
    throw new RosterPageInputError(`government ${input.governmentId} has no accepted website`, 404);
  }
  if (!onWebsite(input.url, site.website_url)) {
    throw new RosterPageInputError(`${input.url} is not on ${site.website_url}`);
  }
  const data = input.bytes;
  if (data.byteLength > MAX_ROSTER_PAGE_BYTES) {
    throw new RosterPageInputError(`page over ${MAX_ROSTER_PAGE_BYTES} bytes`, 413);
  }
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const sha256 = await sha256Hex(buf);
  const latest = await db
    .prepare(
      `SELECT id, r2_key, sha256 FROM source_snapshots
       WHERE source = ? AND source_url = ? ORDER BY id DESC LIMIT 1`,
    )
    .bind(ROSTER_PAGE_SOURCE, input.url)
    .first<{ id: number; r2_key: string; sha256: string }>();
  const duplicate = latest?.sha256 === sha256;
  const at = now.toISOString();
  const day = `sources/${ROSTER_PAGE_SOURCE}/${at.slice(0, 10)}`;
  const name = `${input.governmentId}-${at.slice(11, 19).replace(/:/g, "")}.html`;
  // A stored file is never overwritten (sources rule): a key already used gets a numbered twin.
  let r2Key = `${day}/${name}`;
  for (let n = 1; ; n++) {
    const taken = await db
      .prepare(`SELECT 1 FROM source_snapshots WHERE r2_key = ?`)
      .bind(r2Key)
      .first();
    if (!taken && !(await bucket.head(r2Key))) break;
    if (n > 20) throw new Error(`no free R2 key for ${name}`);
    r2Key = `${day}/${sha256.slice(0, 12)}-${n}-${name}`;
  }
  await bucket.put(r2Key, buf, {
    httpMetadata: { contentType: input.contentType || "text/html" },
    customMetadata: { sourceUrl: input.url, sha256, fetchedAt: at },
  });
  const row = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(ROSTER_PAGE_SOURCE, input.url, r2Key, sha256, data.byteLength, at)
    .first<{ id: number }>();
  return {
    snapshotId: row!.id,
    sourceUrl: input.url,
    r2Key,
    sha256,
    bytes: data.byteLength,
    duplicate,
  };
}

// ── Shape ──────────────────────────────────────────────────────────────────────────────────

export const ROSTER_PAGE_SHAPE_STATUSES = ["shaped", "not_stored", "unreadable"] as const;
export type RosterPageShapeStatus = (typeof ROSTER_PAGE_SHAPE_STATUSES)[number];

export interface ShapeRosterPageResult {
  governmentId: string;
  dryRun: boolean;
  status: RosterPageShapeStatus;
  detail: string | null;
  snapshotId: number | null;
  fetchedAt: string | null;
  /** Officials of the government judged (not retired). */
  officials: number;
  /** Officials whose full name the page prints. */
  listed: number;
  /** Officials with no full name (never matched). */
  skipped: number;
  termsInserted: number;
  /** Existing roster_page terms of this body moved to the newer snapshot. */
  termsUpdated: number;
  termsUnchanged: number;
  /** Listed officials (display names, at most 50), for the hand check. */
  listedNames: string[];
}

/**
 * official_terms from the government's latest stored roster page: one roster_page term (body =
 * the entry's body, body_kind governing, no dates, no office) for each official the page lists. A
 * term of an official the newer page no longer lists is kept, unchanged: it still says what the
 * older page showed on its date. Never creates an official. Dry run by default.
 */
export async function shapeRosterPageTerms(
  db: D1Database,
  bucket: R2Bucket,
  governmentId: string,
  opts: { dryRun?: boolean; now?: Date } = {},
): Promise<ShapeRosterPageResult> {
  const dryRun = opts.dryRun ?? true;
  const entry = rosterPageFor(governmentId);
  if (!entry) {
    throw new RosterPageInputError(
      `government ${governmentId} has no reviewed roster page (core ROSTER_PAGES)`,
      404,
    );
  }
  const out: ShapeRosterPageResult = {
    governmentId,
    dryRun,
    status: "shaped",
    detail: null,
    snapshotId: null,
    fetchedAt: null,
    officials: 0,
    listed: 0,
    skipped: 0,
    termsInserted: 0,
    termsUpdated: 0,
    termsUnchanged: 0,
    listedNames: [],
  };
  const snap = await db
    .prepare(
      `SELECT id, r2_key, fetched_at FROM source_snapshots
       WHERE source = ? AND source_url = ? ORDER BY id DESC LIMIT 1`,
    )
    .bind(ROSTER_PAGE_SOURCE, entry.url)
    .first<{ id: number; r2_key: string; fetched_at: string }>();
  if (!snap) return { ...out, status: "not_stored", detail: `no stored page of ${entry.url}` };
  out.snapshotId = snap.id;
  out.fetchedAt = snap.fetched_at;
  const obj = await bucket.get(snap.r2_key);
  if (!obj) return { ...out, status: "unreadable", detail: `R2 object ${snap.r2_key} missing` };
  const text = rosterPageText(decodePage(await obj.arrayBuffer(), obj.httpMetadata?.contentType));

  const { results: officials } = await db
    .prepare(
      `SELECT id, name_key, display_name FROM officials
       WHERE government_id = ? AND status != 'retired' ORDER BY id`,
    )
    .bind(governmentId)
    .all<{ id: number; name_key: string; display_name: string }>();
  out.officials = officials.length;
  const m = matchRosterPage(
    text,
    officials.map((o) => ({ id: o.id, nameKey: o.name_key, displayName: o.display_name })),
  );
  out.listed = m.listed.length;
  out.skipped = m.skipped;
  out.listedNames = m.listed.slice(0, 50).map((o) => o.displayName);

  const { results: existing } = await db
    .prepare(
      `SELECT id, official_id, snapshot_id FROM official_terms
       WHERE government_id = ? AND source = ? AND body = ?`,
    )
    .bind(governmentId, ROSTER_PAGE_SOURCE, entry.body)
    .all<{ id: number; official_id: number; snapshot_id: number | null }>();
  const termOf = new Map(existing.map((t) => [t.official_id, t]));
  const at = (opts.now ?? new Date()).toISOString();
  const writes: D1PreparedStatement[] = [];
  for (const o of m.listed) {
    const t = termOf.get(o.id);
    if (!t) {
      out.termsInserted++;
      writes.push(
        db
          .prepare(
            `INSERT INTO official_terms (official_id, government_id, body, body_kind, source,
                                         source_url, snapshot_id, updated_at)
             VALUES (?1, ?2, ?3, 'governing', ?4, ?5, ?6, ?7)`,
          )
          .bind(o.id, governmentId, entry.body, ROSTER_PAGE_SOURCE, entry.url, snap.id, at),
      );
    } else if (t.snapshot_id !== snap.id) {
      out.termsUpdated++;
      writes.push(
        db
          .prepare(
            `UPDATE official_terms SET snapshot_id = ?1, source_url = ?2, updated_at = ?3
             WHERE id = ?4`,
          )
          .bind(snap.id, entry.url, at, t.id),
      );
    } else {
      out.termsUnchanged++;
    }
  }
  if (!dryRun) {
    for (let i = 0; i < writes.length; i += 50) await db.batch(writes.slice(i, i + 50));
  }
  return out;
}

// ── Verify ─────────────────────────────────────────────────────────────────────────────────

/**
 * The days a roster_page term covers, for official-verify.ts: from the official's first live vote
 * in a meeting of the page's body (votes prove the seat on those days) to the date the page was
 * fetched (the page proves it then). No vote in that body, or a first vote after the page's date:
 * the term covers nothing (startDate null). The span assumes the seat was held throughout, as an
 * open Legistar term does; a vote after the page's date is not covered until a newer page is.
 */
export function rosterTermSpan(
  firstBodyVote: string | null,
  fetchedAt: string,
): { startDate: string | null; endDate: string } {
  const asOf = fetchedAt.slice(0, 10);
  if (!firstBodyVote || !/^\d{4}-\d{2}-\d{2}$/.test(firstBodyVote) || firstBodyVote > asOf) {
    return { startDate: null, endDate: asOf };
  }
  return { startDate: firstBodyVote, endDate: asOf };
}
