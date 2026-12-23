// The novelty rule for the daily fact video (task odw-fact-video-variety, principal 2026-12-05:
// "NYC permits, then Houston" got repetitive). Pure: given the candidates and the videos already
// made (the review page's queue, oldest first), picks the day's facts so that
//   - no fact kind repeats within NOVELTY_RULES.kindCooldownDays, nor the same place;
//   - no fact family (data-wonder.ts: table, field and shape; all odd agenda items are one
//     family) repeats within NOVELTY_RULES.familyCooldownDays (task odw-data-wonder-index);
//   - no fact shares its table, its state or its shape with the video right before it;
//   - big cities (BIG_CITY_POPULATION and up) fill at most 1 of any 5 videos in a row;
// and among the facts that pass, the most surprising and specific comes first.
import { FACT_KIND_FAMILY } from "./data-wonder.js";
import { BIG_CITY_POPULATION, KIND_PROFILES, isFactKind, type Fact } from "./fact-finder.js";

export const NOVELTY_RULES = {
  kindCooldownDays: 7,
  familyCooldownDays: 7,
  placeCooldownDays: 7,
  bigCityWindow: 5,
  bigCityMax: 1,
} as const;

/** Why a candidate may not come next; registry for tests and the run's report. */
export const NOVELTY_BLOCKS = [
  "used", // already on the page (or skipped there)
  "held", // needs an explanation first (Fact.hold): rendered only when named with --only
  "kind_recent", // same kind within kindCooldownDays
  "family_recent", // same fact family (FACT_KIND_FAMILY) within familyCooldownDays
  "place_recent", // same place within placeCooldownDays
  "same_table", // same table as the previous video
  "same_state", // same state as the previous video
  "same_shape", // same shape as the previous video
  "big_city_quota", // a fifth-window big city already used
] as const;
export type NoveltyBlock = (typeof NOVELTY_BLOCKS)[number];

/** What the rule reads from a fact. Facts saved before these fields existed fall back by kind. */
export type NoveltyFact = Pick<Fact, "id" | "kind" | "state" | "subject"> &
  Partial<
    Pick<Fact, "shape" | "table" | "population" | "surprise" | "specificity" | "place_ids" | "hold">
  >;
export interface NoveltyHistoryEntry {
  fact: NoveltyFact;
  added: string; // YYYY-MM-DD
}

/**
 * The v1 kinds (ranking leaders) always named a big place; their saved facts carry no
 * population, so they count as big cities.
 */
const V1_RANKING_KINDS = new Set([
  "finance_debt_per_resident",
  "employment_per_resident",
  "permits_most_homes",
]);

export interface NoveltyProfile {
  shape: string;
  table: string;
  state: string | null;
  place: string;
  placeIds: string[];
  bigCity: boolean;
  score: number;
}

export function noveltyProfile(f: NoveltyFact): NoveltyProfile {
  const base = isFactKind(f.kind) ? KIND_PROFILES[f.kind] : undefined;
  const population =
    f.population !== undefined
      ? f.population
      : V1_RANKING_KINDS.has(f.kind)
        ? BIG_CITY_POPULATION
        : null;
  return {
    shape: f.shape ?? base?.shape ?? "ranking",
    table: f.table ?? base?.table ?? f.kind,
    state: f.state ?? null,
    place: `${f.subject}|${f.state ?? ""}`.toLowerCase(),
    placeIds: f.place_ids ?? [],
    bigCity: population !== null && population >= BIG_CITY_POPULATION,
    score: (f.surprise ?? base?.surprise ?? 0.3) * (f.specificity ?? base?.specificity ?? 0.5),
  };
}

/** The data-wonder family of a kind; null for a kind no longer in FACT_KINDS (old history). */
export function familyOf(kind: string): string | null {
  return isFactKind(kind) ? FACT_KIND_FAMILY[kind] : null;
}

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / DAY_MS);

/** Why `candidate` may not be the next video after `history` on `today`, or null when it may. */
export function noveltyBlock(
  candidate: NoveltyFact,
  history: readonly NoveltyHistoryEntry[],
  today: string,
  used: ReadonlySet<string> = new Set(),
): NoveltyBlock | null {
  if (used.has(candidate.id) || history.some((h) => h.fact.id === candidate.id)) return "used";
  if (candidate.hold) return "held";
  const c = noveltyProfile(candidate);
  const recent = (days: number) => history.filter((h) => daysBetween(h.added, today) < days);
  if (recent(NOVELTY_RULES.kindCooldownDays).some((h) => h.fact.kind === candidate.kind)) {
    return "kind_recent";
  }
  const family = familyOf(candidate.kind);
  if (
    family !== null &&
    recent(NOVELTY_RULES.familyCooldownDays).some((h) => familyOf(h.fact.kind) === family)
  ) {
    return "family_recent";
  }
  // The same place by name, or by government id (a town in a contrast and then as an outlier).
  const samePlace = (h: NoveltyHistoryEntry) => {
    const p = noveltyProfile(h.fact);
    return p.place === c.place || p.placeIds.some((id) => c.placeIds.includes(id));
  };
  if (recent(NOVELTY_RULES.placeCooldownDays).some(samePlace)) {
    return "place_recent";
  }
  const last = history[history.length - 1];
  if (last) {
    const p = noveltyProfile(last.fact);
    if (p.table === c.table) return "same_table";
    if (c.state !== null && p.state === c.state) return "same_state";
    if (p.shape === c.shape) return "same_shape";
  }
  if (c.bigCity) {
    const window = history.slice(-(NOVELTY_RULES.bigCityWindow - 1));
    const big = window.filter((h) => noveltyProfile(h.fact).bigCity).length;
    if (big + 1 > NOVELTY_RULES.bigCityMax) return "big_city_quota";
  }
  return null;
}

/**
 * Up to `n` facts for `today`, each passing noveltyBlock against the history plus the facts
 * already picked today; the highest surprise x specificity first (ties keep candidate order).
 * Returns fewer than `n` when nothing else passes: never relaxes a rule.
 */
export function pickNovelFacts<T extends NoveltyFact>(
  candidates: readonly T[],
  history: readonly NoveltyHistoryEntry[],
  n: number,
  today: string,
  used: ReadonlySet<string> = new Set(),
): T[] {
  const ranked = candidates
    .map((f, i) => ({ f, i, score: noveltyProfile(f).score }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.f);
  const hist = [...history];
  const out: T[] = [];
  while (out.length < n) {
    const next = ranked.find(
      (f) => !out.includes(f) && noveltyBlock(f, hist, today, used) === null,
    );
    if (!next) break;
    out.push(next);
    hist.push({ fact: next, added: today });
  }
  return out;
}
