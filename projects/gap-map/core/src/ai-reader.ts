// The AI-reader framework (.claude/rules/ai-readers.md): the one set of rules every source read
// with a language model follows, so they are written once and not per source.
//
//   1. Extractive only. The model points at numbered lines of the source document and copies
//      text from them; a value that does not appear in the lines it cites is rejected
//      (groundValue), never stored. The model never supplies a value from its own knowledge.
//   2. Provenance. Every value keeps its document (sha256 + the official URL the caller holds),
//      the page and the line ids it was read from.
//   3. Confidence from evidence, not from the model's say-so: a reader assigns a band from what it
//      can check (AI_CONFIDENCE), and the hand check measures each band's accuracy.
//   4. Versioned. Every reading records the model and the prompt version (aiReaderVersion).
//   5. Bounded spend. Each call's cost is estimated from the price table and the reported token
//      usage; callers keep a ledger (AiSpendLedger) and stop before their budget.
//   6. Checked before publishing. A seeded sample (drawAiCheckSample) is hand-checked; nothing a
//      reader produced is publishable until the check of its band clears the gate
//      (scoreAiCheck, AI_READER_GATE in core/src/ai-reader-check.ts).
//
// No pdf.js, no network and no imports: this module is safe for the api worker and for
// agenda-items.ts to import without a cycle.

// ── Models and prices ──────────────────────────────────────────────────────────────────────

/**
 * Workers AI text models a reader may use, with list prices in USD per million tokens
 * (developers.cloudflare.com/workers-ai/platform/pricing, read 2026-12-06). Only Workers AI:
 * no Anthropic API calls from readers (principal's ruling 2026-12-06). A model not listed here
 * cannot be run, so every call has a known price.
 */
export const AI_READER_MODELS = {
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": {
    inputUsdPerM: 0.293,
    outputUsdPerM: 2.253,
    contextTokens: 24_000,
  },
} as const;

export type AiReaderModel = keyof typeof AI_READER_MODELS;

export function isAiReaderModel(v: unknown): v is AiReaderModel {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(AI_READER_MODELS, v);
}

export interface AiUsage {
  prompt_tokens: number;
  completion_tokens: number;
}

/** Estimated cost of one call (USD) from the model's list price and the reported usage. */
export function aiCostUsd(model: AiReaderModel, usage: AiUsage): number {
  const p = AI_READER_MODELS[model];
  return (usage.prompt_tokens * p.inputUsdPerM + usage.completion_tokens * p.outputUsdPerM) / 1e6;
}

/** The most one call can cost: a full context in, maxOutputTokens out (USD). */
export function aiMaxCallUsd(model: AiReaderModel, maxOutputTokens: number): number {
  return aiCostUsd(model, {
    prompt_tokens: AI_READER_MODELS[model].contextTokens,
    completion_tokens: maxOutputTokens,
  });
}

/**
 * A running total of a job's AI spend. Before each call a job reserves the call's worst case
 * (`reserve`, false = stop: the budget could be crossed); after it, `settle` swaps the reservation
 * for the real cost (or keeps the worst case when the call failed and its cost is unknown).
 * Reserving first keeps concurrent calls inside the budget too.
 */
export class AiSpendLedger {
  spentUsd = 0;
  reservedUsd = 0;
  calls = 0;
  constructor(readonly budgetUsd: number) {
    if (!(budgetUsd >= 0) || !Number.isFinite(budgetUsd)) {
      throw new RangeError("budgetUsd must be a finite number ≥ 0");
    }
  }
  reserve(worstCaseUsd: number): boolean {
    if (!(worstCaseUsd >= 0) || !Number.isFinite(worstCaseUsd)) {
      throw new RangeError("worst case must be ≥ 0");
    }
    if (this.spentUsd + this.reservedUsd + worstCaseUsd > this.budgetUsd) return false;
    this.reservedUsd += worstCaseUsd;
    return true;
  }
  /** Ends a reservation: `actualUsd` spent (the worst case when unknown), 0 when never billed. */
  settle(reservedUsd: number, actualUsd: number): void {
    // Released first: a bad cost must not hold the reservation for the rest of the run.
    this.reservedUsd = Math.max(0, this.reservedUsd - reservedUsd);
    if (!(actualUsd >= 0) || !Number.isFinite(actualUsd)) {
      this.spentUsd += reservedUsd; // unknown cost: count the worst case
      this.calls++;
      throw new RangeError("cost must be ≥ 0");
    }
    this.spentUsd += actualUsd;
    this.calls++;
  }
}

// ── Versions ────────────────────────────────────────────────────────────────────────────────

/** What a reading records about the reader that made it. */
export interface AiReaderSpec {
  /** The reader's name ("agenda-items"). */
  reader: string;
  /** The prompt's version: bump it whenever the prompt, the schema or the checks change. */
  promptVersion: string;
  model: AiReaderModel;
}

/** "ai:<reader>/<promptVersion>@<model>", stored with every reading (≤ 100 chars). */
export function aiReaderVersion(spec: AiReaderSpec): string {
  const v = `ai:${spec.reader}/${spec.promptVersion}@${spec.model}`;
  if (v.length > 100) throw new RangeError("reader version over 100 characters");
  return v;
}

/** True for a parser/version string written by aiReaderVersion. */
export function isAiReaderVersion(v: string): boolean {
  return v.startsWith("ai:");
}

// ── Source lines ────────────────────────────────────────────────────────────────────────────

/** One line of the source document as the model sees it: `id` is what the model cites. */
export interface AiSourceLine {
  id: number;
  page: number;
  text: string;
}

/**
 * Largest source text one call sends (characters): at ~3 characters a token for agenda text (many
 * numbers and short words), ~13k tokens, leaving room in a 24k context for the prompt and answer.
 */
export const AI_MAX_SOURCE_CHARS = 40_000;
/** Longest single line sent (characters); longer lines are cut, which a citation then can't use. */
export const AI_MAX_LINE_CHARS = 500;
/** Most lines one call sends; a route refuses more, so fitting stops here too. */
export const AI_MAX_SOURCE_LINES = 2_000;

/**
 * Lines (in document order) numbered from 0 and cut to fit maxChars and AI_MAX_SOURCE_LINES:
 * whole pages only, so the
 * model never sees half a page. Returns the lines kept and the number of pages left out.
 */
export function fitSourceLines(
  lines: readonly { page: number; text: string }[],
  maxChars = AI_MAX_SOURCE_CHARS,
): { lines: AiSourceLine[]; pagesLeftOut: number } {
  const byPage = new Map<number, string[]>();
  for (const l of lines) {
    const t = l.text.replace(/\s+/g, " ").trim().slice(0, AI_MAX_LINE_CHARS);
    if (t === "") continue;
    const p = byPage.get(l.page) ?? [];
    p.push(t);
    byPage.set(l.page, p);
  }
  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const out: AiSourceLine[] = [];
  let used = 0;
  let kept = 0;
  for (const page of pages) {
    const texts = byPage.get(page)!;
    // Each line costs its text plus the "[id|p] " prefix and a newline.
    const cost = texts.reduce((s, t) => s + t.length + 12, 0);
    if (used + cost > maxChars || out.length + texts.length > AI_MAX_SOURCE_LINES) break;
    for (const text of texts) out.push({ id: out.length, page, text });
    used += cost;
    kept++;
  }
  return { lines: out, pagesLeftOut: pages.length - kept };
}

/** The lines as the prompt shows them: "[12|p2] text", one per line. */
export function formatSourceLines(lines: readonly AiSourceLine[]): string {
  return lines.map((l) => `[${l.id}|p${l.page}] ${l.text}`).join("\n");
}

// ── Grounding: the never-invent check ──────────────────────────────────────────────────────

/**
 * Text compared for grounding: Unicode-normalised, curly quotes and dashes folded to ASCII,
 * whitespace collapsed. Case and every letter and digit are kept: a value differing in any word
 * is not grounded.
 */
export function groundingText(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

/** Where a grounded value was read. */
export interface AiProvenance {
  page: number;
  lines: number[];
  /** The cited lines' text joined, as compared (groundingText: NFKC, quotes and dashes folded). */
  quote: string;
  /** The quote's text before the value (a marker, for an agenda item). */
  before: string;
  /** The quote's text after the value. */
  after: string;
}

const WORD = /[\p{L}\p{N}]/u;

/**
 * Checks that `value` appears verbatim (after groundingText) in the cited lines, read in order
 * and joined with spaces, and returns where; null rejects it (never repaired). A match must
 *
 * - sit on word boundaries: "approve" is not grounded by "Disapprove", nor "ve bud" by "Approve
 *   budget" (a cut word can turn a value into another);
 * - end on the last cited line, and start on the first — or, when `accept` is given, have
 *   `accept(before, after)` approve the quote's text around it instead: a reader ties the value to
 *   its surroundings (an agenda title must follow its own marker and nothing else, which may sit
 *   alone on the line above). A citation names exactly the lines read.
 *
 * The cited lines must exist and be consecutive (a value may run from the end of one page onto
 * the next; its page is the first line's).
 */
export function groundValue(
  lines: readonly AiSourceLine[],
  cited: readonly number[],
  value: string,
  accept?: (before: string, after: string) => boolean,
): AiProvenance | null {
  const v = groundingText(value);
  if (v === "" || cited.length === 0 || cited.length > 40) return null;
  const ids = [...new Set(cited)].sort((a, b) => a - b);
  for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i - 1]! + 1) return null;
  const picked: AiSourceLine[] = [];
  for (const id of ids) {
    const l = Number.isInteger(id) ? lines[id] : undefined;
    if (!l || l.id !== id) return null;
    picked.push(l);
  }
  const texts = picked.map((l) => groundingText(l.text));
  const quote = texts.join(" ");
  const firstEnd = texts[0]!.length;
  const lastStart = quote.length - texts[texts.length - 1]!.length;
  for (let at = quote.indexOf(v); at >= 0; at = quote.indexOf(v, at + 1)) {
    const end = at + v.length;
    const boundedLeft = at === 0 || !WORD.test(quote[at - 1]!) || !WORD.test(v[0]!);
    const boundedRight =
      end === quote.length || !WORD.test(quote[end]!) || !WORD.test(v[v.length - 1]!);
    if (!boundedLeft || !boundedRight) continue;
    if (end <= lastStart) continue;
    const before = quote.slice(0, at);
    if (accept ? !accept(before, quote.slice(end)) : at >= firstEnd) continue;
    return { page: picked[0]!.page, lines: ids, quote, before, after: quote.slice(end) };
  }
  return null;
}

// ── Confidence ──────────────────────────────────────────────────────────────────────────────

/**
 * Confidence bands. A reader never takes the model's own confidence: it assigns a band from
 * evidence it can check, and the hand check reports accuracy per band (the number published
 * with a band is the measured one, not this prior).
 *
 * - `agreed`: grounded, and an independent rule-based reader of the same document read the same
 *   value. Two readers that fail differently agreeing.
 * - `grounded`: grounded verbatim in the cited lines; no second reader agrees (or none exists).
 */
export const AI_CONFIDENCE = { agreed: 0.9, grounded: 0.7 } as const;
export type AiEvidence = keyof typeof AI_CONFIDENCE;

export function isAiEvidence(v: unknown): v is AiEvidence {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(AI_CONFIDENCE, v);
}

// ── Calling the model ───────────────────────────────────────────────────────────────────────

/** The part of the Workers AI binding a reader uses (env.AI in the api worker). */
export interface AiTextRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export class AiReaderError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 | 502 | 503,
    /** What the failed call cost, when the model was called (a ledger charges it). */
    readonly costUsd: number | null = null,
  ) {
    super(message);
    this.name = "AiReaderError";
  }
}

export interface AiJsonResult {
  /** The parsed JSON object the model returned (unchecked: the reader validates it). */
  json: unknown;
  usage: AiUsage;
  costUsd: number;
}

/**
 * The JSON object in a model's text answer: the whole answer, or the outermost {...} in it (a
 * model may wrap it in a code fence or a sentence). Null when there is none.
 */
export function extractJsonObject(text: string): unknown {
  const t = text.trim();
  for (const candidate of [t, t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)]) {
    if (!candidate.startsWith("{")) continue;
    try {
      const v: unknown = JSON.parse(candidate);
      if (typeof v === "object" && v !== null && !Array.isArray(v)) return v;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/**
 * One call that answers JSON. The schema is written into the system prompt and the answer parsed
 * from the model's text: Workers AI's `response_format: json_schema` made llama-3.3 answer
 * `{"items": []}` for every agenda (sample of 132, 2026-12-06), so it is not used. temperature 0
 * so a re-run of the same version reads the same way as far as the model allows. Usage the model
 * does not report is estimated high (the whole context in, max_tokens out) so a ledger never
 * under-counts; an error after the model ran carries the call's cost.
 */
export async function runAiJson(
  ai: AiTextRunner,
  model: AiReaderModel,
  system: string,
  user: string,
  schema: Record<string, unknown>,
  maxOutputTokens: number,
): Promise<AiJsonResult> {
  let out: unknown;
  try {
    out = await ai.run(model, {
      messages: [
        { role: "system", content: withSchema(system, schema) },
        { role: "user", content: user },
      ],
      max_tokens: maxOutputTokens,
      temperature: 0,
    });
  } catch (err) {
    throw new AiReaderError(
      `model call failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300),
      502,
    );
  }
  const o = (out ?? {}) as { response?: unknown; usage?: Partial<AiUsage> };
  const reported = o.usage;
  const usage: AiUsage =
    reported &&
    Number.isFinite(reported.prompt_tokens) &&
    Number.isFinite(reported.completion_tokens)
      ? {
          prompt_tokens: Number(reported.prompt_tokens),
          completion_tokens: Number(reported.completion_tokens),
        }
      : {
          prompt_tokens: AI_READER_MODELS[model].contextTokens,
          completion_tokens: maxOutputTokens,
        };
  const costUsd = aiCostUsd(model, usage);
  const json: unknown =
    typeof o.response === "string"
      ? extractJsonObject(o.response)
      : typeof o.response === "object" && o.response !== null && !Array.isArray(o.response)
        ? o.response
        : null;
  if (json === null) throw new AiReaderError("model answer holds no JSON object", 502, costUsd);
  return { json, usage, costUsd };
}

/** The system prompt with the answer's JSON schema appended. */
export function withSchema(system: string, schema: Record<string, unknown>): string {
  return `${system}

Answer with one JSON object and nothing else, matching this JSON schema:
${JSON.stringify(schema)}`;
}
