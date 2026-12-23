/**
 * Topic-pilot evidence rows, shaped for the receipt pages (GET /receipts/evidence/:rowId).
 *
 * The pilots' canonical evidence lives in the repo as CSV files (docs/research/<pilot>/), not in
 * D1. Each pilot names its columns a little differently; this module maps every pilot's file to
 * one small record. scripts/trust-evidence.mjs writes the records to the api worker's bundle
 * (workers/api/src/data/pilot-evidence.json), and a test there fails if that file drifts from the
 * CSVs, so the receipt pages never show a hand-typed value.
 * @module
 */
import { itemTextRule } from "./name-screen.js";
import { parseCsv } from "./csv.js";
import { RESEARCH_TOPICS, type ResearchTopic } from "./research-archive.js";

/** The canonical evidence file of each topic's pilot folder (datacenter's combined dataset). */
export const PILOT_EVIDENCE_FILES: Record<ResearchTopic, string> = {
  datacenter: "datacenter_evidence.csv",
  tax_incentives: "evidence.csv",
  surveillance_tech: "evidence.csv",
  opioid_settlements: "evidence.csv",
  energy_siting: "evidence.csv",
  immigration_enforcement: "evidence.csv",
  police_settlements: "evidence.csv",
  local_ai: "evidence.csv",
  no_bid_contracts: "evidence.csv",
  housing_zoning: "evidence.csv",
};

/** Pilots whose rows give a 16-hex snapshot key that archive.csv maps to a source_snapshots id. */
export const PILOT_ARCHIVE_FILE = "archive.csv";
/** The documents a pilot fetched; where it has source_snapshot_row, the stored copy of each. */
export const PILOT_SNAPSHOTS_FILE = "snapshots.csv";

/** One stored copy a row points at: the source_snapshots id when known, and the recorded sha256. */
export interface PilotStoredCopy {
  label: "platform answer" | "source document";
  snapshotId: number | null;
  sha256: string | null;
}

export interface PilotEvidence {
  /** The pilot's own row id (dc-0001, ti-0042): the receipt URL's key. */
  id: string;
  topic: ResearchTopic;
  state: string;
  government: string;
  govId: string | null;
  date: string | null;
  /** What we claim the record shows: the pilot's item label, or its class and body. */
  claim: string;
  /** The pilot's class (moratorium_adopted, agreement_287g, ...); no-bid contracts' route. */
  cls: string | null;
  quote: string;
  /** The official page a reader opens (Legistar matter, CivicClerk event files). */
  evidenceUrl: string | null;
  /** The exact file or API answer the quote was read from. */
  sourceFile: string | null;
  copies: PilotStoredCopy[];
  /** How the quote was checked against stored bytes (exact, sha_match+exact, ...). */
  storedCheck: string | null;
  /** The re-fetch check, where the pilot made one (exact, not_rechecked). */
  liveCheck: string | null;
  agendaItemIds: number[];
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^\d{1,10}$/;
const SNAPSHOT_KEY_RE = /^[0-9a-f]{16}$/;

export class PilotEvidenceError extends Error {}

/** Header-keyed rows of a CSV file. */
export function csvRecords(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text.replace(/^\uFEFF/, ""));
  if (!header) return [];
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ""])));
}

const blank = (v: string | undefined): string | null => {
  const t = (v ?? "").trim();
  return t === "" ? null : t;
};

function snapshotId(v: string | undefined): number | null {
  const t = blank(v);
  return t !== null && ID_RE.test(t) ? Number(t) : null;
}

function sha(v: string | undefined): string | null {
  const t = blank(v)?.toLowerCase() ?? null;
  return t !== null && SHA256_RE.test(t) ? t : null;
}

function agendaIds(...values: (string | undefined)[]): number[] {
  const ids = new Set<number>();
  for (const v of values) {
    for (const part of (v ?? "").split(/[^0-9]+/)) if (ID_RE.test(part)) ids.add(Number(part));
  }
  return [...ids].sort((a, b) => a - b);
}

/** "moratorium_adopted" → "Moratorium adopted". */
export function humanize(code: string): string {
  const t = code.replace(/_/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** archive.csv: 16-hex snapshot key → source_snapshots id, for rows stored with outcome match. */
export function archiveSnapshotIds(archiveCsv: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of csvRecords(archiveCsv)) {
    const key = blank(r["snapshot_id"]);
    const id = snapshotId(r["snapshot_row"]);
    if (key && id !== null && r["outcome"] === "match") out.set(key, id);
  }
  return out;
}

/**
 * snapshots.csv: fetched document URL → its stored copy, for pilots whose file records
 * source_snapshot_row (energy siting). Rows not stored (too large, walled) are left out.
 */
export function documentSnapshots(snapshotsCsv: string): Map<string, PilotStoredCopy> {
  const out = new Map<string, PilotStoredCopy>();
  for (const r of csvRecords(snapshotsCsv)) {
    const url = blank(r["source_file"]);
    const id = snapshotId(r["source_snapshot_row"]);
    if (url && id !== null) {
      out.set(url, { label: "source document", snapshotId: id, sha256: sha(r["sha256"]) });
    }
  }
  return out;
}

/**
 * One pilot's evidence file as receipt records. `archiveCsv` is the pilot's archive.csv, used only
 * where a row's snapshot_id is a 16-hex key rather than a source_snapshots id (the data-center
 * pilot). `snapshotsCsv` is its snapshots.csv: where that records the stored copy of the document a
 * row's quote was read from (source_file), the copy is added. Throws on a row without an id or a
 * quote: every receipt needs both.
 */
export function normalizePilotEvidence(
  topic: ResearchTopic,
  csv: string,
  archiveCsv = "",
  snapshotsCsv = "",
): PilotEvidence[] {
  const archive = archiveSnapshotIds(archiveCsv);
  const documents = documentSnapshots(snapshotsCsv);
  return csvRecords(csv).map((r, i) => {
    const id = blank(r["row_id"]);
    const quote = blank(r["quote"]);
    if (!id || !quote) {
      throw new PilotEvidenceError(`${topic} row ${i + 2}: row_id and quote are required`);
    }
    const copies: PilotStoredCopy[] = [];
    const itemSha = sha(r["snapshot_sha256"] ?? r["item_snapshot_sha256"]);
    const rawKey = blank(r["snapshot_row"] ?? r["item_snapshot_row"] ?? r["snapshot_id"]);
    let itemId = snapshotId(rawKey ?? undefined);
    if (itemId === null && rawKey !== null && SNAPSHOT_KEY_RE.test(rawKey)) {
      itemId = archive.get(rawKey) ?? null;
    }
    // The data-center pilot's snapshot is the source document itself; the others store the
    // platform's raw answer (Legistar event items, CivicClerk meeting) as the item's copy.
    const itemLabel = topic === "datacenter" ? "source document" : "platform answer";
    if (itemSha || itemId !== null)
      copies.push({ label: itemLabel, snapshotId: itemId, sha256: itemSha });
    const docSha = sha(r["source_document_sha256"]);
    const docId = snapshotId(r["source_document_snapshot_row"]);
    if (docSha || docId !== null) {
      copies.push({ label: "source document", snapshotId: docId, sha256: docSha });
    }
    const fetched = documents.get(blank(r["source_file"]) ?? "");
    if (fetched && !copies.some((c) => c.snapshotId === fetched.snapshotId)) copies.push(fetched);
    // The no-bid pilot names its class "route" (sole_source, emergency, cooperative, ...).
    const cls = blank(r["cls"] ?? r["route"]);
    const label = blank(r["item"]);
    const detail = [blank(r["instrument"]), blank(r["tech"]), blank(r["kind"])]
      .filter(Boolean)
      .join(", ");
    const kind = cls ? humanize(cls) : "Recorded item";
    const claim =
      label ??
      [detail ? `${kind} (${detail.replace(/_/g, " ")})` : kind, blank(r["body"])]
        .filter(Boolean)
        .join(" · ");
    return {
      id,
      topic,
      state: blank(r["state"]) ?? "",
      government: blank(r["government"]) ?? "",
      govId: blank(r["gov_id"]),
      date: blank(r["date"]),
      claim,
      cls,
      quote,
      evidenceUrl: blank(r["evidence"]),
      sourceFile: blank(r["source_file"] ?? r["source_document"]),
      copies,
      storedCheck: blank(r["stored_check"] ?? r["quote_check"]),
      liveCheck: blank(r["live_check"]),
      agendaItemIds: agendaIds(r["agenda_item_id"], r["agenda_item_ids"]),
    };
  });
}

/** A pilot row's id and its (redacted) quote, as an agenda-item or vote receipt prints them. */
export interface PilotQuote {
  id: string;
  quote: string;
  /** Every agenda item the row cites: the quote may come from any of them. */
  agendaItemIds: number[];
}

/**
 * Agenda item id → the pilot rows that cite it, in bundle order. A receipt reached from a pilot
 * row prints these quotes, never the item's platform title, which can name private individuals
 * the pilot removed (rulings/odw-no-private-names).
 */
export function pilotQuotesByAgendaItem(rows: readonly PilotEvidence[]): Map<number, PilotQuote[]> {
  const out = new Map<number, PilotQuote[]>();
  for (const r of rows) {
    for (const a of r.agendaItemIds) {
      const list = out.get(a) ?? [];
      list.push({ id: r.id, quote: r.quote, agendaItemIds: r.agendaItemIds });
      out.set(a, list);
    }
  }
  return out;
}

/**
 * Whether a pilot row may not show: an agenda item it cites is withheld or unknown (`withheld`,
 * from withheldItems), or its quote is itself a case about a private person. The rows were read by
 * hand before the title rules existed, so the rules decide on every request, not a list.
 */
export function pilotRowRefused(
  row: Pick<PilotEvidence, "quote" | "agendaItemIds">,
  withheld: ReadonlySet<number>,
): boolean {
  return row.agendaItemIds.some((id) => withheld.has(id)) || itemTextRule(row.quote, {}).docket;
}

/** The pilot folder of a topic, relative to docs/research/. */
export function pilotFolder(topic: ResearchTopic): string {
  return RESEARCH_TOPICS[topic].pilot;
}

/**
 * Every topic's evidence, in registry order. `read(folder, file)` returns a file of
 * docs/research/<folder>/ or null when it is absent (only archive.csv may be absent). Shared by
 * scripts/trust-evidence.mjs (writes the bundle) and the api test that keeps the bundle fresh.
 */
export function buildPilotEvidence(
  read: (folder: string, file: string) => string | null,
): PilotEvidence[] {
  const out: PilotEvidence[] = [];
  const seen = new Set<string>();
  for (const topic of Object.keys(PILOT_EVIDENCE_FILES) as ResearchTopic[]) {
    const folder = pilotFolder(topic);
    const csv = read(folder, PILOT_EVIDENCE_FILES[topic]);
    if (csv === null) {
      throw new PilotEvidenceError(`${folder}/${PILOT_EVIDENCE_FILES[topic]} is missing`);
    }
    const archive = read(folder, PILOT_ARCHIVE_FILE) ?? "";
    const snapshots = read(folder, PILOT_SNAPSHOTS_FILE) ?? "";
    for (const row of normalizePilotEvidence(topic, csv, archive, snapshots)) {
      if (seen.has(row.id)) throw new PilotEvidenceError(`duplicate row id ${row.id}`);
      seen.add(row.id);
      out.push(row);
    }
  }
  return out;
}

/**
 * Plain words for the pilots' check codes (each pilot README defines its own). A row's code can
 * hold several space-separated codes ("snapshot_exact agenda_pdf_exact"). A test fails when the
 * bundle carries a code this table lacks, so the pages never show a bare code alone.
 */
export const CHECK_PHRASES: Record<string, string> = {
  exact: "quote found word for word in the source document",
  exact_snapshot: "quote found word for word in our stored copy of the platform's answer",
  snapshot_exact: "quote found word for word in our stored copy of the platform's answer",
  "sha_match+exact":
    "our stored copy is unchanged (same sha256) and the quote is in it word for word",
  exact_fields:
    "each part of the quote found word for word (the record splits it across fields or columns)",
  civicclerk_text: "quote found in the platform's own text version of a scanned file",
  ocr: "quote found by reading the scanned pages (OCR, close match)",
  keyword: "quote withheld (residents' comments); checked only that the record names the topic",
  agenda_pdf_exact: "also found word for word in the agenda PDF",
  agenda_pdf_fuzzy: "also found in the agenda PDF (close match)",
  legistar_live_exact: "also found word for word when re-fetched from the official site",
  civicclerk_live_exact: "also found word for word when re-fetched from the official site",
};

/** Plain words for the pilots' live re-fetch codes. */
export const LIVE_CHECK_PHRASES: Record<string, string> = {
  exact: "re-fetched from the official site: quote still there word for word",
  not_rechecked: "not re-checked on the live site",
  missing:
    "re-fetched from the official site: the item has been edited since and the quote is no longer there (our stored copy still holds it)",
};

/** A check code as plain phrases, each with its code; unknown codes are kept as their code. */
export function checkPhrases(
  code: string | null,
  table: Record<string, string> = CHECK_PHRASES,
): { phrase: string; code: string }[] {
  if (!code) return [];
  return code
    .split(/\s+/)
    .filter(Boolean)
    .map((c) => ({ phrase: table[c] ?? c, code: c }));
}
