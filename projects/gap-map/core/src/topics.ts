// The public topic trackers (/topics): one registry of topics, the reader that shapes a topic's
// evidence CSV into public rows, and the gate that decides whether a topic is published. The site
// worker renders whatever passes (workers/site/src/topics-page.ts); topic five is one entry here.
//
// A topic is public only when (Desk ruling odw-tracker-pages-2026-12-23):
//   1. it has a TOPICS entry, which names the principal's approval;
//   2. its folder in docs/research holds a check.json that passes TOPIC_MIN_SAMPLE and
//      TOPIC_MIN_AGREEMENT; and
//   3. that check was made on the exact data file now in the folder (same sha256).
// scripts/topic-pages.mjs writes only such topics into the site's bundle, and the site asks the
// same gate again before it serves one, so an unchecked topic is never deployed or rendered.
//
// Wording (docs/CONTENT-POLICY.md): what the record says, never an allegation; counts are "found in
// the meetings we read", never "all"; no private person's name, email address or phone number.
import { stateName, displayName, rowsToCsv, type Row } from "./public-site.js";
import { NAME_SCREEN_VERSION, screenTitle } from "./name-screen.js";
import { sha256Hex } from "./sources.js";
import { csvRecords } from "./trust-evidence.js";
import { wilson } from "./trust.js";

/** The floor a topic's hand check must clear (the standing 95% on at least 60 judged rows). */
export const TOPIC_MIN_SAMPLE = 60;
export const TOPIC_MIN_AGREEMENT = 0.95;

/** The check's file name in each topic's folder. */
export const TOPIC_CHECK_FILE = "check.json";

/** One way to sort a topic's rows: a coded column of the evidence file and the words for each code. */
export interface TopicFacet {
  /** The query-string name and the CSV column of the download. */
  key: string;
  /** The evidence file's column. */
  column: string;
  label: string;
  /** Every code the column may hold; a code not listed here fails the build. "" is a blank cell. */
  values: Readonly<Record<string, string>>;
}

export interface TrackerTopic {
  id: string;
  /** The address: /topics/<slug>. */
  slug: string;
  title: string;
  /** The plain first sentence: what this is. */
  summary: string;
  /** The Desk ruling in which the principal approved publishing this topic. */
  approval: string;
  /** Folder and evidence file under docs/research. */
  folder: string;
  file: string;
  /** The first facet is the one the page counts in a table; each is a filter. */
  facets: readonly [TopicFacet, ...TopicFacet[]];
  /** The evidence file's column with the money an item states, when it has one. */
  amountColumn: string | null;
  /** The file records what the portal says happened (its `outcome` column). */
  hasOutcome: boolean;
  /** One sentence beside the headline numbers: what they lean toward. */
  lean: string;
  looked: string;
  notLooked: readonly string[];
  caveats: readonly string[];
  /** Codes of the first facet whose quote is a resident's own words: never shown. */
  withholdQuote: readonly string[];
}

const APPROVAL = "odw-tracker-pages-2026-12-23";
const LOOKED =
  "Agendas and meeting records that local governments publish on three meeting portals we can read: Legistar, CivicClerk and eScribe.";
const LEAN =
  "We read three meeting portals. Larger places use them more, so most small towns are missing.";
const NOT_ELSEWHERE =
  "Governments that publish their meetings anywhere else, such as AgendaCenter or their own website. Most small towns are in this group, so this list leans toward larger places.";
const NOT_ATTACHMENTS =
  "Most attachments. An item whose title does not name the subject can be missing.";
const ON_AGENDA =
  "An item on an agenda was not necessarily approved. The official record says what happened.";

export const TOPICS: readonly TrackerTopic[] = [
  {
    id: "datacenter",
    slug: "data-centers",
    title: "Data centers in local government records",
    summary:
      "This is a list of local government agenda items and records about data centers: zoning rules, moratoriums, and named projects.",
    approval: APPROVAL,
    folder: "datacenter-pilot",
    file: "datacenter_evidence.csv",
    facets: [
      {
        key: "kind",
        column: "cls",
        label: "Kind of item",
        values: {
          rules: "Zoning or siting rules",
          moratorium_proposed: "Moratorium on the agenda or proposed",
          moratorium_adopted: "Moratorium adopted or extended",
          in_progress: "Named project, no final decision recorded",
          approved: "Named project approved",
          rejected: "Named project rejected",
          withdrawn: "Named project withdrawn",
          secrecy: "Project under a code name or in a closed session",
          rule_nda: "Rule on non-disclosure agreements",
          asked_only: "Resident request or brief mention",
          public_comment: "Public comment",
        },
      },
    ],
    amountColumn: null,
    hasOutcome: false,
    lean: LEAN,
    looked: LOOKED,
    notLooked: [
      NOT_ELSEWHERE,
      "Projects that a record names only by a company or code name we do not know.",
      "Every result on busy portals: some portal searches return a limited number of results.",
    ],
    caveats: [
      ON_AGENDA,
      "Where a record holds a resident's own words, we link to it and do not repeat them.",
    ],
    withholdQuote: ["asked_only", "public_comment"],
  },
  {
    id: "tax_incentives",
    slug: "tax-breaks",
    title: "Local tax breaks and incentive deals",
    summary:
      "This is a list of local government agenda items about tax breaks and other incentives for businesses and development.",
    approval: APPROVAL,
    folder: "tax-incentives-pilot",
    file: "evidence.csv",
    facets: [
      {
        key: "kind",
        column: "instrument",
        label: "Kind of incentive",
        values: {
          tif: "Tax increment financing or reinvestment district",
          grant_or_agreement: "Grant or incentive agreement",
          abatement: "Tax abatement",
          ch380_381: "Texas Chapter 380 or 381 agreement",
          pilot: "Payment or fee in lieu of tax",
          cra_exemption: "Ohio Community Reinvestment Area exemption",
          enterprise_zone: "Enterprise zone",
          revenue_bond: "Revenue bonds",
          nmtc: "New Markets Tax Credit",
          "": "Kind not stated in the item",
        },
      },
      {
        key: "action",
        column: "cls",
        label: "What the item does",
        values: {
          deal: "A specific deal",
          district: "A district created or changed",
          policy: "Incentive policy",
          policy_nda: "Rule on non-disclosure agreements",
          terminated: "A deal or district ended",
          secrecy: "Project under a code name or in a closed session",
          secrecy_terminated: "Ended, project under a code name",
        },
      },
    ],
    amountColumn: "amount_stated",
    hasOutcome: true,
    lean: LEAN,
    looked: LOOKED,
    notLooked: [NOT_ELSEWHERE, NOT_ATTACHMENTS],
    caveats: [
      ON_AGENDA,
      "Amounts are what an item states. They mix caps, estimates and awards, so do not add them up.",
      "States differ in how they name incentives, which affects what a search finds. Do not compare states as rates.",
    ],
    withholdQuote: [],
  },
  {
    id: "opioid_settlements",
    slug: "opioid-settlement-money",
    title: "Opioid settlement money in local meetings",
    summary:
      "This is a list of local government agenda items about opioid settlement money: joining settlements, planning for the money and spending it.",
    approval: APPROVAL,
    folder: "opioid-settlements-pilot",
    file: "evidence.csv",
    facets: [
      {
        key: "kind",
        column: "cls",
        label: "Kind of item",
        values: {
          allocation: "Spending decision",
          participation: "Joining a settlement",
          plan: "Spending plan, program or rule",
          committee: "Advisory committee",
          report: "Report",
          funds_in: "Grant applied for or accepted",
          litigation: "Closed session on the lawsuits",
          fund_transfer: "Transfer out of a settlement fund",
        },
      },
    ],
    amountColumn: "amount_stated",
    hasOutcome: true,
    lean: LEAN,
    looked: LOOKED,
    notLooked: [
      NOT_ELSEWHERE,
      NOT_ATTACHMENTS,
      "Items about opioids that do not say the money comes from a settlement.",
    ],
    caveats: [
      ON_AGENDA,
      "Amounts are what an item states, such as a contract's total. They are not audited and are not money paid.",
    ],
    withholdQuote: [],
  },
  {
    id: "surveillance_tech",
    slug: "police-surveillance-technology",
    title: "Police surveillance technology in local meetings",
    summary:
      "This is a list of local government agenda items about police surveillance technology, such as license plate readers, drones and facial recognition.",
    approval: APPROVAL,
    folder: "surveillance-tech-pilot",
    file: "evidence.csv",
    facets: [
      {
        key: "kind",
        column: "tech",
        label: "Technology",
        values: {
          alpr: "License plate readers",
          drone: "Drones",
          surveillance_general: "Surveillance ordinances and oversight",
          rtcc_analytics: "Real-time centers and analytics",
          multiple: "Several technologies",
          facial_recognition: "Facial recognition",
          gunshot: "Gunshot detection",
        },
      },
      {
        key: "action",
        column: "cls",
        label: "What the item does",
        values: {
          contract_new: "New contract or purchase",
          contract_renewal: "Contract renewal or change",
          funding_grant: "Grant or other funding",
          policy_rules: "Use policy or rules",
          oversight_review: "Oversight report or review",
          data_sharing: "Agreement to share data or equipment",
          ban_or_end: "Proposal to ban, end or defund",
          discussion: "Discussion or presentation",
          other_resolution: "Other resolution",
        },
      },
    ],
    amountColumn: "amount",
    hasOutcome: true,
    lean: LEAN,
    looked: LOOKED,
    notLooked: [
      NOT_ELSEWHERE,
      NOT_ATTACHMENTS,
      "Body cameras, ordinary security cameras, counter-drone systems and parking-only plate readers: we left these out.",
    ],
    caveats: [ON_AGENDA, "Amounts are what an item states, not money paid."],
    withholdQuote: [],
  },
];

// ── The check and the published file ─────────────────────────────────────────────────────────

/** docs/research/<folder>/check.json: the hand check of one exact data file. */
export interface TopicCheck {
  /** sha256 of the evidence CSV the sample was drawn from. */
  data_sha256: string;
  /** The day the meetings were last read into the file (YYYY-MM-DD): the page's "as of" date. */
  read_at: string;
  checked_at: string;
  seed: number;
  /** Rows judged against the official record, and those that agreed with it. */
  n: number;
  right: number;
  /** How the sample was drawn and judged, in plain words. */
  method: string;
}

export interface TopicRow {
  id: string;
  state: string;
  gov_id: string;
  government: string;
  date: string;
  body: string | null;
  /** The codes of the topic's facets, in the registry's order. */
  facets: string[];
  outcome: "passed" | "failed" | "other" | null;
  amount: string | null;
  /** The record's own words, screened (publicText); null when withheld. */
  quote: string | null;
  url: string;
}

export interface TopicData {
  id: string;
  data_sha256: string;
  check: TopicCheck;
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

/** Reads check.json; throws with the field to fix when it is not what the gate needs. */
export function parseTopicCheck(json: string, where = TOPIC_CHECK_FILE): TopicCheck {
  const bad = (what: string) => new TopicDataError(`${where}: ${what}`);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw bad("not valid JSON");
  }
  if (typeof raw !== "object" || raw === null) throw bad("expected an object");
  const { data_sha256, read_at, checked_at, seed, n, right, method } = raw as Record<
    string,
    unknown
  >;
  if (typeof data_sha256 !== "string" || !SHA256_RE.test(data_sha256))
    throw bad("data_sha256 must be the 64-character sha256 of the checked file");
  if (!isDay(read_at)) throw bad("read_at must be YYYY-MM-DD");
  if (!isDay(checked_at)) throw bad("checked_at must be YYYY-MM-DD");
  if (!isCount(seed)) throw bad("seed must be a whole number");
  if (!isCount(n) || !isCount(right) || right > n)
    throw bad("n and right must be whole numbers with right <= n");
  if (typeof method !== "string" || method.trim() === "") throw bad("method is required");
  return { data_sha256, read_at, checked_at, seed, n, right, method: method.trim() };
}

/** Why a topic is not published, or null when it is. Every surface asks this and nothing else. */
export function topicBlocker(
  topic: TrackerTopic | undefined,
  data: { data_sha256: string; check: TopicCheck | null; rows: number } | undefined,
): string | null {
  if (!topic) return "not in the registry";
  if (!topic.approval) return "no approval recorded";
  if (!data || data.rows === 0) return "no data";
  const { check } = data;
  if (!check) return `no ${TOPIC_CHECK_FILE}`;
  if (check.data_sha256 !== data.data_sha256) return "the check was made on another data file";
  if (check.n < TOPIC_MIN_SAMPLE)
    return `only ${check.n} rows checked (${TOPIC_MIN_SAMPLE} needed)`;
  if (check.right > check.n || check.right / check.n < TOPIC_MIN_AGREEMENT)
    return `${check.right} of ${check.n} right (${TOPIC_MIN_AGREEMENT * 100}% needed)`;
  return null;
}

export interface PublishedTopic {
  topic: TrackerTopic;
  data: TopicData;
}

/** The topics a visitor may see, in registry order. */
export function publishedTopics(
  file: TopicsFile,
  registry: readonly TrackerTopic[] = TOPICS,
): PublishedTopic[] {
  return registry.flatMap((topic) => {
    const data = file.topics.find((t) => t.id === topic.id);
    if (!data || topicBlocker(topic, { ...data, rows: data.rows.length }) !== null) return [];
    return [{ topic, data }];
  });
}

// ── Shaping an evidence file ─────────────────────────────────────────────────────────────────

const EMAIL_RE = /[^\s<>()[\]"',;:]+@[^\s<>()[\]"',;]*/g;
const PHONE_RE = /(?<![\d-])(?:\+?1[-. ]?)?(?:\(\d{3}\)\s?|\d{3}[-. ])\d{3}[-. ]\d{4}(?!\d|-\d)/g;

/**
 * The record's words as we may show them: spaces folded, email addresses and phone numbers
 * removed, and every name the private-name screen flags masked. The screen misses names, so a
 * topic's hand check looks for them too (.claude/skills/topic-pages).
 */
export function publicText(text: string): string {
  const plain = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(EMAIL_RE, "[email removed]")
    .replace(PHONE_RE, "[phone removed]");
  // Masking one name can bring a neighbour into view, so screen until nothing more is found.
  let out = plain;
  for (let i = 0; i < 5; i++) {
    const s = screenTitle(out);
    if (!s.flagged || s.masked === out) return out;
    out = s.masked;
  }
  return out;
}

/** "49500.00" and "$290,000," as "$49,500" and "$290,000"; several amounts stay separate. */
export function statedAmount(raw: string | undefined): string | null {
  const parts = (raw ?? "")
    .split(";")
    .map((p) => p.trim().replace(/[,.]+$/, ""))
    .filter(Boolean)
    .map((p) => {
      if (!/^\d+(\.\d+)?$/.test(p)) return p;
      const cents = Number(p) % 1 !== 0;
      return `$${Number(p).toLocaleString("en-US", {
        minimumFractionDigits: cents ? 2 : 0,
        maximumFractionDigits: 2,
      })}`;
    });
  return parts.length ? [...new Set(parts)].join("; ") : null;
}

const OUTCOMES = ["passed", "failed", "other"] as const;

/** One evidence CSV as public rows, newest first. Throws on anything the page could not show. */
export function shapeTopicRows(topic: TrackerTopic, csv: string): TopicRow[] {
  const seen = new Set<string>();
  const rows = csvRecords(csv).map((r, i): TopicRow => {
    const cell = (k: string) => (r[k] ?? "").trim();
    const fail = (what: string) => new TopicDataError(`${topic.file} row ${i + 2}: ${what}`);
    const id = cell("row_id");
    if (!/^[A-Za-z0-9-]{1,30}$/.test(id)) throw fail("row_id is missing or malformed");
    if (seen.has(id)) throw fail(`row_id ${id} appears twice`);
    seen.add(id);
    const state = cell("state");
    if (!/^[A-Z]{2}$/.test(state) || stateName(state) === state) throw fail("unknown state");
    if (topic.hasOutcome && r["outcome"] === undefined) throw fail("no outcome column");
    if (topic.amountColumn && r[topic.amountColumn] === undefined)
      throw fail(`no ${topic.amountColumn} column`);
    const govId = cell("gov_id");
    if (!/^[A-Za-z0-9]{1,20}$/.test(govId)) throw fail("gov_id is missing or malformed");
    if (!cell("government")) throw fail("government is missing");
    if (!isDay(cell("date"))) throw fail("date must be YYYY-MM-DD");
    if (!cell("quote")) throw fail("quote is missing");
    const url = cell("evidence");
    if (!/^https?:\/\/[^\s/]+\S*$/.test(url)) throw fail("evidence must be a web address");
    const facets = topic.facets.map((f) => {
      if (r[f.column] === undefined) throw fail(`no ${f.column} column`);
      const code = cell(f.column);
      if (!Object.hasOwn(f.values, code))
        throw fail(`${f.column} "${code}" has no label in core/src/topics.ts`);
      return code;
    });
    const outcome = topic.hasOutcome ? cell("outcome") : "";
    if (outcome && !(OUTCOMES as readonly string[]).includes(outcome))
      throw fail(`unknown outcome "${outcome}"`);
    return {
      id,
      state,
      gov_id: govId,
      government: displayName(cell("government")),
      date: cell("date"),
      body: cell("body") ? publicText(cell("body")) : null,
      facets,
      outcome: outcome ? (outcome as (typeof OUTCOMES)[number]) : null,
      amount: topic.amountColumn ? statedAmount(r[topic.amountColumn]) : null,
      quote: topic.withholdQuote.includes(facets[0]!) ? null : publicText(cell("quote")),
      url,
    };
  });
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/**
 * The site's file from docs/research, with the reason for each topic left out. `read` returns a
 * file's text, or null when it is missing.
 */
export async function buildTopicsFile(
  read: (folder: string, file: string) => string | null,
  registry: readonly TrackerTopic[] = TOPICS,
): Promise<{ file: TopicsFile; left_out: { id: string; reason: string }[] }> {
  const topics: TopicData[] = [];
  const leftOut: { id: string; reason: string }[] = [];
  for (const topic of registry) {
    const csv = read(topic.folder, topic.file);
    const checkText = read(topic.folder, TOPIC_CHECK_FILE);
    const check = checkText
      ? parseTopicCheck(checkText, `${topic.folder}/${TOPIC_CHECK_FILE}`)
      : null;
    // A topic with no check is left out before it is shaped: its file may be mid-refresh.
    const sha = csv ? await sha256Hex(new TextEncoder().encode(csv).buffer as ArrayBuffer) : "";
    const reason = topicBlocker(
      topic,
      csv ? { data_sha256: sha, check, rows: csvRecords(csv).length } : undefined,
    );
    if (reason !== null || !csv || !check) {
      leftOut.push({ id: topic.id, reason: reason ?? "no data" });
      continue;
    }
    topics.push({ id: topic.id, data_sha256: sha, check, rows: shapeTopicRows(topic, csv) });
  }
  return { file: { name_screen: NAME_SCREEN_VERSION, topics }, left_out: leftOut };
}

// ── Reading a topic: numbers, filters, download ──────────────────────────────────────────────

export interface TopicNumbers {
  items: number;
  governments: number;
  states: number;
  first: string;
  last: string;
  /** Items on agendas for meetings after the file was read. */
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
    upcoming: dates.filter((d) => d > data.check.read_at).length,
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

/** Items and governments per code of one facet, most items first. */
export function facetCounts(
  data: TopicData,
  index: number,
): { code: string; items: number; governments: number }[] {
  const by = new Map<string, { items: number; govs: Set<string> }>();
  for (const r of data.rows) {
    const code = r.facets[index] ?? "";
    const e = by.get(code) ?? { items: 0, govs: new Set<string>() };
    e.items++;
    e.govs.add(r.gov_id);
    by.set(code, e);
  }
  return [...by]
    .map(([code, e]) => ({ code, items: e.items, governments: e.govs.size }))
    .sort((a, b) => b.items - a.items || a.code.localeCompare(b.code));
}

export interface TopicFilter {
  state: string;
  place: string;
  q: string;
  /** One row by its id: the address to cite a single item by. */
  id: string;
  /** The chosen code per facet, or null for any. */
  facets: (string | null)[];
}

const FILTER_TEXT_MAX = 80;
/** A blank cell's code in the address ("" already means "any"). */
export const BLANK_FACET = "none";

const fold = (s: string): string =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Filters from the address. A value that means nothing here is ignored, not an error. */
export function parseTopicFilter(topic: TrackerTopic, params: URLSearchParams): TopicFilter {
  const text = (k: string) => (params.get(k) ?? "").trim().slice(0, FILTER_TEXT_MAX);
  const state = text("state").toUpperCase();
  return {
    state: /^[A-Z]{2}$/.test(state) && stateName(state) !== state ? state : "",
    place: text("place"),
    q: text("q"),
    id: text("id"),
    facets: topic.facets.map((f) => {
      const v = text(f.key);
      const code = v === BLANK_FACET ? "" : v;
      return v !== "" && Object.hasOwn(f.values, code) ? code : null;
    }),
  };
}

/** The filter as a query string, without empty parts ("" when nothing is set). */
export function topicFilterQuery(topic: TrackerTopic, f: TopicFilter): string {
  const p = new URLSearchParams();
  for (const k of ["state", "place", "q", "id"] as const) if (f[k]) p.set(k, f[k]);
  topic.facets.forEach((facet, i) => {
    const code = f.facets[i];
    if (code !== null && code !== undefined) p.set(facet.key, code === "" ? BLANK_FACET : code);
  });
  return p.toString();
}

/** Every word of `q` must appear in the quote, the meeting body, the amount or a facet's label. */
export function filterTopicRows(
  topic: TrackerTopic,
  rows: readonly TopicRow[],
  f: TopicFilter,
): TopicRow[] {
  const place = fold(f.place);
  const words = fold(f.q).split(" ").filter(Boolean);
  return rows.filter((r) => {
    if (f.id && r.id !== f.id) return false;
    if (f.state && r.state !== f.state) return false;
    if (f.facets.some((code, i) => code !== null && r.facets[i] !== code)) return false;
    if (place && !fold(r.government).includes(place)) return false;
    if (!words.length) return true;
    const labels = topic.facets.map((facet, i) => facet.values[r.facets[i] ?? ""] ?? "");
    const hay = fold([r.quote ?? "", r.body ?? "", r.amount ?? "", ...labels].join(" "));
    return words.every((w) => hay.includes(w));
  });
}

export const WITHHELD_QUOTE = "Not repeated here: it holds a resident's own words. See the record.";

/** The download's columns; the header of an empty result. */
export function topicCsvColumns(topic: TrackerTopic): string[] {
  return [
    "row_id",
    "state",
    "government",
    "government_id",
    "meeting_date",
    "meeting_body",
    ...topic.facets.map((f) => f.key),
    ...(topic.hasOutcome ? ["recorded_outcome"] : []),
    ...(topic.amountColumn ? ["amount_stated"] : []),
    "quote",
    "official_record",
    "directory_page",
  ];
}

export function topicCsv(topic: TrackerTopic, rows: readonly TopicRow[]): string {
  const columns = topicCsvColumns(topic);
  return rowsToCsv(
    rows.map((r): Row => {
      const all: Row = {
        row_id: r.id,
        state: r.state,
        government: r.government,
        government_id: r.gov_id,
        meeting_date: r.date,
        meeting_body: r.body,
        recorded_outcome: r.outcome,
        amount_stated: r.amount,
        quote: r.quote ?? WITHHELD_QUOTE,
        official_record: r.url,
        directory_page: `https://opendataworks.org/g/${r.gov_id}`,
      };
      topic.facets.forEach((f, i) => (all[f.key] = f.values[r.facets[i] ?? ""] ?? ""));
      return Object.fromEntries(columns.map((c) => [c, all[c] ?? null]));
    }),
    columns,
  );
}
