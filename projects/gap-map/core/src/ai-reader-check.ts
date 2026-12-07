// The AI-reader framework's hand check (.claude/rules/ai-readers.md, rule 6): a seeded sample of
// AI-read values, judged by hand, scored per confidence band against the publish gate. Separate
// from ai-reader.ts so that module imports nothing (agenda-items.ts imports it).
import { AI_CONFIDENCE, type AiEvidence } from "./ai-reader.js";
import { seededShuffle } from "./directory-benchmark.js";
import { wilson } from "./trust.js";

/**
 * The bar a band must clear before its values are publishable: the repo's standing item-accuracy
 * gate (95% on a hand check, Desk ruling odw-agendacenter-gate) over at least 60 judged values
 * (the size of the agenda checks). The Wilson interval is always reported with it.
 */
export const AI_READER_GATE = { minPct: 95, minJudged: 60 } as const;

/** One value drawn for the hand check. */
export interface AiCheckRow<T> {
  /** Position in the sample (1-based), for the judges' sheet. */
  n: number;
  evidence: AiEvidence;
  value: T;
}

/**
 * A seeded simple random sample of `size` values (all bands together, so each band is checked in
 * proportion to how often it occurs). `key` gives each value a stable id: the input is sorted by
 * it first, so the same readings and seed always draw the same sample.
 */
export function drawAiCheckSample<T extends { evidence: AiEvidence }>(
  values: readonly T[],
  size: number,
  seed: number,
  key: (v: T) => string,
): AiCheckRow<T>[] {
  const sorted = values.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return seededShuffle(sorted, seed)
    .slice(0, size)
    .map((value, i) => ({ n: i + 1, evidence: value.evidence, value }));
}

export type AiVerdict = "correct" | "wrong" | "unreadable";

export interface AiBandScore {
  evidence: AiEvidence | "all";
  judged: number;
  correct: number;
  pct: number | null;
  wilson: { low: number; high: number } | null;
  /** The band clears AI_READER_GATE: enough judged values at or over the accuracy bar. */
  passes: boolean;
}

/**
 * Accuracy per band and overall. `unreadable` verdicts (the judge could not open the source) are
 * left out of both numerator and denominator and must be reported alongside.
 */
export function scoreAiCheck(
  verdicts: readonly { evidence: AiEvidence; verdict: AiVerdict }[],
): AiBandScore[] {
  const score = (evidence: AiEvidence | "all"): AiBandScore => {
    const rows = verdicts.filter(
      (v) => v.verdict !== "unreadable" && (evidence === "all" || v.evidence === evidence),
    );
    const correct = rows.filter((v) => v.verdict === "correct").length;
    const w = wilson(correct, rows.length);
    return {
      evidence,
      judged: rows.length,
      correct,
      pct: rows.length ? Math.round((correct / rows.length) * 1000) / 10 : null,
      wilson: w,
      passes:
        rows.length >= AI_READER_GATE.minJudged &&
        correct * 100 >= AI_READER_GATE.minPct * rows.length,
    };
  };
  return [...(Object.keys(AI_CONFIDENCE) as AiEvidence[]).map((e) => score(e)), score("all")];
}
