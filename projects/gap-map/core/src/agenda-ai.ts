// AgendaCenter agenda items read with Workers AI: the first reader built on the AI-reader
// framework (core/src/ai-reader.ts, .claude/rules/ai-readers.md).
//
// The loader (scripts/agenda-items-load.mjs --reader ai) reads the agenda PDF's text lines in the
// container with pdf.js, as for the rule-based reader, and posts them with the rule reader's items
// to POST /admin/ai-read/agenda-items. The api runs readAgendaWithAi: the model is shown the
// numbered lines and returns, for each item, the number, title and section it copied and the line
// ids it copied them from. Every value is checked against those lines (groundValue) and dropped
// when it is not there; an item the rule reader read the same way is `agreed`, any other grounded
// item `grounded`. The loader turns the answer into an AgendaPdfPost (agendaAiPost) whose items
// carry page, lines, evidence and confidence, so every stored item points at where it was read.
//
// No pdf.js here: this module is api-safe (agenda-pdf-boundary.test.ts).
import {
  AI_CONFIDENCE,
  AI_MAX_SOURCE_LINES,
  AiReaderError,
  aiMaxCallUsd,
  aiReaderVersion,
  fitSourceLines,
  formatSourceLines,
  groundValue,
  groundingText,
  runAiJson,
  type AiEvidence,
  type AiReaderSpec,
  type AiSourceLine,
  type AiTextRunner,
  type AiUsage,
} from "./ai-reader.js";
import {
  AGENDA_PDF_POST_FORMAT,
  MAX_AGENDA_PDF_POST_ITEMS,
  type AgendaPdfPost,
  type AgendaPdfPostItem,
} from "./agenda-items.js";

/** The AgendaCenter agenda-items reader: bump promptVersion with any prompt or check change. */
export const AGENDA_AI_READER: AiReaderSpec = {
  reader: "agenda-items",
  promptVersion: "2026-12-06.2",
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
};
/** Output cap per call: ~250 items' worth of compact JSON. */
export const AGENDA_AI_MAX_OUTPUT_TOKENS = 6_000;
/** The worst-case cost of one agenda (USD): a ledger asks for this before each call. */
export const AGENDA_AI_MAX_CALL_USD = aiMaxCallUsd(
  AGENDA_AI_READER.model,
  AGENDA_AI_MAX_OUTPUT_TOKENS,
);
/** Most source lines a request may carry: what fitSourceLines keeps at most. */
export const AGENDA_AI_MAX_LINES = AI_MAX_SOURCE_LINES;

const MAX_TITLE = 2000;
/** Longest line text a request may carry (the reader sends at most AI_MAX_LINE_CHARS). */
const MAX_REQUEST_LINE = 2000;
const MAX_SECTION = 500;
const MAX_NUMBER = 60;

export const AGENDA_AI_SYSTEM = `You read the text of a U.S. local government meeting agenda and list its agenda items.
The text is given as numbered lines: "[id|pPAGE] text". Answer with JSON only.

Rules:
- An agenda item is a numbered or lettered entry of the agenda's outline (1., 2., A., b., i., 6.1, (a), Item 3). Unnumbered text, notices, attendance lists, document or attachment lists, page headers and footers, and the meeting's date, time and place are not items.
- A heading that only groups the items under it (e.g. "NEW BUSINESS", "Consent Agenda") is a section, not an item, even when it is numbered. Give each item the nearest heading above it as its section, or "" when there is none.
- Copy text exactly as printed. Never correct, complete, summarise or invent anything. Every value you give must be text that appears in the lines you cite.
- number: the item's marker exactly as printed without trailing punctuation ("3", "B", "6.1", "a"), or "" when it has none.
- title: the item's full title, which may run over several consecutive lines. Leave out the marker, times printed in a separate column, page numbers, and descriptions or staff notes printed after the title. Keep the words of the title in order.
- title_lines: the ids of the consecutive lines the title is copied from, the marker's line first.
- section and section_line: the heading text exactly as printed (without its marker) and its line id; "" and -1 when there is no heading.
- Many files are packets: after the agenda come minutes, reports or attachments. Stop at the agenda's adjournment or where the agenda ends; never list items from minutes or attachments.
- If the text is not an agenda (minutes, a notice, a cancellation), answer {"items": []}.

Example: for the lines
[6|p1] 1. CALL TO ORDER
[7|p1] 2. CONSENT AGENDA
[8|p1] a. Approve minutes of the November 4
[9|p1] regular meeting
the answer is {"items": [{"number": "1", "title": "CALL TO ORDER", "title_lines": [6], "section": "", "section_line": -1}, {"number": "a", "title": "Approve minutes of the November 4 regular meeting", "title_lines": [8, 9], "section": "CONSENT AGENDA", "section_line": 7}]}`;

const ITEM_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          number: { type: "string" },
          title: { type: "string" },
          title_lines: { type: "array", items: { type: "integer" } },
          section: { type: "string" },
          section_line: { type: "integer" },
        },
        required: ["number", "title", "title_lines", "section", "section_line"],
      },
    },
  },
  required: ["items"],
} as const;

/** An item as the rule reader read it (an AgendaPdfPostItem without id), for agreement. */
export interface RuleItem {
  number: string | null;
  section: string | null;
  title: string;
}

/** One item the AI reader kept: every value grounded in the lines it names. */
export interface AgendaAiItem {
  number: string | null;
  section: string | null;
  title: string;
  page: number;
  /** Line ids (of the numbered lines sent to the model) the title was copied from. */
  lines: number[];
  /** Those lines' text as compared (groundingText): provenance that survives a pdf.js upgrade. */
  quote: string;
  /** Line id of the section heading, or null. */
  sectionLine: number | null;
  evidence: AiEvidence;
  confidence: number;
}

/** Why a model item was not kept (counted, never stored). */
export type AgendaAiRejection =
  | "malformed"
  | "title_not_grounded"
  | "title_cut"
  | "number_not_grounded"
  | "section_not_grounded"
  | "duplicate"
  | "too_long";

export interface AgendaAiReading {
  reader: string;
  items: AgendaAiItem[];
  rejected: Partial<Record<AgendaAiRejection, number>>;
  /** Pages of the text left out to fit the model's context (0 for a normal agenda). */
  pagesLeftOut: number;
  usage: AiUsage;
  costUsd: number;
}

/** Validate POST /admin/ai-read/agenda-items: { lines: [{page, text}], rule_items?: [...] }. */
export function parseAgendaAiRequest(body: unknown): {
  lines: { page: number; text: string }[];
  ruleItems: RuleItem[];
} {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(b.lines) || b.lines.length === 0) {
    throw new AiReaderError("lines must be a non-empty list of {page, text}", 400);
  }
  if (b.lines.length > AGENDA_AI_MAX_LINES) {
    throw new AiReaderError(`more than ${AGENDA_AI_MAX_LINES} lines`, 413);
  }
  const lines = b.lines.map((l: unknown) => {
    const o = (l ?? {}) as Record<string, unknown>;
    if (
      !Number.isInteger(o.page) ||
      (o.page as number) < 1 ||
      typeof o.text !== "string" ||
      o.text.length > MAX_REQUEST_LINE
    ) {
      throw new AiReaderError(
        `each line must be {page: integer ≥ 1, text: string of ≤ ${MAX_REQUEST_LINE} chars}`,
        400,
      );
    }
    return { page: o.page as number, text: o.text };
  });
  const raw = b.rule_items ?? [];
  if (!Array.isArray(raw) || raw.length > MAX_AGENDA_PDF_POST_ITEMS) {
    throw new AiReaderError("rule_items must be a list of {number, section, title}", 400);
  }
  const ruleItems = raw.map((r: unknown) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
    if (typeof o.title !== "string") {
      throw new AiReaderError("rule_items must be a list of {number, section, title}", 400);
    }
    return { number: s(o.number), section: s(o.section), title: o.title };
  });
  return { lines, ruleItems };
}

/** Comparison key for agreement: grounding text, case-folded, trailing punctuation dropped. */
function sameKey(s: string | null): string {
  return groundingText(s ?? "")
    .toLowerCase()
    .replace(/[\s.:;,–-]+$/, "");
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A label printed before an item's marker: "Item", "Agenda Item", "No.", "#", in any case. */
const ITEM_LABEL = /^(?:agenda\s+)?(?:item\s*)?(?:no\.?\s*)?#?\s*/iu;

/**
 * What may precede an item's title on its first line: its own marker ("3.", "(b)", "Item #4",
 * "IV -"), matched case-sensitively ("A." and "a." are different outline levels), and nothing
 * else; for an unnumbered item at most a bullet. Ties the number and the title to the same
 * printed entry.
 */
function markerOnly(before: string, number: string): boolean {
  const b = before.trim();
  if (number === "") return /^[•·▪◦*-]?$/u.test(b);
  const rest = b.replace(ITEM_LABEL, "");
  return new RegExp(`^[(\\[]?${escape(number)}[.):\\]]*\\s*[-–—:]?$`, "u").test(rest);
}

/** A heading's own marker: "B.", "2 -", "IV:", "Section 2 -", "PART II:" (never a word). */
const HEADING_MARKER =
  /^(?:(?:section|part|article)\s+)?[([]?(?:\p{N}+(?:\.\p{N}+)*|\p{L}|[IVXLCDM]+|[ivxlcdm]+)[.):\]]*\s*[-–—:]?$/iu;

/** What may precede a section heading on its line (nothing, or a marker) and follow it. */
function headingOnly(before: string, after: string): boolean {
  const b = before.trim();
  return (
    (b === "" || (HEADING_MARKER.test(b) && /\s$/u.test(before))) && /^[\s:.\-–—]*$/u.test(after)
  );
}

/**
 * What may follow a title on its last line: nothing, or — when the title ends a sentence — more
 * text, or a time or page column. A title cut mid-phrase ("Approve rezoning request" from
 * "Approve rezoning request - denial recommended") is refused.
 */
function titleEnds(title: string, after: string): boolean {
  const a = after.trim();
  if (a === "") return true;
  if (/[.:;!?)\]]$/u.test(title)) return true;
  return /^(?:\.{2,}\s*)?(?:\d{1,2}(?::\d{2})?\s*(?:[ap]\.?\s?m\.?)?|(?:page|pg\.?|p\.)\s*\d+(?:\s*-\s*\d+)?|\d+)$/iu.test(
    a,
  );
}

/** "3. Adjourn" → "Adjourn" when the item's number is 3; any other title unchanged. */
function stripMarker(title: string, number: string): string {
  if (number === "") return title;
  const m = new RegExp(`^\\(?${escape(number)}[.):]*\\s+(?=\\S)`).exec(title);
  return m ? title.slice(m[0].length) : title;
}

const asStr = (v: unknown): string | null => (typeof v === "string" ? v : null);
const asInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) ? v : null;

/**
 * Checks the model's items against the lines (never trusting a value it cannot find there) and
 * assigns each kept item its evidence band. Exported for tests; readAgendaWithAi calls it.
 */
export function checkAgendaAiItems(
  json: unknown,
  lines: readonly AiSourceLine[],
  ruleItems: readonly RuleItem[],
): { items: AgendaAiItem[]; rejected: Partial<Record<AgendaAiRejection, number>> } {
  const rejected: Partial<Record<AgendaAiRejection, number>> = {};
  const reject = (why: AgendaAiRejection) => {
    rejected[why] = (rejected[why] ?? 0) + 1;
  };
  const raw = (json as { items?: unknown }).items;
  const list = Array.isArray(raw) ? raw : [];
  const rules = new Set(
    ruleItems.map((r) => `${sameKey(r.number)}|${sameKey(r.section)}|${sameKey(r.title)}`),
  );
  const items: AgendaAiItem[] = [];
  const usedLines = new Set<number>();
  for (const r of list) {
    const o = (r ?? {}) as Record<string, unknown>;
    const title = asStr(o.title);
    const number = asStr(o.number);
    const section = asStr(o.section);
    const sectionLine = asInt(o.section_line);
    const cited = Array.isArray(o.title_lines) ? o.title_lines.map(asInt) : null;
    if (
      title === null ||
      number === null ||
      section === null ||
      sectionLine === null ||
      cited === null ||
      cited.some((c) => c === null)
    ) {
      reject("malformed");
      continue;
    }
    // The marker as printed without its punctuation: "(13)" -> "13", "6.1." -> "6.1".
    const n = groundingText(number)
      .replace(/^[([]+/u, "")
      .replace(/[.):\]]+$/u, "");
    const sec = groundingText(section);
    const full = groundingText(title);
    // A title the model left starting with its own marker ("3. Adjourn") is tried without it too:
    // removing printed text is not inventing any. The title as given is tried first, so "5 Year
    // Plan" under marker "5." keeps its 5.
    const candidates = [...new Set([full, stripMarker(full, n)])];
    const t0 = candidates[0]!;
    if (t0.length > MAX_TITLE || n.length > MAX_NUMBER || sec.length > MAX_SECTION) {
      reject("too_long");
      continue;
    }
    if (!candidates.some((c) => groundValue(lines, cited as number[], c, () => true))) {
      reject("title_not_grounded");
      continue;
    }
    // Printed in the cited lines, but is it this item's title, right after its own marker?
    let t = t0;
    let prov = null;
    for (const c of candidates) {
      prov = groundValue(lines, cited as number[], c, (before) => markerOnly(before, n));
      if (prov) {
        t = c;
        break;
      }
    }
    if (!prov) {
      reject("number_not_grounded");
      continue;
    }
    // ... and the whole title, not its first words?
    if (!titleEnds(t, prov.after)) {
      reject("title_cut");
      continue;
    }
    let keptSection: string | null = null;
    let keptSectionLine: number | null = null;
    if (sec !== "" || sectionLine >= 0) {
      // The heading must be on the line it names, and above the item it heads.
      if (
        sec === "" ||
        sectionLine < 0 ||
        sectionLine >= prov.lines[0]! ||
        !groundValue(lines, [sectionLine], sec, headingOnly)
      ) {
        reject("section_not_grounded");
        continue;
      }
      keptSection = sec;
      keptSectionLine = sectionLine;
    }
    // One printed line belongs to one item: a second item citing any of the same lines is a
    // duplicate reading of the same entry.
    if (prov.lines.some((l) => usedLines.has(l))) {
      reject("duplicate");
      continue;
    }
    for (const l of prov.lines) usedLines.add(l);
    const evidence: AiEvidence = rules.has(
      `${sameKey(n || null)}|${sameKey(keptSection)}|${sameKey(t)}`,
    )
      ? "agreed"
      : "grounded";
    items.push({
      number: n || null,
      section: keptSection,
      title: t,
      page: prov.page,
      lines: prov.lines,
      quote: prov.quote,
      sectionLine: keptSectionLine,
      evidence,
      confidence: AI_CONFIDENCE[evidence],
    });
    if (items.length >= MAX_AGENDA_PDF_POST_ITEMS) break;
  }
  return { items, rejected };
}

/** Read one agenda's lines with the model; every value checked against the lines. */
export async function readAgendaWithAi(
  ai: AiTextRunner,
  rawLines: readonly { page: number; text: string }[],
  ruleItems: readonly RuleItem[],
): Promise<AgendaAiReading> {
  const { lines, pagesLeftOut } = fitSourceLines(rawLines);
  if (lines.length === 0) throw new AiReaderError("no text lines to read", 400);
  const res = await runAiJson(
    ai,
    AGENDA_AI_READER.model,
    AGENDA_AI_SYSTEM,
    formatSourceLines(lines),
    ITEM_SCHEMA,
    AGENDA_AI_MAX_OUTPUT_TOKENS,
  );
  // An empty answer where the rule reader found items is the model failing, not an agenda with
  // no items: an error (with its cost), never a silent empty reading.
  const listed = (res.json as { items?: unknown }).items;
  if (ruleItems.length > 0 && (!Array.isArray(listed) || listed.length === 0)) {
    throw new AiReaderError(
      `ai_empty: the model listed no items where the rule reader found ${ruleItems.length}`,
      502,
      res.costUsd,
    );
  }
  const { items, rejected } = checkAgendaAiItems(res.json, lines, ruleItems);
  return {
    reader: aiReaderVersion(AGENDA_AI_READER),
    items,
    rejected,
    pagesLeftOut,
    usage: res.usage,
    costUsd: res.costUsd,
  };
}

/**
 * The AgendaPdfPost the loader stores for an AI reading: the rule reading's PDF provenance
 * (sha256, size, pages), the AI items with page, lines, evidence and confidence, the reader
 * version as `parser`, and the call's usage and cost under `ai`. Ids are "L<first line>": stable
 * for the same PDF and reader version. A reading with no items is an error answer (stored
 * parse_failed), never an empty agenda.
 */
export function agendaAiPost(
  rule: Pick<AgendaPdfPost, "pdf">,
  reading: AgendaAiReading,
): AgendaPdfPost {
  const rejected = Object.values(reading.rejected).reduce((s, n) => s + (n ?? 0), 0);
  const items: AgendaPdfPostItem[] = reading.items.map((it) => ({
    id: `L${it.lines[0]}`,
    number: it.number,
    section: it.section,
    title: it.title,
    page: it.page,
    lines: it.lines,
    quote: it.quote,
    evidence: it.evidence,
    confidence: it.confidence,
  }));
  return {
    format: AGENDA_PDF_POST_FORMAT,
    parser: reading.reader,
    pdf: rule.pdf,
    items,
    dropped: rejected,
    error: items.length === 0 ? "no items (ai reader)" : null,
    ai: {
      input_tokens: reading.usage.prompt_tokens,
      output_tokens: reading.usage.completion_tokens,
      cost_usd: Math.round(reading.costUsd * 1e6) / 1e6,
      pages_left_out: reading.pagesLeftOut,
      rejected: reading.rejected,
    },
  };
}
