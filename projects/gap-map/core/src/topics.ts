// The public topic trackers (/topics): one registry of topics, the reader that shapes a topic's
// data (docs/research/trackers/<folder>/rows.json and meta.json, format in that folder's README)
// into public rows, and the gate that decides whether a topic is published. The site worker renders
// whatever passes (workers/site/src/topics-page.ts); topic five is one entry here.
//
// A topic is public only when (Desk ruling odw-tracker-pages-2026-12-23):
//   1. it has a TOPICS entry, which names the principal's approval;
//   2. its meta.json says `publishable`; and
//   3. the hand check in its meta.json was made on the exact rows.json now in the folder (same
//      sha256), judged TOPIC_MIN_SAMPLE rows (or every shown row), found TOPIC_MIN_AGREEMENT of
//      them right and found no private person's name.
// scripts/topic-pages.mjs writes only such topics into the site's bundle, and the site asks the
// same gate again before it serves one, so an unchecked topic is never deployed or rendered.
//
// Wording (docs/CONTENT-POLICY.md): what the record says, never an allegation; counts are "found in
// the meetings we read", never "all"; no private person's name, email, phone or home address.
import { stateName, displayName, rowsToCsv, type Row } from "./public-site.js";
import { NAME_SCREEN_VERSION, screenTitle } from "./name-screen.js";
import { SCREEN_MODE } from "./screen-mode.js";
import { sha256Hex } from "./sources.js";
import { wilson } from "./trust.js";

/** The floor a topic's hand check must clear (the standing 95% on at least 60 judged rows). */
export const TOPIC_MIN_SAMPLE = 60;
export const TOPIC_MIN_AGREEMENT = 0.95;

/** The longest quote a topic may publish (docs/CONTENT-POLICY.md): the words that show the point. */
export const TOPIC_QUOTE_MAX = 300;

export const TOPIC_ROWS_FILE = "rows.json";
export const TOPIC_META_FILE = "meta.json";
const ROWS_FORMAT = "odw-tracker-rows/1";
const META_FORMAT = "odw-tracker-meta/1";

export interface TrackerTopic {
  id: string;
  /** The address: /topics/<slug>. */
  slug: string;
  title: string;
  /** The plain first sentence: what this is. */
  summary: string;
  /** The Desk ruling in which the principal approved publishing this topic. */
  approval: string;
  /** Folder under docs/research/trackers. */
  folder: string;
  /**
   * A second filter and count beside the kind of item: a key of the rows' `detail`, whose values
   * are plain labels (several are joined by "; "). Its words come from the data's detail_labels.
   */
  facet: string | null;
}

const APPROVAL = "odw-tracker-pages-2026-12-23";

export const TOPICS: readonly TrackerTopic[] = [
  {
    id: "data-centers",
    slug: "data-centers",
    title: "Data centers in local government records",
    summary:
      "This is a list of local government agenda items about data centers: zoning rules, moratoriums, and named projects.",
    approval: APPROVAL,
    folder: "data-centers",
    facet: null,
  },
  {
    id: "tax-incentives",
    slug: "tax-breaks",
    title: "Local tax breaks and incentive deals",
    summary:
      "This is a list of local government agenda items about tax breaks and other incentives for businesses and development.",
    approval: APPROVAL,
    folder: "tax-incentives",
    facet: "instrument",
  },
  {
    id: "opioid-settlements",
    slug: "opioid-settlement-money",
    title: "Opioid settlement money in local meetings",
    summary:
      "This is a list of local government agenda items about opioid settlement money: joining settlements, planning for the money and spending it.",
    approval: APPROVAL,
    folder: "opioid-settlements",
    facet: null,
  },
  {
    id: "surveillance-technology",
    slug: "police-surveillance-technology",
    title: "Police surveillance technology in local meetings",
    summary:
      "This is a list of local government agenda items about police surveillance technology, such as license plate readers, drones and facial recognition.",
    approval: APPROVAL,
    folder: "surveillance-technology",
    facet: "technology",
  },
];

// ── The data files and the published file ────────────────────────────────────────────────────

/** meta.json's `accuracy`: the hand check of one exact rows.json. */
export interface TopicCheck {
  /** sha256 of the rows.json the sample was drawn from. */
  data_sha256: string;
  checked_at: string;
  seed: number;
  /** Shown rows judged against the official record, and those with every part right. */
  n: number;
  right: number;
  /** Private people's names seen in the judged rows; one is enough to keep the topic out. */
  private_names_found: number;
  /** The parts judged, in plain words ("the quote", "the date", ...); shown on the page. */
  checks: string[];
  /** How the sample was drawn and judged, in plain words; shown on the page. */
  method: string;
}

/** What the page needs from meta.json. */
export interface TopicMeta {
  publishable: boolean;
  as_of: string;
  definition: string;
  searched: {
    items: number;
    governments: number;
    states: number;
    population: number;
    platforms: string[];
  };
  categories: Record<string, string>;
  detail_labels: Record<string, string>;
  /** What the search is estimated to miss, in one plain sentence (`missed.note`). */
  missed: string | null;
  limits: string[];
  /** Words the name screen takes for a person that a reader found to be a place, a firm or a statute. */
  reviewed_names?: string[];
  check: TopicCheck | null;
}

export interface TopicRow {
  id: string;
  state: string;
  gov_id: string;
  government: string;
  date: string;
  /** Other meetings that took the matter up. */
  also: string[];
  body: string | null;
  /** A key of the meta file's categories. */
  category: string;
  /** Our short description. */
  title: string;
  detail: Record<string, string>;
  /** How the portal marked the vote. It can be a vote on a motion ("Table"), not on the item. */
  outcome: "passed" | "failed" | "other" | null;
  /** The record's own word, which can differ from the mark, or stand without one. */
  outcome_text: string | null;
  amounts: number[];
  /** The record's own words, screened (publicText). */
  quote: string;
  url: string;
  /** The file the quote was found in (null when its address is not recorded), and the hash of the
   * copy we stored. */
  source_url: string | null;
  source_sha256: string;
  /** A key of TOPIC_ROW_NOTES, when the row needs a note. */
  label?: string;
  /** The record only reports what a member of the public said: the row says so. */
  resident_words?: true;
  /** Only where the quote has a masked name: the items whose published title can fill it. */
  items?: number[];
}

/** What a row's label tells the reader. */
export const TOPIC_ROW_NOTES: Readonly<Record<string, string>> = {
  agenda_not_matched:
    "From the meeting system's record; we have not matched this meeting's full item list to its printed agenda.",
};

export const RESIDENT_WORDS_NOTE =
  "This item records what a member of the public said, asked or signed up to say, not a step by the government.";

/** The notes a reader needs beside a row. */
export function topicRowNotes(r: Pick<TopicRow, "label" | "resident_words">): string[] {
  const agenda = r.label ? TOPIC_ROW_NOTES[r.label] : undefined;
  return [...(r.resident_words ? [RESIDENT_WORDS_NOTE] : []), ...(agenda ? [agenda] : [])];
}

const NAME_MASK = "[name withheld]";
/** What a mask may stand for: up to 8 words, with nothing a name does not have. */
const isName = (t: string): boolean =>
  /^[^\d;:@]{1,80}$/.test(t) && t.trim() !== "" && t.trim().split(" ").length <= 8;

/**
 * The quote with its masked names filled in from the published title. Only when every other word
 * of the quote stands in the title in the same order: a changed title fills nothing. A mask next
 * to a cut ("...") stays, because nothing says where the name ends; at the quote's own start or end
 * the cut takes it in.
 */
export function fillNames(quote: string, title: string): string {
  if (!quote.includes(NAME_MASK)) return quote;
  const text = foldMarks(title);
  // Words, masks and cuts in turn; the spaces around a cut belong to it.
  const inner = quote
    .replace(/^\.\.\.\s*\[name withheld\][\s,:;]*(?=[^\s.])/, "... ")
    .replace(/(?<=[^\s.]\.?)\s*\[name withheld\]\s*\.\.\.$/, " ...");
  const parts = inner.split(/(\[name withheld\]|\s*\.\.\.\s*)/).filter((p) => p !== "");
  const isCut = (p: string | undefined) => p?.trim() === "...";
  if (parts.some((p, i) => p === NAME_MASK && (isCut(parts[i - 1]) || isCut(parts[i + 1]))))
    return quote;
  const words = parts.findIndex((p) => p !== NAME_MASK && !isCut(p));
  if (words < 0) return quote;
  /** The names in order when `parts` from `n` match the title from `at`, else null. */
  const from = (n: number, at: number): string[] | null => {
    const names: string[] = [];
    let open: "mask" | "cut" | null = n > 0 && parts[n - 1] === NAME_MASK ? "mask" : null;
    let end = 0;
    for (let i = n; i < parts.length; i++) {
      const p = parts[i]!;
      if (p === NAME_MASK) open = "mask";
      else if (isCut(p)) open = "cut";
      else {
        const found = i === n ? at : text.indexOf(p, end + (open ? 1 : 0));
        if (found < 0) return null;
        if (open === "mask") names.push(text.slice(end, found));
        open = null;
        end = found + p.length;
      }
    }
    if (open === "mask") names.push(text.slice(end));
    return names.every(isName) ? names : null;
  };
  for (let at = text.indexOf(parts[words]!); at >= 0; at = text.indexOf(parts[words]!, at + 1)) {
    const names = from(words, at);
    if (!names) continue;
    let n = 0;
    const filled = parts.map((p) => (p === NAME_MASK ? names[n++]! : p)).join("");
    return contactDetail(filled) ? quote : filled;
  }
  return quote;
}

export interface TopicData {
  id: string;
  data_sha256: string;
  meta: TopicMeta;
  /** Shown rows in the checked file, before this module's own guard left any out. */
  file_rows: number;
  /** Different matters among `rows`. */
  matters: number;
  rows: TopicRow[];
}

/** workers/site/src/data/topics.json: the topics that passed when it was generated, nothing else. */
export interface TopicsFile {
  name_screen: string;
  topics: TopicData[];
}

export class TopicDataError extends Error {}

const SHA256_RE = /^[0-9a-f]{64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): v is string =>
  typeof v === "string" &&
  DAY_RE.test(v) &&
  !Number.isNaN(Date.parse(v)) &&
  new Date(v).toISOString().startsWith(v);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isLabels = (v: unknown): v is Record<string, string> =>
  isObject(v) && Object.values(v).every(isText);

function readJson(text: string, where: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new TopicDataError(`${where}: not valid JSON`);
  }
  if (!isObject(raw)) throw new TopicDataError(`${where}: expected an object`);
  return raw;
}

/** Reads meta.json's `accuracy`; throws with the field to fix when the gate could not use it. */
export function parseTopicCheck(raw: unknown, where = `${TOPIC_META_FILE} accuracy`): TopicCheck {
  const bad = (what: string) => new TopicDataError(`${where}: ${what}`);
  if (!isObject(raw)) throw bad("expected an object");
  const { data_sha256, checked_at, seed, n, right, private_names_found, checks, method } = raw;
  if (typeof data_sha256 !== "string" || !SHA256_RE.test(data_sha256))
    throw bad(`data_sha256 must be the 64-character sha256 of the checked ${TOPIC_ROWS_FILE}`);
  if (!isDay(checked_at)) throw bad("checked_at must be YYYY-MM-DD");
  if (!isCount(seed)) throw bad("seed must be a whole number");
  if (!isCount(n) || !isCount(right) || right > n)
    throw bad("n and right must be whole numbers with right <= n");
  if (!isCount(private_names_found)) throw bad("private_names_found must be a whole number");
  if (!isTexts(checks) || !checks.length) throw bad("checks must list the parts judged");
  if (!isText(method)) throw bad("method is required");
  return { data_sha256, checked_at, seed, n, right, private_names_found, checks, method };
}

/** Reads a topic's meta.json; throws with the field to fix. */
export function parseTopicMeta(
  topic: TrackerTopic,
  text: string,
): TopicMeta & { shown_rows: number } {
  const where = `${topic.folder}/${TOPIC_META_FILE}`;
  const raw = readJson(text, where);
  const bad = (what: string) => new TopicDataError(`${where}: ${what}`);
  if (raw["format"] !== META_FORMAT) throw bad(`format must be ${META_FORMAT}`);
  if (raw["topic"] !== topic.folder) throw bad(`topic must be ${topic.folder}`);
  const { publishable, as_of, definition, searched, categories, detail_labels, limits } = raw;
  if (typeof publishable !== "boolean") throw bad("publishable must be true or false");
  if (!isDay(as_of)) throw bad("as_of must be YYYY-MM-DD");
  if (!isText(definition)) throw bad("definition is required");
  if (!isObject(searched)) throw bad("searched is required");
  const { items, governments, states, population, platforms } = searched;
  if (!isCount(items) || !isCount(governments) || !isCount(states) || !isCount(population))
    throw bad("searched needs items, governments, states and population as whole numbers");
  if (!isTexts(platforms) || !platforms.length) throw bad("searched.platforms is required");
  if (!isLabels(categories)) throw bad("categories must map each key to its words");
  if (!isLabels(detail_labels)) throw bad("detail_labels must map each key to its words");
  if (topic.facet && !Object.hasOwn(detail_labels, topic.facet))
    throw bad(`detail_labels has no "${topic.facet}", which this topic filters by`);
  if (!isTexts(limits) || !limits.length) throw bad("limits is required");
  const counts = raw["counts"];
  if (!isObject(counts) || !isCount(counts["rows"])) throw bad("counts.rows is required");
  const missed = raw["missed"] ?? null;
  if (missed !== null && !(isObject(missed) && isText(missed["note"])))
    throw bad("missed must be null or hold a plain sentence in note");
  const accuracy = raw["accuracy"] ?? null;
  const reviewed: unknown = raw["reviewed_names"] ?? [];
  if (!isTexts(reviewed)) throw bad("reviewed_names must be a list of words");
  return {
    publishable,
    as_of,
    definition,
    searched: { items, governments, states, population, platforms },
    categories,
    detail_labels,
    missed: missed === null ? null : (missed["note"] as string),
    limits,
    ...(reviewed.length ? { reviewed_names: reviewed } : {}),
    check: accuracy === null ? null : parseTopicCheck(accuracy, `${where} accuracy`),
    shown_rows: counts["rows"],
  };
}

/** Why a topic is not published, or null when it is. Every surface asks this and nothing else. */
export function topicBlocker(
  topic: TrackerTopic | undefined,
  data: Pick<TopicData, "data_sha256" | "file_rows"> & {
    meta: Pick<TopicMeta, "publishable" | "check">;
  },
): string | null {
  if (!topic) return "not in the registry";
  if (!topic.approval) return "no approval recorded";
  if (data.file_rows < 1) return "no rows to show";
  if (!data.meta.publishable) return "its meta file says not publishable";
  const { check } = data.meta;
  if (!check) return "no hand check recorded";
  if (check.data_sha256 !== data.data_sha256) return "the check was made on another data file";
  if (check.n > data.file_rows) return "the check judged more rows than the file shows";
  const needed = Math.min(TOPIC_MIN_SAMPLE, data.file_rows);
  if (check.n < needed) return `only ${check.n} rows checked (${needed} needed)`;
  if (check.right > check.n || check.right / check.n < TOPIC_MIN_AGREEMENT)
    return `${check.right} of ${check.n} right (${TOPIC_MIN_AGREEMENT * 100}% needed)`;
  if (check.private_names_found !== 0)
    return `the check found ${check.private_names_found} private names`;
  return null;
}

export interface PublishedTopic {
  topic: TrackerTopic;
  data: TopicData;
  check: TopicCheck;
}

/** The topics a visitor may see, in registry order. */
export function publishedTopics(
  file: TopicsFile,
  registry: readonly TrackerTopic[] = TOPICS,
): PublishedTopic[] {
  return registry.flatMap((topic) => {
    const data = file.topics.find((t) => t.id === topic.id);
    const check = data?.meta.check;
    if (!data?.rows.length || !check || topicBlocker(topic, data) !== null) return [];
    return [{ topic, data, check }];
  });
}

// ── The pages' own privacy guard ─────────────────────────────────────────────────────────────

const EMAIL_RE = /[\w.%+-]*[A-Za-z][\w.%+-]*@(?!\s?\$)/;
// North American numbers only: an area code or exchange never starts with 0 or 1, account codes do.
const PHONE_RE =
  /(?<![\d-])(?:\+?1[-. ]?)?(?:\([2-9]\d{2}\)\s?|[2-9]\d{2}[-–. ])[2-9]\d{2}[-–. ]\d{4}(?!\d|-\d)/;
// A street address is normal in an agenda (a project's site). It is a person's only when the words
// before it say someone lives there, or when it follows a withheld name.
const HOME_ADDRESS_RE =
  /(?:\b(?:resid(?:es|ing) (?:at|on)|resident (?:of|at)|liv(?:es?|ing) (?:at|on)|home address)\b[^.;]{0,20}|\[(?:name withheld|name removed|resident)\][\s,(–-]*(?:of |at )?)\b\d{1,6} (?:[NSEW]\.? )?(?:[A-Z]\w+|\d+(?:st|nd|rd|th))(?: \w+){0,3} (?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Ct|Court|Blvd|Boulevard|Way|Cir|Circle|Pl|Place|Ter|Terrace|Pkwy|Parkway|Trail|Highway|Hwy)\b/i;

/** What contact detail a text holds, or null. The source must be fixed: it is public too. */
export function contactDetail(text: string): string | null {
  if (EMAIL_RE.test(text)) return "an email address";
  if (PHONE_RE.test(text)) return "a phone number";
  if (HOME_ADDRESS_RE.test(text)) return "a person's street address";
  return null;
}

// Minutes, letters and slots that only report what a resident said or will say. Such a row is shown
// with a note that says so (RESIDENT_WORDS_NOTE); an item titled "Public comment on the ordinance" is the government's own and stays.
const RESIDENT_WORDS_RE =
  /\bresident ?#\d|\[resident\]|\bhear from an? (?:citizen|resident)\b|\bwe the people\b|\bregards,|\bcorrespondence #\d|\b(?:residents?|speakers?|citizens?|commenters?|members? of the public)\b[^.;]{0,80}\b(?<!\bas )(?:spoke|expressed|asked|requested|advocated|commented|urged|opposed|said|stated|voiced|shared)\b(?! by\b)|\bexpressed (?:that|support|opposition|concerns?)\b/i;
// The same, from our own description of the row.
const RESIDENT_TITLE_RE =
  /^public (?:asks|comment (?:opposing|against|supporting|from))\b|\b(?:raised|stated) in public comment\b|^(?:residents?|citizens?) (?:spoke|asked)\b/i;

const foldMarks = (t: string): string =>
  t
    .replace(/\s+/g, " ")
    .replace(/\[name removed\]/gi, "[name withheld]")
    .trim();

/** True when the record only reports a resident's own comment or request. */
export const isResidentComment = (quote: string, title = ""): boolean =>
  RESIDENT_WORDS_RE.test(quote) || RESIDENT_TITLE_RE.test(title);

/**
 * The record's words as we may show them: spaces folded and every name the private-name screen
 * flags masked (in "names" mode, screen-mode.ts). A second line only: the data file is public too
 * and must already be clean, and the screen misses names, so a topic's hand check looks for them (.claude/skills/topic-pages).
 * The source marks a removed name in two ways; the page explains one, so both read the same.
 * `reviewed` (the meta file's reviewed_names) are words a reader found not to be a person: the
 * screen does not see them, so a page never says "City of [name withheld]" for a city.
 */
export function publicText(text: string, reviewed: readonly string[] = []): string {
  let out = foldMarks(text);
  if (SCREEN_MODE === "full") return out;
  const kept = reviewed.filter((w) => out.includes(w)).sort((a, b) => b.length - a.length);
  // A lower-case token with a digit is never read as a name.
  const token = (i: number) => `x${i}reviewed`;
  kept.forEach((w, i) => {
    const re = new RegExp(
      `(?<![\\p{L}\\d])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`,
      "gu",
    );
    out = out.replace(re, token(i));
  });
  // Masking one name can bring a neighbour into view, so screen until nothing more is found.
  for (let i = 0; i < 5; i++) {
    const s = screenTitle(out);
    if (!s.flagged || s.masked === out) break;
    out = s.masked;
  }
  return kept.reduce((t, w, i) => t.replaceAll(token(i), () => w), out);
}

// ── Shaping a data file ──────────────────────────────────────────────────────────────────────

const OUTCOMES = ["passed", "failed", "other"] as const;
const isWebAddress = (v: unknown): v is string =>
  typeof v === "string" && /^https?:\/\/[^\s/]+\S*$/.test(v);

export interface ShapedTopic {
  rows: TopicRow[];
  file_rows: number;
  matters: number;
  /** Ids of the rows that only report a resident's words, and say so. */
  resident: string[];
  /** Rows that read like a resident's words without the mark: a reader decides, never the page. */
  unmarked: string[];
  /** Contact details in the file, as "id: what": the topic must not be built. */
  contacts: string[];
  /** Ids of quotes over TOPIC_QUOTE_MAX: the topic must not be built. */
  long: string[];
  /** Ids where the name screen still found something to mask. */
  masked: string[];
}

/** rows.json as public rows, newest first. Throws on anything the page could not show. */
export function shapeTopicRows(
  topic: TrackerTopic,
  meta: Pick<TopicMeta, "as_of" | "categories" | "detail_labels" | "reviewed_names">,
  text: string,
): ShapedTopic {
  const where = `${topic.folder}/${TOPIC_ROWS_FILE}`;
  const raw = readJson(text, where);
  if (raw["format"] !== ROWS_FORMAT)
    throw new TopicDataError(`${where}: format must be ${ROWS_FORMAT}`);
  if (raw["topic"] !== topic.folder)
    throw new TopicDataError(`${where}: topic must be ${topic.folder}`);
  if (raw["as_of"] !== meta.as_of)
    throw new TopicDataError(`${where}: as_of differs from ${TOPIC_META_FILE}`);
  const list = raw["rows"];
  if (!Array.isArray(list)) throw new TopicDataError(`${where}: rows is required`);

  const show = (t: string): string => publicText(t, meta.reviewed_names);
  const seen = new Set<string>();
  const matters = new Set<string>();
  const out: ShapedTopic = {
    rows: [],
    file_rows: 0,
    matters: 0,
    resident: [],
    unmarked: [],
    contacts: [],
    long: [],
    masked: [],
  };
  list.forEach((r: unknown, i) => {
    const fail = (what: string) => new TopicDataError(`${where} row ${i + 1}: ${what}`);
    if (!isObject(r)) throw fail("expected an object");
    const { id, state, gov_id, government, date, body, category, title, quote } = r;
    if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,30}$/.test(id))
      throw fail("id is missing or malformed");
    if (seen.has(id)) throw fail(`id ${id} appears twice`);
    seen.add(id);
    if (r["status"] === "held") return;
    if (r["status"] !== "shown") throw fail("status must be shown or held");
    if (typeof state !== "string" || !/^[A-Z]{2}$/.test(state) || stateName(state) === state)
      throw fail("unknown state");
    if (typeof gov_id !== "string" || !/^[A-Za-z0-9]{1,20}$/.test(gov_id))
      throw fail("gov_id is missing or malformed");
    if (!isText(government)) throw fail("government is missing");
    if (!isDay(date)) throw fail("date must be YYYY-MM-DD");
    const dates = r["dates"];
    if (!Array.isArray(dates) || !dates.every(isDay)) throw fail("dates must be YYYY-MM-DD");
    if (body !== null && typeof body !== "string") throw fail("body must be text or null");
    if (typeof category !== "string" || !Object.hasOwn(meta.categories, category))
      throw fail(`category "${String(category)}" is not in ${TOPIC_META_FILE}`);
    if (!isText(title)) throw fail("title is missing");
    if (!isText(quote)) throw fail("quote is missing");
    const detail = r["detail"];
    if (!isLabels(detail)) throw fail("detail must map each key to text");
    for (const k of Object.keys(detail))
      if (!Object.hasOwn(meta.detail_labels, k)) throw fail(`detail "${k}" has no label`);
    const outcome = r["outcome"] ?? null;
    if (outcome !== null && !(OUTCOMES as readonly unknown[]).includes(outcome))
      throw fail("unknown outcome");
    const said = r["outcome_text"] ?? null;
    if (said !== null && typeof said !== "string") throw fail("outcome_text must be text or null");
    const amounts = r["amounts"];
    if (
      !Array.isArray(amounts) ||
      !amounts.every((a): a is number => typeof a === "number" && Number.isFinite(a) && a >= 0)
    )
      throw fail("amounts must be numbers");
    if (r["evidence"] !== "document" && r["evidence"] !== "record")
      throw fail("a shown row needs a word-for-word quote (evidence document or record)");
    const { record_url, source_url, sha256, matter_key } = r;
    if (!isWebAddress(record_url)) throw fail("record_url must be a web address");
    if (source_url !== null && !isWebAddress(source_url))
      throw fail("source_url must be a web address or null");
    if (typeof sha256 !== "string" || !SHA256_RE.test(sha256)) throw fail("sha256 is malformed");
    if (!isText(matter_key)) throw fail("matter_key is missing");
    const { label, item_ids } = r;
    if (
      label !== undefined &&
      !(typeof label === "string" && Object.hasOwn(TOPIC_ROW_NOTES, label))
    )
      throw fail("unknown label");
    const items = Array.isArray(item_ids) ? item_ids.filter((x) => Number.isInteger(x)) : [];

    out.file_rows++;
    if (foldMarks(quote).length > TOPIC_QUOTE_MAX) out.long.push(id);
    const texts = [title, quote, body ?? "", said ?? "", ...Object.values(detail)];
    // As written and as shown: masking a name can turn a plain address into a person's.
    for (const what of new Set([...texts, ...texts.map(show)].map(contactDetail)))
      if (what) out.contacts.push(`${id}: ${what}`);
    const { resident_words } = r;
    if (resident_words !== undefined && resident_words !== true)
      throw fail("resident_words must be true or absent");
    const resident = resident_words === true;
    if (resident) out.resident.push(id);
    else if (isResidentComment(quote, title)) out.unmarked.push(id);
    if (texts.some((t) => show(t) !== foldMarks(t))) out.masked.push(id);
    matters.add(matter_key);
    out.rows.push({
      id,
      state,
      gov_id,
      government: displayName(government),
      date,
      also: [...new Set(dates)].filter((d) => d !== date).sort(),
      body: body?.trim() ? show(body) : null,
      category,
      title: show(title),
      detail: Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, show(v)])),
      outcome: outcome as TopicRow["outcome"],
      outcome_text: said?.trim() ? show(said) : null,
      amounts,
      quote: show(quote),
      url: record_url,
      source_url,
      source_sha256: sha256,
      ...(typeof label === "string" ? { label } : {}),
      ...(resident ? { resident_words: true as const } : {}),
      ...(show(quote).includes(NAME_MASK) && items.length ? { items: items as number[] } : {}),
    });
  });
  out.matters = matters.size;
  out.rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  return out;
}

export interface TopicsBuild {
  file: TopicsFile;
  left_out: { id: string; reason: string }[];
  /** Topics that pass the gate but hold a contact detail or a long quote: the build must fail. */
  failed: { id: string; reason: string }[];
  /** Things to fix or know, for every topic with data, published or not. */
  notes: { id: string; note: string }[];
}

/**
 * The site's file from docs/research/trackers, with the reason for each topic left out. `read`
 * returns a file's text, or null when it is missing.
 */
export async function buildTopicsFile(
  read: (folder: string, file: string) => string | null,
  registry: readonly TrackerTopic[] = TOPICS,
): Promise<TopicsBuild> {
  const out: TopicsBuild = {
    file: { name_screen: NAME_SCREEN_VERSION, topics: [] },
    left_out: [],
    failed: [],
    notes: [],
  };
  for (const topic of registry) {
    const { id } = topic;
    const rowsText = read(topic.folder, TOPIC_ROWS_FILE);
    const metaText = read(topic.folder, TOPIC_META_FILE);
    if (rowsText === null || metaText === null) {
      out.left_out.push({ id, reason: "no data" });
      continue;
    }
    const { shown_rows, ...meta } = parseTopicMeta(topic, metaText);
    const { rows, file_rows, matters, ...found } = shapeTopicRows(topic, meta, rowsText);
    if (shown_rows !== file_rows)
      throw new TopicDataError(
        `${topic.folder}: ${TOPIC_META_FILE} counts ${shown_rows} shown rows, ${TOPIC_ROWS_FILE} has ${file_rows}`,
      );
    if (found.contacts.length)
      out.notes.push({ id, note: `contact details to remove: ${found.contacts.join(", ")}` });
    const tooLong = `quotes over ${TOPIC_QUOTE_MAX} characters`;
    if (found.long.length) out.notes.push({ id, note: `${tooLong}: ${found.long.join(", ")}` });
    if (found.resident.length)
      out.notes.push({
        id,
        note: `only a resident's words, shown with a note: ${found.resident.join(", ")}`,
      });
    if (found.masked.length)
      out.notes.push({
        id,
        note: `a name masked that the file still shows: ${found.masked.join(", ")}`,
      });

    const data_sha256 = await sha256Hex(new TextEncoder().encode(rowsText).buffer as ArrayBuffer);
    const data: TopicData = { id, data_sha256, meta, file_rows, matters, rows };
    const reason = topicBlocker(topic, data) ?? (rows.length ? null : "no rows to show");
    if (reason !== null) out.left_out.push({ id, reason });
    else if (found.contacts.length)
      out.failed.push({ id, reason: `the data holds ${found.contacts.join(", ")}` });
    else if (found.unmarked.length)
      out.failed.push({ id, reason: `rows that read like a resident's words, not marked: ${found.unmarked.join(", ")}` }); // prettier-ignore
    else if (found.long.length)
      out.failed.push({ id, reason: `${tooLong}: ${found.long.join(", ")}` });
    else out.file.topics.push(data);
  }
  return out;
}

// ── Reading a topic: numbers, filters, download ──────────────────────────────────────────────

export interface TopicNumbers {
  items: number;
  governments: number;
  states: number;
  first: string;
  last: string;
  /** Items on agendas for meetings after the data's as-of date. */
  upcoming: number;
}

export function topicNumbers(data: TopicData): TopicNumbers {
  const dates = data.rows.map((r) => r.date).sort();
  return {
    items: data.rows.length,
    governments: new Set(data.rows.map((r) => r.gov_id)).size,
    states: new Set(data.rows.map((r) => r.state)).size,
    first: dates[0] ?? "",
    last: dates.at(-1) ?? "",
    upcoming: dates.filter((d) => d > data.meta.as_of).length,
  };
}

/** The hand check as the page states it: the share right and its Wilson 95% interval. */
export function topicAccuracy(check: TopicCheck): { pct: string; low: string; high: string } {
  const ci = wilson(check.right, check.n);
  return {
    pct: ((check.right / check.n) * 100).toFixed(1),
    low: (ci?.low ?? 0).toFixed(1),
    high: (ci?.high ?? 0).toFixed(1),
  };
}

/** Dollar amounts as an item states them, apart: "$50,175; $10,035". Never added up. */
export function statedAmounts(amounts: readonly number[]): string | null {
  const parts = amounts.map((a) => {
    const cents = a % 1 !== 0;
    return `$${a.toLocaleString("en-US", {
      minimumFractionDigits: cents ? 2 : 0,
      maximumFractionDigits: 2,
    })}`;
  });
  return parts.length ? [...new Set(parts)].join("; ") : null;
}

/** The build adds the votes to the wording only where the portal gave no result. */
const VOTES_ONLY_RE = /; vote \d+ to \d+$/;
const PASS_RE =
  /^(?:item |motion |resolution |ordinance )?(?:approved?|adopt(?:ed)?|pass(?:ed)?|enact(?:ed)?|carried)\b/i;
const FAIL_RE =
  /^(?:item |motion |resolution |ordinance )?(?:denied|defeated|fail(?:ed)?|rejected)\b/i;
// Words that make an approval something else: "Approve to table", "approved as amended" stays.
const UNSURE_RE =
  /\b(?:tabl|postpon|defer|den(?:y|ied)|fail|reject|withdr|refer|continu|recommend|not)\w*/i;

/**
 * The outcome in words that hold whatever the portal's mark means. "Passed" or "failed" is said
 * only when the record's own word agrees; otherwise the word leads and the mark follows it.
 */
export function outcomeWords(r: Pick<TopicRow, "outcome" | "outcome_text">): string {
  const { outcome, outcome_text: said } = r;
  const mark = outcome === "passed" || outcome === "failed" ? outcome : null;
  if (!said) {
    if (mark) return `The portal marks the vote as ${mark}`;
    return outcome === null ? "No outcome recorded" : "The portal gives no pass or fail";
  }
  const agrees =
    mark === "passed" ? PASS_RE.test(said) && !UNSURE_RE.test(said) : FAIL_RE.test(said);
  // "Approve" is only the motion's name; its votes carried it (carriedByCount in the build script).
  if (mark === "passed" && VOTES_ONLY_RE.test(said) && !/^(?:approved|adopted)\b/i.test(said))
    return `Passed by the votes listed (“${said}”); the portal gives no result`;
  if (mark && agrees)
    return `Recorded outcome: ${mark}${said.toLowerCase() === mark ? "" : ` (“${said}”)`}`;
  return `The record says “${said}”${mark ? `; the portal marks the vote as ${mark}` : ""}`;
}

/** One way to sort a topic's rows. `values` is what a row counts under; none is [""]. */
export interface TopicFacet {
  /** The name in the address. */
  key: string;
  label: string;
  values: (r: TopicRow) => string[];
  words: (value: string) => string;
}

/** The kind of item, then the topic's own second facet when it has one. */
export function topicFacets(topic: TrackerTopic, meta: TopicMeta): TopicFacet[] {
  const { facet } = topic;
  return [
    {
      key: "kind",
      label: "Kind of item",
      values: (r) => [r.category],
      words: (v) => meta.categories[v] ?? v,
    },
    ...(facet
      ? [
          {
            key: facet,
            label: meta.detail_labels[facet] ?? facet,
            values: (r: TopicRow) => (r.detail[facet] ?? "").split(";").map((v) => v.trim()),
            words: (v: string) => v || "Not named in the title",
          },
        ]
      : []),
  ];
}

/** Items and governments per value of one facet, most items first. */
export function facetCounts(
  data: TopicData,
  facet: TopicFacet,
): { value: string; items: number; governments: number }[] {
  const by = new Map<string, { items: number; govs: Set<string> }>();
  for (const r of data.rows)
    for (const value of new Set(facet.values(r))) {
      const e = by.get(value) ?? { items: 0, govs: new Set<string>() };
      e.items++;
      e.govs.add(r.gov_id);
      by.set(value, e);
    }
  return [...by]
    .map(([value, e]) => ({ value, items: e.items, governments: e.govs.size }))
    .sort((a, b) => b.items - a.items || a.value.localeCompare(b.value));
}

export interface TopicFilter {
  state: string;
  place: string;
  q: string;
  /** One row by its id: the address to cite a single item by. */
  id: string;
  /** The chosen value per facet, or null for any. */
  facets: (string | null)[];
}

const FILTER_TEXT_MAX = 80;
/** A facet's blank value in the address ("" already means "any"). */
export const BLANK_FACET = "none";

const fold = (s: string): string =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Filters from the address. A value that means nothing here is ignored, not an error. */
export function parseTopicFilter(p: PublishedTopic, params: URLSearchParams): TopicFilter {
  const text = (k: string) => (params.get(k) ?? "").trim().slice(0, FILTER_TEXT_MAX);
  const state = text("state").toUpperCase();
  return {
    state: /^[A-Z]{2}$/.test(state) && stateName(state) !== state ? state : "",
    place: text("place"),
    q: text("q"),
    id: text("id"),
    facets: topicFacets(p.topic, p.data.meta).map((f) => {
      const asked = params.get(f.key) ?? "";
      const value = asked === BLANK_FACET ? "" : asked;
      return asked !== "" && p.data.rows.some((r) => f.values(r).includes(value)) ? value : null;
    }),
  };
}

/** The filter as a query string, without empty parts ("" when nothing is set). */
export function topicFilterQuery(p: PublishedTopic, f: TopicFilter): string {
  const q = new URLSearchParams();
  for (const k of ["state", "place", "q", "id"] as const) if (f[k]) q.set(k, f[k]);
  topicFacets(p.topic, p.data.meta).forEach((facet, i) => {
    const value = f.facets[i];
    if (value !== null && value !== undefined) q.set(facet.key, value || BLANK_FACET);
  });
  return q.toString();
}

/** Every word of `q` must appear in what the page shows for the item, its place apart. */
export function filterTopicRows(p: PublishedTopic, f: TopicFilter): TopicRow[] {
  const facets = topicFacets(p.topic, p.data.meta);
  const place = fold(f.place);
  const words = fold(f.q).split(" ").filter(Boolean);
  return p.data.rows.filter((r) => {
    if (f.id && r.id !== f.id) return false;
    if (f.state && r.state !== f.state) return false;
    if (
      facets.some((x, i) => typeof f.facets[i] === "string" && !x.values(r).includes(f.facets[i]))
    )
      return false;
    if (place && !fold(r.government).includes(place)) return false;
    if (!words.length) return true;
    const hay = fold(
      [
        r.title,
        r.quote,
        r.body ?? "",
        statedAmounts(r.amounts) ?? "",
        p.data.meta.categories[r.category] ?? "",
        ...Object.values(r.detail),
      ].join(" "),
    );
    return words.every((w) => hay.includes(w));
  });
}

/** The detail keys the topic's rows use, in the meta file's order. */
export const topicDetailKeys = (data: TopicData): string[] =>
  Object.keys(data.meta.detail_labels).filter((k) => data.rows.some((r) => r.detail[k]));

/** The download's columns; the header of an empty result. */
export function topicCsvColumns(data: TopicData): string[] {
  return [
    "row_id",
    "state",
    "government",
    "government_id",
    "meeting_date",
    "other_meeting_dates",
    "meeting_body",
    "kind",
    "description",
    ...topicDetailKeys(data),
    "portal_vote_mark",
    "outcome_in_the_record",
    "amounts_stated",
    "quote",
    "official_record",
    "source_file",
    "source_file_sha256",
    "note",
    "directory_page",
  ];
}

export function topicCsv(data: TopicData, rows: readonly TopicRow[]): string {
  const columns = topicCsvColumns(data);
  return rowsToCsv(
    rows.map((r): Row => {
      const all: Row = {
        ...r.detail,
        row_id: r.id,
        state: r.state,
        government: r.government,
        government_id: r.gov_id,
        meeting_date: r.date,
        other_meeting_dates: r.also.join("; ") || null,
        meeting_body: r.body,
        kind: data.meta.categories[r.category] ?? r.category,
        description: r.title,
        portal_vote_mark: VOTES_ONLY_RE.test(r.outcome_text ?? "") ? null : r.outcome,
        outcome_in_the_record: r.outcome_text,
        amounts_stated: statedAmounts(r.amounts),
        quote: r.quote,
        official_record: r.url,
        source_file: r.source_url,
        source_file_sha256: r.source_sha256,
        note: topicRowNotes(r).join(" ") || null,
        directory_page: `https://opendataworks.org/g/${r.gov_id}`,
      };
      return Object.fromEntries(columns.map((c) => [c, all[c] ?? null]));
    }),
    columns,
  );
}
