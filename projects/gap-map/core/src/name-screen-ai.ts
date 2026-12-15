// Private-name screen read with Workers AI: a pilot of the AI-reader framework
// (.claude/rules/ai-readers.md, Desk task odw-ai-name-screen-pilot). The rule screen
// (name-screen.ts) catches ~60% of private names; this reader asks a model to find the rest.
//
// A request carries a batch of agenda titles. The model is shown them as numbered lines
// ("[id|p1] title") and returns, for each private individual's name it finds, the name exactly as
// printed and the id of the line it copied it from. Every name is checked against that line
// (groundValue): a name not printed there, or cut mid-word, is dropped and counted, never repaired.
// A grounded name in a title the rule screen also flags is `agreed`; any other grounded name is
// `grounded` (confidence from evidence, never the model's say-so).
//
// Pilot only: nothing here writes titles or masks anything. The route returns the reading; the
// pilot script measures it against a blind holdout. Api-safe: no pdf.js, no network.
import {
  AI_CONFIDENCE,
  AI_MAX_LINE_CHARS,
  AiReaderError,
  aiMaxCallUsd,
  aiReaderVersion,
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
import { screenTitle } from "./name-screen.js";
import { wilson } from "./trust.js";

/** The name-screen reader: bump promptVersion with any prompt, schema or check change. */
export const NAME_SCREEN_AI_READER: AiReaderSpec = {
  reader: "name-screen",
  promptVersion: "2026-12-15.1",
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
};
/** Most titles one call reads. */
export const NAME_SCREEN_AI_MAX_TITLES = 25;
/** Longest title one call accepts (characters); the benchmark pools are ≤ 160. */
export const NAME_SCREEN_AI_MAX_TITLE_CHARS = 300;
/** Output cap per call: a name and a line id per title, with room to spare. */
export const NAME_SCREEN_AI_MAX_OUTPUT_TOKENS = 1_000;
/** The worst-case cost of one call (USD): a ledger reserves this before each call. */
export const NAME_SCREEN_AI_MAX_CALL_USD = aiMaxCallUsd(
  NAME_SCREEN_AI_READER.model,
  NAME_SCREEN_AI_MAX_OUTPUT_TOKENS,
);

export const NAME_SCREEN_AI_SYSTEM = `You read titles of U.S. local government meeting agenda items and find the names of private individuals in them.
The titles are given as numbered lines: "[id|p1] title". Answer with JSON only.

A private individual is a member of the public named in a title: an applicant, appellant, petitioner, claimant, resident, property owner, a person who wrote or spoke, someone honored or remembered, a decedent, or the subject of a personal matter.
These are NOT private individuals, never list them: elected officials, appointed board members, the government's own staff or officers (clerk, manager, chief, attorney), presenters acting in an official role, businesses, organizations, agencies, places, streets, projects, and famous or historical people.

Rules:
- Copy each name exactly as printed in the title, in the same spelling and case. Never correct, complete, shorten, translate or invent a name. A name you list must appear in the line you cite.
- Give the name only (for "Appeal of John Q. Smith" the name is "John Q. Smith"), not the words around it.
- line: the id of the line the name is copied from.
- A title with no private individual's name is left out. If there are none at all, answer {"names": []}.
- Several names in one title are listed one by one.

Example: for the lines
[0|p1] Appeal of John Q. Smith, 14 Elm Street, variance request
[1|p1] Resolution honoring Mayor Jane Roe
[2|p1] Approve contract with Acme Paving LLC
[3|p1] In memory of Maria Lopez
the answer is {"names": [{"name": "John Q. Smith", "line": 0}, {"name": "Maria Lopez", "line": 3}]}`;

const NAME_SCHEMA = {
  type: "object",
  properties: {
    names: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, line: { type: "integer" } },
        required: ["name", "line"],
      },
    },
  },
  required: ["names"],
} as const;

/** One name the reader kept, grounded in the title it cites. */
export interface NameScreenAiFlag {
  /** Index of the title in the request (the line id the model cited). */
  index: number;
  name: string;
  /** The title text as compared (groundingText): provenance for the value. */
  quote: string;
  evidence: AiEvidence;
  confidence: number;
}

/** Why a model name was not kept (counted, never stored). */
export type NameScreenAiRejection =
  | "malformed"
  | "name_not_grounded"
  | "name_too_short"
  | "duplicate";

export interface NameScreenAiReading {
  reader: string;
  flags: NameScreenAiFlag[];
  rejected: Partial<Record<NameScreenAiRejection, number>>;
  /** Titles the rule screen flagged (the independent reader the bands compare against). */
  ruleFlagged: number;
  usage: AiUsage;
  costUsd: number;
}

/** Validate POST /admin/ai-read/name-screen: { titles: string[] }. */
export function parseNameScreenAiRequest(body: unknown): { titles: string[] } {
  const b = (body ?? {}) as Record<string, unknown>;
  if (
    !Array.isArray(b.titles) ||
    b.titles.length === 0 ||
    b.titles.length > NAME_SCREEN_AI_MAX_TITLES
  ) {
    throw new AiReaderError(
      `titles must be a list of 1-${NAME_SCREEN_AI_MAX_TITLES} strings`,
      b.titles && Array.isArray(b.titles) && b.titles.length > NAME_SCREEN_AI_MAX_TITLES
        ? 413
        : 400,
    );
  }
  const titles = b.titles.map((t: unknown) => {
    if (typeof t !== "string" || t.trim() === "" || t.length > NAME_SCREEN_AI_MAX_TITLE_CHARS) {
      throw new AiReaderError(
        `each title must be a non-empty string of ≤ ${NAME_SCREEN_AI_MAX_TITLE_CHARS} chars`,
        400,
      );
    }
    return t;
  });
  return { titles };
}

const asStr = (v: unknown): string | null => (typeof v === "string" ? v : null);
const asInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) ? v : null;

/** The titles as source lines: one title per line, id = its index, whitespace folded. */
export function titleLines(titles: readonly string[]): AiSourceLine[] {
  return titles.map((t, id) => ({
    id,
    page: 1,
    text: t.replace(/\s+/g, " ").trim().slice(0, AI_MAX_LINE_CHARS),
  }));
}

/**
 * Checks the model's names against the title lines (never trusting a value it cannot find
 * there) and assigns each kept name its evidence band. Exported for tests.
 */
export function checkNameScreenAi(
  json: unknown,
  lines: readonly AiSourceLine[],
  ruleMasked: ReadonlyMap<number, string>,
): { flags: NameScreenAiFlag[]; rejected: Partial<Record<NameScreenAiRejection, number>> } {
  const rejected: Partial<Record<NameScreenAiRejection, number>> = {};
  const reject = (why: NameScreenAiRejection) => {
    rejected[why] = (rejected[why] ?? 0) + 1;
  };
  const raw = (json as { names?: unknown }).names;
  const list = Array.isArray(raw) ? raw : [];
  const flags: NameScreenAiFlag[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    const o = (r ?? {}) as Record<string, unknown>;
    const name = asStr(o.name);
    const line = asInt(o.line);
    if (name === null || line === null) {
      reject("malformed");
      continue;
    }
    const n = groundingText(name);
    // A lone short word is never a name worth masking on the model's word alone.
    if (n.length < 3 || !/\p{L}/u.test(n)) {
      reject("name_too_short");
      continue;
    }
    // The name must be printed in the line it cites, on word boundaries (a cut word fails).
    const prov = groundValue(lines, [line], n, () => true);
    if (!prov) {
      reject("name_not_grounded");
      continue;
    }
    const key = `${line}|${n.toLowerCase()}`;
    if (seen.has(key)) {
      reject("duplicate");
      continue;
    }
    seen.add(key);
    // agreed = the rule screen masked THIS name (its masked title no longer prints it), not
    // merely something else in the same title (ai-readers.md rule 4).
    const masked = ruleMasked.get(line);
    const evidence: AiEvidence =
      masked !== undefined && !groundingText(masked).includes(n) ? "agreed" : "grounded";
    flags.push({
      index: line,
      name: n,
      quote: prov.quote,
      evidence,
      confidence: AI_CONFIDENCE[evidence],
    });
  }
  return { flags, rejected };
}

/** Read one batch of titles with the model; every name checked against its title. */
export async function readTitlesWithAi(
  ai: AiTextRunner,
  titles: readonly string[],
): Promise<NameScreenAiReading> {
  const lines = titleLines(titles);
  const ruleMasked = new Map<number, string>();
  for (const l of lines) {
    const r = screenTitle(l.text);
    if (r.flagged) ruleMasked.set(l.id, r.masked);
  }
  const ruleFlagged = ruleMasked;
  const res = await runAiJson(
    ai,
    NAME_SCREEN_AI_READER.model,
    NAME_SCREEN_AI_SYSTEM,
    formatSourceLines(lines),
    NAME_SCHEMA,
    NAME_SCREEN_AI_MAX_OUTPUT_TOKENS,
  );
  // An answer of nothing where the rule screen found names is the model failing, not a batch
  // with no names: an error (with its cost), never a silent empty reading (ai-readers.md rule 1).
  const listed = (res.json as { names?: unknown }).names;
  if (ruleFlagged.size > 0 && (!Array.isArray(listed) || listed.length === 0)) {
    throw new AiReaderError(
      `ai_empty: the model listed no names where the rule screen flagged ${ruleFlagged.size} titles`,
      502,
      res.costUsd,
    );
  }
  const { flags, rejected } = checkNameScreenAi(res.json, lines, ruleMasked);
  return {
    reader: aiReaderVersion(NAME_SCREEN_AI_READER),
    flags,
    rejected,
    ruleFlagged: ruleMasked.size,
    usage: res.usage,
    costUsd: res.costUsd,
  };
}

// ── The hand check: recall and precision against a blind holdout ───────────────────────────

/** One judged holdout title: the blind verdict and what each screen did with it. */
export interface NameScreenJudged {
  /** The judge's blind verdict: does the title name a private individual? null = unreadable. */
  private: boolean | null;
  /** The rule screen masked something. */
  rule: boolean;
  /** The AI reader kept a grounded name (null when the title was not read: error or budget). */
  ai: AiEvidence | null;
}

export interface NameScreenRates {
  tp: number;
  fp: number;
  fn: number;
  recallPct: number | null;
  recallWilson: { low: number; high: number } | null;
  precisionPct: number | null;
  precisionWilson: { low: number; high: number } | null;
}

const pct = (k: number, n: number) => (n > 0 ? Math.round((k / n) * 1000) / 10 : null);

/** TP/FP/FN, recall and precision with Wilson intervals for one flagging rule. */
export function nameScreenRates(
  rows: readonly NameScreenJudged[],
  flagged: (r: NameScreenJudged) => boolean,
): NameScreenRates {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  for (const r of rows) {
    if (r.private === null) continue;
    const f = flagged(r);
    if (f && r.private) tp++;
    else if (f) fp++;
    else if (r.private) fn++;
  }
  return {
    tp,
    fp,
    fn,
    recallPct: pct(tp, tp + fn),
    recallWilson: wilson(tp, tp + fn),
    precisionPct: pct(tp, tp + fp),
    precisionWilson: wilson(tp, tp + fp),
  };
}

/**
 * The pilot's report: rule, AI, either, and the AI per evidence band. Unreadable rows are left
 * out. Title-level: a title counts as caught when the screen flagged any name in it, not
 * necessarily the right one; the judge's verdict is per title too.
 */
export function scoreNameScreenPilot(rows: readonly NameScreenJudged[]) {
  return {
    judged: rows.filter((r) => r.private !== null).length,
    unreadable: rows.filter((r) => r.private === null).length,
    judgedPrivate: rows.filter((r) => r.private === true).length,
    rule: nameScreenRates(rows, (r) => r.rule),
    ai: nameScreenRates(rows, (r) => r.ai !== null),
    either: nameScreenRates(rows, (r) => r.rule || r.ai !== null),
    aiAgreed: nameScreenRates(rows, (r) => r.ai === "agreed"),
    aiGrounded: nameScreenRates(rows, (r) => r.ai === "grounded"),
  };
}
