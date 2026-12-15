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
import { nameKeys, screenTitle } from "./name-screen.js";
import { wilson } from "./trust.js";

/** The name-screen reader: bump promptVersion with any prompt, schema or check change. */
export const NAME_SCREEN_AI_READER: AiReaderSpec = {
  reader: "name-screen",
  promptVersion: "2026-12-15.2",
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

/** Why a grounded name was cut: it is a public figure, not a private individual. */
export type NameScreenAiCutReason = "roster" | "role";

/** A grounded name left unflagged because it is on the government's roster or in a role phrase. */
export interface NameScreenAiCut {
  index: number;
  name: string;
  why: NameScreenAiCutReason;
}

export interface NameScreenAiReading {
  reader: string;
  /** Names kept as private individuals (after the roster and role cut). */
  flags: NameScreenAiFlag[];
  /** Grounded names the cut removed: counted and returned, never masked. */
  cut: NameScreenAiCut[];
  rejected: Partial<Record<NameScreenAiRejection, number>>;
  /** Titles the rule screen flagged (the independent reader the bands compare against). */
  ruleFlagged: number;
  usage: AiUsage;
  costUsd: number;
}

/**
 * Validate POST /admin/ai-read/name-screen: { titles: string[], government_ids?: string[] }.
 * `government_ids[i]` is title i's government (its roster is looked up for the cut).
 */
export function parseNameScreenAiRequest(body: unknown): {
  titles: string[];
  governmentIds?: string[];
} {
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
  const ids = b.government_ids;
  if (ids === undefined) return { titles };
  if (
    !Array.isArray(ids) ||
    ids.length !== titles.length ||
    ids.some((g: unknown) => typeof g !== "string" || g === "" || g.length > 64)
  ) {
    throw new AiReaderError("government_ids must be one non-empty string per title", 400);
  }
  return { titles, governmentIds: ids as string[] };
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

/**
 * A role phrase that ends right before a name: "Mayor X", "Council Member X", "City Manager X",
 * "Director X", "staff report by X". The pilot's false positives were officials, appointees,
 * presenters and staff, whom a title alone rarely marks; a name inside such a phrase is a public
 * figure. Only the words right before the name count (a comma ends a phrase), so "Appeal of the
 * Zoning Administrator, X" is not cut.
 *
 * Words that name an office only in government (mayor, commissioner, clerk ...) cut anywhere.
 * Words that also name private roles (a bar's manager, an HOA president, an applicant's
 * representative) cut only Capitalized as a title ("Director X", "City Manager X"), never
 * lower-case mid-sentence, so a private person described by a job is still flagged.
 */
const ROLE_GOV =
  String.raw`mayor|pro tem|councilmember|councilman|councilwoman|council member|councilor|` +
  String.raw`alderman|alderwoman|alderperson|commissioner|supervisor|selectman|selectwoman|trustee|` +
  String.raw`board member|committee member|sheriff|clerk|treasurer|judge|senator|governor|assessor|` +
  String.raw`recorder|auditor|coroner|marshal|constable`;
const ROLE_AMBIGUOUS =
  String.raw`Chair|Chairman|Chairwoman|Chairperson|President|Chief|Manager|Administrator|Attorney|` +
  String.raw`Director|Superintendent|Representative|Captain|Lieutenant|Sergeant|Deputy|Officer`;
const AFTER_ROLE = String.raw`\.?[\s:-]*(?:(?:mr|mrs|ms|miss|dr)\.?\s+)?$`;
const ROLE_GOV_RE = new RegExp(String.raw`\b(?:${ROLE_GOV})` + AFTER_ROLE, "i");
const ROLE_TITLE_RE = new RegExp(String.raw`\b(?:${ROLE_AMBIGUOUS})` + AFTER_ROLE, "i");
const ROLE_REPORT_RE = new RegExp(
  String.raw`\bstaff\s+(?:report|presentation|update|recommendation|memo)\s+by` + AFTER_ROLE,
  "i",
);

function roleBefore(before: string): boolean {
  if (ROLE_GOV_RE.test(before) || ROLE_REPORT_RE.test(before)) return true;
  // The ambiguous word must itself start with a capital: re-test the matched word's case.
  const m = ROLE_TITLE_RE.exec(before);
  return m !== null && /^\p{Lu}/u.test(m[0]);
}

/**
 * Is every printed occurrence of the name (on word boundaries) right behind a role phrase? One
 * occurrence outside a role keeps the flag. `title` and `name` are groundingText-folded.
 */
function inRolePhrase(title: string, name: string): boolean {
  const t = title.toLowerCase();
  const n = name.toLowerCase();
  let seen = 0;
  for (let at = t.indexOf(n); at !== -1; at = t.indexOf(n, at + 1)) {
    const prev = at > 0 ? (t[at - 1] ?? "") : "";
    const next = t[at + n.length] ?? "";
    if (/\p{L}/u.test(prev) || /\p{L}/u.test(next)) continue; // inside a longer word
    seen++;
    if (!roleBefore(title.slice(Math.max(0, at - 60), at))) return false;
  }
  return seen > 0;
}

/**
 * The cut: a grounded name stays visible when it matches the government's stored officials roster
 * (`officials[i]` for title i: officialNameKeys of its roster and roll-call names) or sits in a
 * role phrase. Pure; the caller counts `cut` beside the flags. `titles` are the lines flags cite.
 */
export function cutPublicFigureFlags(
  flags: readonly NameScreenAiFlag[],
  titles: readonly string[],
  officials?: ReadonlyArray<ReadonlySet<string> | undefined>,
): { kept: NameScreenAiFlag[]; cut: NameScreenAiCut[] } {
  const kept: NameScreenAiFlag[] = [];
  const cut: NameScreenAiCut[] = [];
  for (const f of flags) {
    // Fold the title and the name alike (curly quotes, dashes) so a PDF's O’Brien still matches.
    const title = groundingText(titles[f.index] ?? "");
    const name = groundingText(f.name);
    const roster = officials?.[f.index];
    const why: NameScreenAiCutReason | null =
      roster && roster.size > 0 && nameKeys(name).some((k) => roster.has(k))
        ? "roster"
        : inRolePhrase(title, name)
          ? "role"
          : null;
    if (why) cut.push({ index: f.index, name: f.name, why });
    else kept.push(f);
  }
  return { kept, cut };
}

/**
 * Read one batch of titles with the model; every name checked against its title, then the roster
 * and role cut applied. `officials[i]` holds title i's government's roster keys.
 */
export async function readTitlesWithAi(
  ai: AiTextRunner,
  titles: readonly string[],
  officials?: ReadonlyArray<ReadonlySet<string> | undefined>,
): Promise<NameScreenAiReading> {
  const lines = titleLines(titles);
  const ruleMasked = new Map<number, string>();
  for (const l of lines) {
    const r = screenTitle(l.text, officials?.[l.id]);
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
  const checked = checkNameScreenAi(res.json, lines, ruleMasked);
  const { kept: flags, cut } = cutPublicFigureFlags(
    checked.flags,
    lines.map((l) => l.text),
    officials,
  );
  const rejected = checked.rejected;
  return {
    reader: aiReaderVersion(NAME_SCREEN_AI_READER),
    flags,
    cut,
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
