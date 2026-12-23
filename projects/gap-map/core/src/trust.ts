/**
 * Trust pages (receipts and status): the reads behind GET /receipts/* and GET /status on the api
 * worker. Every value shown on those pages comes from these queries or from the pilots' evidence
 * files (trust-evidence.ts), never from hand-typed numbers. Read-only.
 * @module
 */
import { PACKET_MINUTES_KIND } from "./packet-minutes-kind.js";
import { possiblePerson } from "./case-screen.js";
import { agendaCrosscheckStatus, type AgendaCrosscheckStatus } from "./agenda-crosscheck.js";
import { AGENDA_CROSSCHECK_FLOW, AGENDA_CROSSCHECK_VERDICTS } from "./agenda-crosscheck.js";
import {
  type AgendaCheck,
  agendaCheckSql,
  agendaItemPublishableSql,
  treeKeySql,
} from "./agenda-crosscheck.js";
import { RESOLVED_STATUSES, WEBSITE_JOIN, WEBSITE_STATUS_SQL } from "./website-absence.js";
import {
  ANSWER_COUNT_COLUMNS,
  NOT_FOUND_STATUS,
  answerCountsOf,
  directoryAnswer,
  notFoundJoin,
  notFoundSince,
  type AnswerCounts,
  type DirectoryAnswer,
} from "./directory-answers.js";
import { WEBSITE_RESEARCH_FLOW } from "./website-research.js";
import { outcomeSentence } from "./agenda-outcome.js";
import { voteOfficialSql } from "./officials-public.js";
import {
  itemTextRule,
  publicTitleSql,
  screenItemText,
  screenMeetingName,
  type ItemTextRule,
} from "./name-screen.js";

/** Receipt kinds served from D1; pilot rows (`evidence`) come from the bundled evidence files. */
export const RECEIPT_KINDS = ["meeting", "agenda-item", "vote", "evidence", "search"] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];

/** The stable URL path of one receipt: what a CSV row carries. */
export function receiptPath(kind: ReceiptKind, id: string | number): string {
  return `/receipts/${kind}/${encodeURIComponent(String(id))}`;
}

/** The path that serves a stored copy's bytes (optionally one byte range). */
export function snapshotPath(id: number, bytes?: string): string {
  return `/receipts/snapshot/${id}${bytes ? `?bytes=${encodeURIComponent(bytes)}` : ""}`;
}

/** Most rows any receipt lists (documents, votes, checks): pages stay short. */
export const RECEIPT_LIST_LIMIT = 50;
/** Months of history the status page shows. */
export const STATUS_MONTHS = 24;
/** Hand-check samples the status page lists (newest first). */
export const STATUS_CHECK_SAMPLES = 30;
/** States (plus DC and territories) the per-state table can list. */
export const STATUS_STATE_LIMIT = 60;

export const RECEIPT_ID_RE = /^\d{1,10}$/;

export interface StoredSnapshot {
  id: number;
  source: string;
  sourceUrl: string;
  r2Key: string;
  sha256: string;
  bytes: number;
  fetchedAt: string;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
/** A column as text: strings as they are, numbers printed, anything else empty. */
const text = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const rows = (r: unknown): Row[] => (r as { results?: Row[] } | undefined)?.results ?? [];

function snapshotOf(r: Row | null): StoredSnapshot | null {
  if (!r || r["id"] === null || r["id"] === undefined) return null;
  return {
    id: num(r["id"]),
    source: text(r["source"]),
    sourceUrl: text(r["source_url"]),
    r2Key: text(r["r2_key"]),
    sha256: text(r["sha256"]),
    bytes: num(r["bytes"]),
    fetchedAt: text(r["fetched_at"]),
  };
}

const SNAPSHOT_COLUMNS = "id, source, source_url, r2_key, sha256, bytes, fetched_at";

export async function getSnapshot(db: D1Database, id: number): Promise<StoredSnapshot | null> {
  const r = await db
    .prepare(`SELECT ${SNAPSHOT_COLUMNS} FROM source_snapshots WHERE id = ?1`)
    .bind(id)
    .first<Row>();
  return snapshotOf(r);
}

/** Several snapshots by id, in one query (pilot rows point at up to two). */
export async function getSnapshots(
  db: D1Database,
  ids: number[],
): Promise<Map<number, StoredSnapshot>> {
  const unique = [...new Set(ids)].slice(0, RECEIPT_LIST_LIMIT);
  const out = new Map<number, StoredSnapshot>();
  if (unique.length === 0) return out;
  const marks = unique.map((_, i) => `?${i + 1}`).join(", ");
  const res = await db
    .prepare(`SELECT ${SNAPSHOT_COLUMNS} FROM source_snapshots WHERE id IN (${marks})`)
    .bind(...unique)
    .all<Row>();
  for (const r of res.results ?? []) {
    const s = snapshotOf(r);
    if (s) out.set(s.id, s);
  }
  return out;
}

export interface ReceiptGovernment {
  id: string;
  name: string;
  state: string;
  population: number | null;
}

export interface ReceiptMeeting {
  id: number;
  platform: string;
  body: string | null;
  title: string | null;
  date: string;
  time: string | null;
  cancelled: boolean;
  agendaUrl: string | null;
  minutesUrl: string | null;
  videoUrl: string | null;
  detailUrl: string | null;
  portalUrl: string | null;
  firstSeenAt: string;
  updatedAt: string;
}

export interface ReceiptHandCheck {
  sample: string;
  verdict: string;
  checkedUrl: string;
  note: string | null;
  checkedAt: string;
  evidenceSnapshotId: number | null;
}

export interface MeetingReceipt {
  meeting: ReceiptMeeting;
  government: ReceiptGovernment;
  snapshot: StoredSnapshot | null;
  documents: { kind: string; label: string | null; url: string }[];
  /** Minutes our software found in a later packet, while the platform lists none. */
  packetMinutes: { label: string; url: string }[];
  handChecks: ReceiptHandCheck[];
}

const MEETING_COLUMNS = `m.id m_id, m.platform m_platform, m.body m_body, m.title m_title,
  m.meeting_date m_date, m.meeting_time m_time, m.cancelled m_cancelled, m.agenda_url m_agenda,
  m.minutes_url m_minutes, m.video_url m_video, m.detail_url m_detail, s.portal_url m_portal,
  m.first_seen_at m_first_seen, m.updated_at m_updated,
  g.id g_id, g.name g_name, g.state g_state, g.population g_population`;
const MEETING_JOINS = `JOIN governments g ON g.id = m.government_id
  LEFT JOIN meeting_sources s ON s.id = m.meeting_source_id`;

function meetingOf(r: Row): ReceiptMeeting {
  return {
    id: num(r["m_id"]),
    platform: text(r["m_platform"]),
    body: screenMeetingName(str(r["m_body"]), str(r["m_title"])),
    title: screenMeetingName(str(r["m_title"]), str(r["m_body"])),
    date: text(r["m_date"]),
    time: str(r["m_time"]),
    cancelled: num(r["m_cancelled"]) === 1,
    agendaUrl: str(r["m_agenda"]),
    minutesUrl: str(r["m_minutes"]),
    videoUrl: str(r["m_video"]),
    detailUrl: str(r["m_detail"]),
    portalUrl: str(r["m_portal"]),
    firstSeenAt: text(r["m_first_seen"]),
    updatedAt: text(r["m_updated"]),
  };
}

function governmentOf(r: Row): ReceiptGovernment {
  return {
    id: text(r["g_id"]),
    name: text(r["g_name"]),
    state: text(r["g_state"]),
    population: r["g_population"] === null ? null : num(r["g_population"]),
  };
}

function snapshotFromPrefixed(r: Row): StoredSnapshot | null {
  return snapshotOf({
    id: r["s_id"],
    source: r["s_source"],
    source_url: r["s_source_url"],
    r2_key: r["s_r2_key"],
    sha256: r["s_sha256"],
    bytes: r["s_bytes"],
    fetched_at: r["s_fetched_at"],
  });
}

const SNAP_PREFIXED = (alias: string) =>
  `${alias}.id s_id, ${alias}.source s_source, ${alias}.source_url s_source_url,
   ${alias}.r2_key s_r2_key, ${alias}.sha256 s_sha256, ${alias}.bytes s_bytes,
   ${alias}.fetched_at s_fetched_at`;

/**
 * A document's label as shown. Boards name a case's file after the applicant ("Permit 26-19 Roe"),
 * so a label that may name a person is left out whole.
 */
function documentLabel(r: Row, label: string | null): string | null {
  if (label !== null && possiblePerson(label, { government: str(r["g_name"]) })) return null;
  const at = { body: str(r["m_body"]), meetingTitle: str(r["m_title"]) };
  return screenItemText(label, itemTextRule("", at));
}

export async function meetingReceipt(db: D1Database, id: number): Promise<MeetingReceipt | null> {
  const [main, docs, checks] = await db.batch([
    db
      .prepare(
        `SELECT ${MEETING_COLUMNS}, ${SNAP_PREFIXED("ss")}
         FROM meetings m ${MEETING_JOINS}
         LEFT JOIN source_snapshots ss ON ss.id = m.snapshot_id
         WHERE m.id = ?1`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT kind, label, url FROM meeting_documents WHERE meeting_id = ?1
         ORDER BY kind <> '${PACKET_MINUTES_KIND}', kind, id LIMIT ${RECEIPT_LIST_LIMIT + 1}`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT sample, verdict, checked_url, note, checked_at, evidence_snapshot_id
         FROM meeting_checks WHERE meeting_id = ?1 ORDER BY checked_at DESC
         LIMIT ${RECEIPT_LIST_LIMIT}`,
      )
      .bind(id),
  ]);
  const r = rows(main)[0];
  if (!r) return null;
  const ours = (d: Row) => d["kind"] === PACKET_MINUTES_KIND;
  const listsMinutes =
    str(r["m_minutes"]) !== null || rows(docs).some((d) => d["kind"] === "minutes");
  return {
    meeting: meetingOf(r),
    government: governmentOf(r),
    snapshot: snapshotFromPrefixed(r),
    // Our own fixed wording, so it needs no name check.
    packetMinutes: listsMinutes
      ? []
      : rows(docs)
          .filter(ours)
          .map((d) => ({ label: text(d["label"]), url: text(d["url"]) })),
    documents: rows(docs)
      .filter((d) => !ours(d))
      .slice(0, RECEIPT_LIST_LIMIT)
      .map((d) => ({
        kind: text(d["kind"]),
        label: documentLabel(r, str(d["label"])),
        url: text(d["url"]),
      })),
    handChecks: rows(checks).map((c) => ({
      sample: text(c["sample"]),
      verdict: text(c["verdict"]),
      checkedUrl: text(c["checked_url"]),
      note: str(c["note"]),
      checkedAt: text(c["checked_at"]),
      evidenceSnapshotId:
        c["evidence_snapshot_id"] === null || c["evidence_snapshot_id"] === undefined
          ? null
          : num(c["evidence_snapshot_id"]),
    })),
  };
}

export interface ReceiptAgendaItem {
  id: number;
  platform: string;
  itemNumber: string | null;
  section: string | null;
  title: string;
  matterFile: string | null;
  matterType: string | null;
  action: string | null;
  outcome: string | null;
  /** The outcome in words, read beside the action even where the action itself may not show. */
  outcomeText: string | null;
  outcomeRaw: string | null;
  supersededAt: string | null;
  firstSeenAt: string;
  updatedAt: string;
}

export interface AgendaItemReceipt {
  item: ReceiptAgendaItem;
  meeting: ReceiptMeeting;
  government: ReceiptGovernment;
  snapshot: StoredSnapshot | null;
  /** Whether the publishing gate (agendaItemPublishableSql) lets the item through today. */
  publishable: boolean;
  /** The `agenda_check` label the public file gives it (AGENDA_CHECKS). */
  agendaCheck: AgendaCheck;
  /**
   * CivicClerk only: the meeting's latest cross-check of the items against the agenda PDF; verdict
   * `stale` when it judged an older item tree or another agenda URL.
   */
  crosscheck: { verdict: string; ranAt: string } | null;
  votes: {
    id: number;
    person: string;
    vote: string;
    motionSeq: number;
    attribution: string | null;
  }[];
}

/** How this item's other text may show (rows read with ITEM_COLUMNS and MEETING_COLUMNS). */
function textRuleOf(r: Row): ItemTextRule {
  return itemTextRule(text(r["i_title"]), {
    body: str(r["m_body"]),
    meetingTitle: str(r["m_title"]),
    section: str(r["i_section"]),
  });
}

function itemOf(r: Row): ReceiptAgendaItem {
  // A withheld title takes the item's other platform text with it (it repeats the name).
  const rule = textRuleOf(r);
  const shown = (v: unknown) => screenItemText(str(v), rule);
  return {
    id: num(r["i_id"]),
    platform: text(r["i_platform"]),
    itemNumber: str(r["i_number"]),
    section: shown(r["i_section"]),
    title: text(r["i_title"]),
    matterFile: shown(r["i_matter_file"]),
    matterType: str(r["i_matter_type"]),
    action: shown(r["i_action"]),
    outcome: str(r["i_outcome"]),
    outcomeText: outcomeSentence(str(r["i_outcome"]), str(r["i_action"])),
    outcomeRaw: shown(r["i_outcome_raw"]),
    supersededAt: str(r["i_superseded_at"]),
    firstSeenAt: text(r["i_first_seen"]),
    updatedAt: text(r["i_updated"]),
  };
}

const ITEM_COLUMNS = `i.id i_id, i.platform i_platform, i.item_number i_number,
  i.section i_section, ${publicTitleSql("i")} i_title, i.matter_file i_matter_file,
  i.matter_type i_matter_type, i.action i_action, i.outcome i_outcome,
  i.outcome_raw i_outcome_raw, i.superseded_at i_superseded_at,
  i.first_seen_at i_first_seen, i.updated_at i_updated`;

export async function agendaItemReceipt(
  db: D1Database,
  id: number,
): Promise<AgendaItemReceipt | null> {
  const verdicts = AGENDA_CROSSCHECK_VERDICTS.map((v) => `'${v}'`).join(", ");
  const [main, votes] = await db.batch([
    db
      .prepare(
        `SELECT ${ITEM_COLUMNS}, ${MEETING_COLUMNS}, ${SNAP_PREFIXED("ss")},
                ${agendaItemPublishableSql("i")} publishable,
                ${agendaCheckSql("i")} agenda_check,
                -- A verdict for an older item tree or another agenda URL is stale, exactly as
                -- agendaCrosscheckStatus and the publishing gate read it.
                (SELECT CASE WHEN json_extract(f.detail, '$.treeKey') IS NOT ${treeKeySql("i.meeting_id")}
                              OR json_extract(f.detail, '$.url') IS NOT m.agenda_url
                             THEN 'stale' ELSE f.status END || '|' || f.ran_at
                 FROM flow_runs f
                 WHERE f.flow = '${AGENDA_CROSSCHECK_FLOW}'
                   AND f.subject_id = 'meeting:' || i.meeting_id AND f.status IN (${verdicts})
                 ORDER BY f.id DESC LIMIT 1) crosscheck
         FROM agenda_items i JOIN meetings m ON m.id = i.meeting_id ${MEETING_JOINS}
         LEFT JOIN source_snapshots ss ON ss.id = i.snapshot_id
         WHERE i.id = ?1`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT id, person_name, vote, motion_seq, attribution FROM agenda_item_votes
         WHERE agenda_item_id = ?1 ORDER BY motion_seq, person_name
         LIMIT ${RECEIPT_LIST_LIMIT}`,
      )
      .bind(id),
  ]);
  const r = rows(main)[0];
  if (!r) return null;
  const cc = str(r["crosscheck"]);
  const [verdict, ranAt] = cc ? cc.split("|") : [];
  return {
    item: itemOf(r),
    meeting: meetingOf(r),
    government: governmentOf(r),
    snapshot: snapshotFromPrefixed(r),
    publishable: num(r["publishable"]) === 1,
    agendaCheck: text(r["agenda_check"]) as AgendaCheck,
    crosscheck: verdict ? { verdict, ranAt: ranAt ?? "" } : null,
    votes: rows(votes).map((v) => ({
      id: num(v["id"]),
      person: text(v["person_name"]),
      vote: text(v["vote"]),
      motionSeq: num(v["motion_seq"]),
      attribution: str(v["attribution"]),
    })),
  };
}

export interface VoteReceipt {
  vote: {
    id: number;
    person: string;
    /** The published official the name links to, when the record links it. */
    officialId: number | null;
    vote: string;
    voteRaw: string | null;
    motionSeq: number;
    motion: string | null;
    attribution: string | null;
    sourceVendorItemId: string | null;
    updatedAt: string;
  };
  item: ReceiptAgendaItem;
  meeting: ReceiptMeeting;
  government: ReceiptGovernment;
  snapshot: StoredSnapshot | null;
}

export async function voteReceipt(db: D1Database, id: number): Promise<VoteReceipt | null> {
  const r = await db
    .prepare(
      `SELECT v.id v_id, v.person_name v_person, v.vote v_vote, v.vote_raw v_raw,
              v.motion_seq v_seq, v.motion v_motion, v.attribution v_attr,
              v.source_vendor_item_id v_source_item, v.updated_at v_updated,
              ${voteOfficialSql("v", "i")} v_official,
              ${ITEM_COLUMNS}, ${MEETING_COLUMNS}, ${SNAP_PREFIXED("ss")}
       FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
       JOIN meetings m ON m.id = i.meeting_id ${MEETING_JOINS}
       LEFT JOIN source_snapshots ss ON ss.id = v.snapshot_id
       WHERE v.id = ?1`,
    )
    .bind(id)
    .first<Row>();
  if (!r) return null;
  return {
    vote: {
      id: num(r["v_id"]),
      person: text(r["v_person"]),
      officialId: r["v_official"] == null ? null : num(r["v_official"]),
      vote: text(r["v_vote"]),
      voteRaw: str(r["v_raw"]),
      motionSeq: num(r["v_seq"]),
      motion: screenItemText(str(r["v_motion"]), textRuleOf(r)),
      attribution: str(r["v_attr"]),
      sourceVendorItemId: str(r["v_source_item"]),
      updatedAt: text(r["v_updated"]),
    },
    item: itemOf(r),
    meeting: meetingOf(r),
    government: governmentOf(r),
    snapshot: snapshotFromPrefixed(r),
  };
}

/**
 * A standard search that found no official site (rulings/directory-not-found v2): the record the
 * download's `not_found_record` links to. The run is the flow_runs row the research route wrote;
 * the steps and queries live in the stored research file (`snapshot`), read by the route.
 */
export interface SearchReceipt {
  runId: number;
  government: ReceiptGovernment & { govType: string; county: string | null };
  /** When the search ran (the record's searched_at, else the run's time). */
  searchedAt: string;
  recordedAt: string;
  version: string | null;
  queryCount: number | null;
  /** The government's answer today: not_found while this or a later search still counts. */
  currentAnswer: DirectoryAnswer;
  /** False once the search is older than NOT_FOUND_REPEAT_DAYS (due to be searched again). */
  counts: boolean;
  snapshot: StoredSnapshot | null;
}

export async function searchReceipt(
  db: D1Database,
  id: number,
  now: Date = new Date(),
): Promise<SearchReceipt | null> {
  const since = notFoundSince(now);
  const r = await db
    .prepare(
      `SELECT f.id f_id, f.ran_at f_ran_at,
              json_extract(f.detail, '$.searched_at') f_searched_at,
              json_extract(f.detail, '$.version') f_version,
              json_extract(f.detail, '$.queries') f_queries,
              g.id g_id, g.name g_name, g.state g_state, g.population g_population,
              g.gov_type g_type, g.county_name g_county, g.is_active g_active,
              ${WEBSITE_STATUS_SQL} website_status, nf.subject_id nf_subject,
              ${SNAP_PREFIXED("ss")}
       FROM flow_runs f JOIN governments g ON g.id = f.subject_id ${WEBSITE_JOIN}
       ${notFoundJoin(2)}
       LEFT JOIN source_snapshots ss ON ss.id = json_extract(f.detail, '$.snapshot_id')
       WHERE f.id = ?1 AND f.flow = '${WEBSITE_RESEARCH_FLOW}' AND f.status = '${NOT_FOUND_STATUS}'`,
    )
    .bind(id, since)
    .first<Row>();
  if (!r) return null;
  const queries = r["f_queries"];
  return {
    runId: num(r["f_id"]),
    government: {
      ...governmentOf(r),
      govType: text(r["g_type"]),
      county: str(r["g_county"]),
    },
    searchedAt: str(r["f_searched_at"]) ?? text(r["f_ran_at"]),
    recordedAt: text(r["f_ran_at"]),
    version: str(r["f_version"]),
    queryCount: queries === null || queries === undefined ? null : num(queries),
    currentAnswer: directoryAnswer(
      num(r["g_active"]) === 1,
      text(r["website_status"]),
      r["nf_subject"] != null,
    ),
    counts: text(r["f_ran_at"]) > since,
    snapshot: snapshotFromPrefixed(r),
  };
}

/**
 * One step of a standard search, reduced to what a public page may show: counts and web
 * addresses. The stored step can hold free text (a researcher's notes on step 4, names read in
 * results), so nothing else is kept (rulings/odw-no-private-names).
 */
export interface SearchRecordStep {
  step: string;
  /** Addresses or pages looked at (step 4: queries run); null when not recorded. */
  checked: number | null;
  answered: number | null;
  /** Pages that name the government without being its site (http(s) only). */
  naming: string[];
  /** Walls met: blocked or robots-refused addresses (http(s) only). */
  walls: string[];
  /** How many things the step could not look at (their text is not shown). */
  gaps: number;
}

/** The part of a stored research file about one not_found government. */
export interface SearchRecord {
  searchedAt: string | null;
  version: string | null;
  queries: string[];
  steps: SearchRecordStep[];
}

/** Most addresses a receipt lists per step and kind. */
export const SEARCH_STEP_MAX_URLS = 50;
/** Largest stored research file a receipt reads (a results file holds at most 100 answers). */
export const SEARCH_FILE_MAX_BYTES = 1_000_000;
/** The longest query a search records (#403 caps them at 300 characters). */
const SEARCH_QUERY_MAX_CHARS = 300;

const count = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
const webUrls = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [])
    .filter((u): u is string => typeof u === "string" && /^https?:\/\/[^\s]+$/i.test(u))
    .slice(0, SEARCH_STEP_MAX_URLS);

/**
 * The not_found entry for `governmentId` in a stored research file (the body the research route
 * stored byte for byte: `{ session, source, items, none, not_found: [...] }`), or null. Only the
 * search's counts, addresses and queries are returned: never the session link, the researcher's
 * note or any other free text in a step.
 */
export function searchRecordOf(file: unknown, governmentId: string): SearchRecord | null {
  if (typeof file !== "object" || file === null) return null;
  const list = (file as Record<string, unknown>)["not_found"];
  if (!Array.isArray(list)) return null;
  const entry = list.find(
    (e): e is Record<string, unknown> =>
      typeof e === "object" &&
      e !== null &&
      (e as Record<string, unknown>)["government_id"] === governmentId,
  );
  if (!entry) return null;
  const steps = entry["steps"];
  const queries = entry["queries"];
  return {
    searchedAt: str(entry["searched_at"]),
    version: str(entry["version"]),
    queries: (Array.isArray(queries) ? queries : [])
      .filter((q): q is string => typeof q === "string")
      .map((q) => q.slice(0, SEARCH_QUERY_MAX_CHARS))
      .slice(0, 20),
    steps:
      typeof steps === "object" && steps !== null && !Array.isArray(steps)
        ? Object.entries(steps as Record<string, unknown>).map(([step, v]) => {
            const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
            return {
              step,
              checked: count(o["checked"]),
              answered: count(o["answered"]),
              naming: webUrls(o["naming"]),
              walls: webUrls(o["walls"]),
              gaps: Array.isArray(o["gaps"]) ? o["gaps"].length : 0,
            };
          })
        : [],
  };
}

/** Wilson score interval (95%) for k successes of n, as percentages with one decimal. */
export function wilson(k: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n <= 0 || k < 0 || k > n) return null;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  // Clamped, and + 0 turns a rounding -0 into 0 (it would print as "-0%").
  const r1 = (x: number) => Math.min(100, Math.max(0, Math.round(x * 1000) / 10)) + 0;
  return { low: r1((centre - spread) / d), high: r1((centre + spread) / d) };
}

export interface StatusDataset {
  key: "websites" | "meetings" | "agenda_items" | "votes";
  rows: number;
  governments: number;
  population: number;
  /** Rows a reader may rely on today (websites resolved; agenda items through the gate). */
  publishable: number | null;
  /**
   * Later layers (meetings, agenda items, votes): of `governments`, those with a website today,
   * the numerator measured against the governments with a website (ruling v2, section 4).
   */
  governmentsWithWebsite: number | null;
  updatedAt: string | null;
}

export interface StatusStateRow {
  state: string;
  governments: number;
  websites: number;
  meetingGovernments: number;
  meetings: number;
  agendaItems: number;
  votes: number;
}

export interface StatusHandCheck {
  sample: string;
  target: string;
  n: number;
  correct: number;
  wrong: number;
  dead: number;
  unclear: number;
  firstAt: string;
  lastAt: string;
  ci: { low: number; high: number } | null;
}

export interface TrustStatus {
  generatedAt: string;
  totals: { governments: number; population: number };
  /**
   * The directory's answers on one base, every government in the table, active or not (ruling
   * v2, section 4), by count and by population.
   */
  directory: AnswerCounts;
  datasets: StatusDataset[];
  states: StatusStateRow[];
  /** Rows first collected per month (UTC), oldest first; cumulative sums are the reader's. */
  months: { month: string; meetings: number; agendaItems: number }[];
  handChecks: StatusHandCheck[];
  crosscheck: AgendaCrosscheckStatus;
  lastSnapshotAt: string | null;
}

/**
 * Everything the status page shows, in one batch plus the cross-check counts. Reads about two
 * million rows (meetings, agenda items, votes and the governments scan), so callers cache it.
 */
export async function trustStatus(db: D1Database, now: Date = new Date()): Promise<TrustStatus> {
  const resolvedIn = RESOLVED_STATUSES.map((s) => `'${s}'`).join(", ");
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (STATUS_MONTHS - 1), 1))
    .toISOString()
    .slice(0, 7);
  const [
    govs,
    meetingGovs,
    itemGovs,
    voteRows,
    meetingMonths,
    itemMonths,
    checks,
    latest,
    answers,
  ] = await db.batch([
    db.prepare(
      `SELECT g.state, COUNT(*) n, COALESCE(SUM(g.population), 0) pop,
                SUM(${WEBSITE_STATUS_SQL} = 'found') found,
                SUM(${WEBSITE_STATUS_SQL} IN (${resolvedIn})) resolved,
                COALESCE(SUM(CASE WHEN ${WEBSITE_STATUS_SQL} = 'found' THEN g.population END), 0)
                  found_pop,
                MAX(w.updated_at) updated
         FROM governments g ${WEBSITE_JOIN} WHERE g.is_active = 1
         GROUP BY g.state ORDER BY g.state LIMIT ${STATUS_STATE_LIMIT}`,
    ),
    db.prepare(
      `SELECT g.state, COUNT(*) govs, COALESCE(SUM(g.population), 0) pop,
                SUM(x.n) meetings, MAX(x.updated) updated,
                COALESCE(SUM(gw.status = 'found' AND g.is_active = 1), 0) web_govs
         FROM (SELECT government_id, COUNT(*) n, MAX(updated_at) updated FROM meetings
               GROUP BY government_id) x
         JOIN governments g ON g.id = x.government_id
         LEFT JOIN government_websites gw ON gw.government_id = g.id
         GROUP BY g.state ORDER BY g.state LIMIT ${STATUS_STATE_LIMIT}`,
    ),
    db.prepare(
      `SELECT g.state, COUNT(*) govs, COALESCE(SUM(g.population), 0) pop,
                SUM(x.n) items, MAX(x.updated) updated,
                COALESCE(SUM(gw.status = 'found' AND g.is_active = 1), 0) web_govs
         FROM (SELECT government_id, COUNT(*) n, MAX(updated_at) updated FROM agenda_items
               WHERE superseded_at IS NULL GROUP BY government_id) x
         JOIN governments g ON g.id = x.government_id
         LEFT JOIN government_websites gw ON gw.government_id = g.id
         GROUP BY g.state ORDER BY g.state LIMIT ${STATUS_STATE_LIMIT}`,
    ),
    db.prepare(
      `SELECT g.state, COUNT(*) votes, COUNT(DISTINCT i.government_id) govs,
                MAX(v.updated_at) updated,
                COUNT(DISTINCT CASE WHEN gw.status = 'found' AND g.is_active = 1 THEN i.government_id END) web_govs
         FROM agenda_item_votes v JOIN agenda_items i ON i.id = v.agenda_item_id
         JOIN governments g ON g.id = i.government_id
         LEFT JOIN government_websites gw ON gw.government_id = g.id
         WHERE i.superseded_at IS NULL AND COALESCE(v.attribution, '') <> 'misattributed'
         GROUP BY g.state ORDER BY g.state LIMIT ${STATUS_STATE_LIMIT}`,
    ),
    db
      .prepare(
        `SELECT substr(first_seen_at, 1, 7) month, COUNT(*) n FROM meetings
           GROUP BY 1 HAVING month >= ?1 ORDER BY 1`,
      )
      .bind(since),
    db
      .prepare(
        `SELECT substr(first_seen_at, 1, 7) month, COUNT(*) n FROM agenda_items
           WHERE superseded_at IS NULL GROUP BY 1 HAVING month >= ?1 ORDER BY 1`,
      )
      .bind(since),
    db.prepare(
      `SELECT c.sample, CASE WHEN c.meeting_id IS NOT NULL THEN 'meetings'
                               ELSE 'meeting_pages' END target,
                COUNT(*) n, SUM(c.verdict = 'correct') correct, SUM(c.verdict = 'wrong') wrong,
                SUM(c.verdict = 'dead') dead, SUM(c.verdict = 'unclear') unclear,
                MIN(c.checked_at) first_at, MAX(c.checked_at) last_at
         FROM meeting_checks c GROUP BY 1, 2 ORDER BY last_at DESC
         LIMIT ${STATUS_CHECK_SAMPLES}`,
    ),
    db.prepare(
      `SELECT fetched_at FROM source_snapshots
         WHERE id = (SELECT MAX(id) FROM source_snapshots)`,
    ),
    // Every government, active or not: the ruling's one base (rulings/directory-not-found v2).
    db
      .prepare(
        `SELECT COUNT(*) n, ${ANSWER_COUNT_COLUMNS}
           FROM governments g ${WEBSITE_JOIN} ${notFoundJoin(1)}`,
      )
      .bind(notFoundSince(now)),
  ]);
  const crosscheck = await agendaCrosscheckStatus(db, now);

  const states = new Map<string, StatusStateRow>();
  const state = (s: unknown): StatusStateRow => {
    const k = text(s);
    let row = states.get(k);
    if (!row) {
      row = {
        state: k,
        governments: 0,
        websites: 0,
        meetingGovernments: 0,
        meetings: 0,
        agendaItems: 0,
        votes: 0,
      };
      states.set(k, row);
    }
    return row;
  };
  const maxOf = (a: string | null, b: unknown) => {
    const t = str(b);
    return t && (!a || t > a) ? t : a;
  };
  const totals = { governments: 0, population: 0 };
  const sites: StatusDataset = {
    key: "websites",
    rows: 0,
    governments: 0,
    population: 0,
    publishable: 0,
    governmentsWithWebsite: null,
    updatedAt: null,
  };
  for (const r of rows(govs)) {
    const s = state(r["state"]);
    s.governments = num(r["n"]);
    s.websites = num(r["found"]);
    totals.governments += num(r["n"]);
    totals.population += num(r["pop"]);
    sites.rows += num(r["found"]);
    sites.governments += num(r["found"]);
    sites.population += num(r["found_pop"]);
    sites.publishable = (sites.publishable ?? 0) + num(r["resolved"]);
    sites.updatedAt = maxOf(sites.updatedAt, r["updated"]);
  }
  const meetings: StatusDataset = {
    key: "meetings",
    rows: 0,
    governments: 0,
    population: 0,
    publishable: null,
    governmentsWithWebsite: 0,
    updatedAt: null,
  };
  for (const r of rows(meetingGovs)) {
    const s = state(r["state"]);
    s.meetingGovernments = num(r["govs"]);
    s.meetings = num(r["meetings"]);
    meetings.rows += num(r["meetings"]);
    meetings.governments += num(r["govs"]);
    meetings.governmentsWithWebsite = (meetings.governmentsWithWebsite ?? 0) + num(r["web_govs"]);
    meetings.population += num(r["pop"]);
    meetings.updatedAt = maxOf(meetings.updatedAt, r["updated"]);
  }
  const items: StatusDataset = {
    key: "agenda_items",
    rows: 0,
    governments: 0,
    population: 0,
    publishable: Object.values(crosscheck.publishableItems).reduce((a, b) => a + b, 0),
    governmentsWithWebsite: 0,
    updatedAt: null,
  };
  for (const r of rows(itemGovs)) {
    const s = state(r["state"]);
    s.agendaItems = num(r["items"]);
    items.rows += num(r["items"]);
    items.governments += num(r["govs"]);
    items.governmentsWithWebsite = (items.governmentsWithWebsite ?? 0) + num(r["web_govs"]);
    items.population += num(r["pop"]);
    items.updatedAt = maxOf(items.updatedAt, r["updated"]);
  }
  const votes: StatusDataset = {
    key: "votes",
    rows: 0,
    governments: 0,
    population: 0,
    publishable: null,
    governmentsWithWebsite: 0,
    updatedAt: null,
  };
  for (const r of rows(voteRows)) {
    state(r["state"]).votes = num(r["votes"]);
    votes.rows += num(r["votes"]);
    votes.governments += num(r["govs"]);
    votes.governmentsWithWebsite = (votes.governmentsWithWebsite ?? 0) + num(r["web_govs"]);
    votes.updatedAt = maxOf(votes.updatedAt, r["updated"]);
  }
  const months = new Map<string, { month: string; meetings: number; agendaItems: number }>();
  const month = (m: unknown) => {
    const k = text(m);
    let row = months.get(k);
    if (!row) {
      row = { month: k, meetings: 0, agendaItems: 0 };
      months.set(k, row);
    }
    return row;
  };
  for (const r of rows(meetingMonths)) month(r["month"]).meetings = num(r["n"]);
  for (const r of rows(itemMonths)) month(r["month"]).agendaItems = num(r["n"]);

  return {
    generatedAt: now.toISOString(),
    totals,
    directory: answerCountsOf(rows(answers)[0]),
    datasets: [sites, meetings, items, votes],
    states: [...states.values()].sort((a, b) => a.state.localeCompare(b.state)),
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    handChecks: rows(checks).map((r) => {
      const n = num(r["n"]);
      const correct = num(r["correct"]);
      return {
        sample: text(r["sample"]),
        target: text(r["target"]),
        n,
        correct,
        wrong: num(r["wrong"]),
        dead: num(r["dead"]),
        unclear: num(r["unclear"]),
        firstAt: text(r["first_at"]),
        lastAt: text(r["last_at"]),
        ci: wilson(correct, n),
      };
    }),
    crosscheck,
    lastSnapshotAt: str(rows(latest)[0]?.["fetched_at"]),
  };
}

/**
 * What a hand-check sample's name says (meetings-checks naming: `<states>-page-v<N>[-<kind>]-...`,
 * e.g. `il-oh-pa-tx-page-v8-2026-12-seed20261204`). `dropAudit` marks a sample of rows a newer
 * extractor version removed (`...-page-v6-dropped-...`): there "wrong" means the removal was right,
 * so it is not a precision measure. Names that do not follow the pattern give null.
 */
export interface CheckSample {
  states: string[];
  version: number;
  dropAudit: boolean;
}

const SAMPLE_RE = /^((?:[a-z]{2}-)*[a-z]{2})-page-v(\d+)(?:-([a-z]+))?(?:-|$)/;

export function parseCheckSample(sample: string): CheckSample | null {
  const m = SAMPLE_RE.exec(sample);
  if (!m) return null;
  return {
    states: m[1]!.split("-").map((s) => s.toUpperCase()),
    version: Number(m[2]),
    dropAudit: m[3] === "dropped",
  };
}

export interface EarlierHandCheck {
  check: StatusHandCheck;
  /** The current sample that covers the same states with a newer extractor version. */
  replacedBy: string | null;
  dropAudit: boolean;
}

export interface HandCheckGroups {
  /** The newest precision sample for each state set: what the page leads with. */
  current: StatusHandCheck[];
  /** Superseded runs and drop audits, newest first. */
  earlier: EarlierHandCheck[];
}

/**
 * Splits hand-check samples into the latest per dataset and the earlier runs. For each state, the
 * precision sample with the highest extractor version (then the latest date) is current; a sample
 * current for none of its states is earlier, replaced by the current sample sharing a state with
 * the highest version. Samples whose names do not parse are always current.
 */
export function groupHandChecks(checks: StatusHandCheck[]): HandCheckGroups {
  const parsed = checks.map((c) => ({ c, p: parseCheckSample(c.sample) }));
  const best = new Map<string, { c: StatusHandCheck; version: number }>();
  for (const { c, p } of parsed) {
    if (!p || p.dropAudit) continue;
    for (const st of p.states) {
      const key = `${c.target}:${st}`;
      const b = best.get(key);
      if (!b || p.version > b.version || (p.version === b.version && c.lastAt > b.c.lastAt)) {
        best.set(key, { c, version: p.version });
      }
    }
  }
  const currentSet = new Set([...best.values()].map((b) => b.c));
  const current: StatusHandCheck[] = [];
  const earlier: EarlierHandCheck[] = [];
  for (const { c, p } of parsed) {
    if (!p) {
      current.push(c);
      continue;
    }
    if (!p.dropAudit && currentSet.has(c)) {
      current.push(c);
      continue;
    }
    let replacedBy: { c: StatusHandCheck; version: number } | null = null;
    for (const st of p.states) {
      const b = best.get(`${c.target}:${st}`);
      if (b && b.c !== c && (!replacedBy || b.version > replacedBy.version)) replacedBy = b;
    }
    earlier.push({ check: c, replacedBy: replacedBy?.c.sample ?? null, dropAudit: p.dropAudit });
  }
  const newest = (a: StatusHandCheck, b: StatusHandCheck) => b.lastAt.localeCompare(a.lastAt);
  current.sort(newest);
  earlier.sort((a, b) => newest(a.check, b.check));
  return { current, earlier };
}
