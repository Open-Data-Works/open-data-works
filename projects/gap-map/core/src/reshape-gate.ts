// The gate before a reshape is applied (chief, 2026-12-21; the Legistar reshape after #56 took a
// correct section off 47 Fontana CA rows that the dry run's totals did not show). A dry run lists
// every row that would lose its section and counts lost and moved sections per tenant; a seeded
// sample of the losses is read against the source, and scripts/agenda-items-reshape.mjs applies
// only when at least RESHAPE_GATE.minRight of them are right. Pure functions; the gate file holds
// section text, so it stays out of git.
import { seededShuffle } from "./directory-benchmark.js";

export const RESHAPE_GATE = {
  /** Lost-section rows to read (all of them when there are fewer). */
  sample: 30,
  /** Share of the judged losses that must be right. */
  minRight: 0.95,
} as const;

/** One row that has a section today and would have none. */
export interface LostSection {
  meetingId: number;
  vendorItemId: string;
  /** The stored answer to read the row in: GET /admin/agenda-items/snapshot/:id. */
  snapshotId: number;
  tenant: string;
  before: string;
}

/** Sections a reshape moves in one tenant. */
export interface SectionMoves {
  tenant: string;
  /** Had a section, would have none. */
  lost: number;
  /** Had a section, would have another. */
  moved: number;
  /** Had none, would have one. */
  gained: number;
  /** Had a section and would no longer be an item (never with keepDropped). */
  dropped: number;
}

/** "right": the section it loses was not the item's. "wrong": it was, or it still covers the item. */
export const LOSS_VERDICTS = ["right", "wrong"] as const;
export type LossVerdict = (typeof LOSS_VERDICTS)[number];

export interface ReshapeGate {
  platform: string;
  keepDropped: boolean;
  /** The dry run read every meeting, from the first to the last. */
  complete: boolean;
  seed: number;
  /** What the dry run would change, per tenant: an apply may not change more. */
  moves: SectionMoves[];
  /** Every row the dry run would leave without a section, as lossKey. */
  lost: string[];
  sample: (LostSection & { n: number; verdict: LossVerdict | null })[];
}

export function lossKey(x: { meetingId: number; vendorItemId: string }): string {
  return `${x.meetingId}|${x.vendorItemId}`;
}

/** Adds pages' per-tenant counts up, most losses first. */
export function mergeSectionMoves(pages: readonly (readonly SectionMoves[])[]): SectionMoves[] {
  const by = new Map<string, SectionMoves>();
  for (const m of pages.flat()) {
    const t = by.get(m.tenant) ?? { tenant: m.tenant, lost: 0, moved: 0, gained: 0, dropped: 0 };
    t.lost += m.lost;
    t.moved += m.moved;
    t.gained += m.gained;
    t.dropped += m.dropped;
    by.set(m.tenant, t);
  }
  return [...by.values()].sort(
    (a, b) => b.lost - a.lost || b.moved - a.moved || (a.tenant < b.tenant ? -1 : 1),
  );
}

/** The gate file of a dry run: a seeded sample of its losses, verdicts still to fill in. */
export function reshapeGateOf(input: {
  platform: string;
  keepDropped: boolean;
  complete: boolean;
  seed: number;
  moves: readonly SectionMoves[];
  lost: readonly LostSection[];
}): ReshapeGate {
  const sorted = input.lost
    .slice()
    .sort((a, b) => a.meetingId - b.meetingId || (a.vendorItemId < b.vendorItemId ? -1 : 1));
  return {
    platform: input.platform,
    keepDropped: input.keepDropped,
    complete: input.complete,
    seed: input.seed,
    moves: mergeSectionMoves([input.moves]),
    lost: sorted.map(lossKey),
    sample: seededShuffle(sorted, input.seed)
      .slice(0, RESHAPE_GATE.sample)
      .map((x, i) => ({ n: i + 1, ...x, verdict: null })),
  };
}

/** Why a gate file does not allow this apply; null when it does. */
export function reshapeGateProblem(
  gate: unknown,
  run: { platform: string; keepDropped: boolean },
): string | null {
  const g = gate as Partial<ReshapeGate> | null;
  if (!g || !Array.isArray(g.lost) || !Array.isArray(g.sample) || !Array.isArray(g.moves))
    return "not a gate file";
  if (g.platform !== run.platform) return `the gate is for ${g.platform}, not ${run.platform}`;
  if (g.keepDropped !== run.keepDropped)
    return "the gate's dry run and this apply differ in --keep-dropped";
  if (g.complete !== true) return "the gate's dry run did not read every meeting";
  const need = Math.min(RESHAPE_GATE.sample, g.lost.length);
  const lost = new Set(g.lost);
  if (new Set(g.sample.map(lossKey)).size !== need || !g.sample.every((x) => lost.has(lossKey(x))))
    return `the sample must hold ${need} different rows of the dry run's losses`;
  const unread = g.sample.filter((x) => !(LOSS_VERDICTS as readonly unknown[]).includes(x.verdict));
  if (unread.length > 0) return `${unread.length} sampled losses have no verdict`;
  const right = g.sample.filter((x) => x.verdict === "right").length;
  if (right < need * RESHAPE_GATE.minRight)
    return `${right} of ${need} sampled losses are right; ${RESHAPE_GATE.minRight * 100}% are needed`;
  return null;
}

/** Rows a page would leave without a section that the gate's dry run did not list. */
export function lossesOutsideGate(
  gate: Pick<ReshapeGate, "lost">,
  lost: readonly LostSection[],
): LostSection[] {
  const known = new Set(gate.lost);
  return lost.filter((x) => !known.has(lossKey(x)));
}

/**
 * Tenants where an apply so far changes more sections than the gate's dry run did: the parser or
 * the stored rows are no longer the ones that were judged.
 */
export function movesBeyondGate(
  gate: Pick<ReshapeGate, "moves">,
  soFar: readonly SectionMoves[],
): string[] {
  const of = new Map(gate.moves.map((m) => [m.tenant, m]));
  return soFar
    .filter((m) => {
      const g = of.get(m.tenant);
      return (["lost", "moved", "gained", "dropped"] as const).some((k) => m[k] > (g?.[k] ?? 0));
    })
    .map((m) => m.tenant);
}
