/**
 * The blind check of single records behind a card built by matching names (numbers-check.ts checks
 * the values shown). The draw of values starts from matched governments, so it cannot find a record
 * we gave to none. This one mixes, in one list and without saying so:
 *   changed    every record a new build matches differently from the build before it
 *   unmatched  a seeded sample of records matched to no government: how many we miss
 *   decoy      a seeded sample of matched ones, so the reader cannot tell the groups apart
 * scripts/numbers-check.mjs draw-records and compare-records run it.
 * @module
 */
import { isCheckSeed } from "./check-harness.js";
import type { BundledFiles } from "./profile-section.js";
import { wilson } from "./trust.js";

/** The answer for a record no city, county, town or township holds. */
export const NO_GOVERNMENT = "none";
const UNREADABLE = "unreadable";

export interface RecordOwners {
  /** Record id to Census id, plus how it was matched: a change of either is a changed record. */
  matched: ReadonlyMap<string, { government_id: string; how: string }>;
  /** Records the page lists without a government. */
  unmatched: readonly string[];
}

export interface RecordCheck {
  /** What one record is called in the reader's list. */
  record: string;
  owners(files: BundledFiles): RecordOwners;
  /** Added to the dataset's rules in NUMBER_CHECKS. */
  rules: readonly string[];
}

/** One entry per dataset whose card is built by matching names, by NUMBER_CHECKS id. */
export const RECORD_CHECKS: Readonly<Record<string, RecordCheck>> = {
  sewage: {
    record: "permit",
    owners: ({ wastewater }) => {
      if (!wastewater) throw new Error("sewage: the built file is missing");
      const matched = new Map<string, { government_id: string; how: string }>();
      for (const [government_id, plants] of Object.entries(wastewater.governments))
        for (const p of plants) matched.set(p[0], { government_id, how: String(p[5]) });
      const unmatched = Object.values(wastewater.others).flatMap((list) => list.map((p) => p[0]));
      return { matched, unmatched: [...new Set(unmatched)].filter((id) => !matched.has(id)) };
    },
    rules: [
      'One permit at a time. "answer" is the CENSUS_ID_PID6 of the active county, city, village, borough, town or township that holds the permit under the rules above. It is "none" when the holder is another kind of body, a company or a person, when no such government exists, when the files cannot settle which one it is, or when the site is not a sewage plant.',
      "Never write a private person's name in your answers.",
    ],
  },
};

export const RECORD_GROUPS = ["changed", "unmatched", "decoy"] as const;
export type RecordGroup = (typeof RECORD_GROUPS)[number];
export interface RecordSampleRow {
  n: number;
  id: string;
  group: RecordGroup;
  /** Our answer: a Census id or "none". Never shown to the reader. */
  shown: string;
}

/**
 * FNV-1a of seed and id, then mixed. The harness's keys keep near ids near each other, which is
 * harmless in a sample but would leave traces of the groups in a list's order.
 */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
function seeded(ids: readonly string[], seed: number): string[] {
  const keyed = ids.map((id) => ({ id, k: hash(`${seed} ${id}`) }));
  return keyed.sort((a, b) => a.k - b.k || (a.id < b.id ? -1 : 1)).map((x) => x.id);
}

export function drawRecords(opts: {
  now: RecordOwners;
  /** The build before this one; without it there is no "changed" group. */
  before?: RecordOwners;
  seed: number;
  unmatched: number;
  decoys: number;
}): RecordSampleRow[] {
  const { now, before, seed } = opts;
  if (!isCheckSeed(seed)) throw new Error(`seed must be a positive integer: ${String(seed)}`);
  const owner = (o: RecordOwners, id: string) => {
    const m = o.matched.get(id);
    return m ? `${m.government_id} ${m.how}` : NO_GOVERNMENT;
  };
  const changed = before
    ? [...new Set([...now.matched.keys(), ...before.matched.keys()])].filter(
        (id) => owner(now, id) !== owner(before, id),
      )
    : [];
  const isChanged = new Set(changed);
  const rest = (ids: Iterable<string>) => [...ids].filter((id) => !isChanged.has(id));
  const groups: Record<RecordGroup, string[]> = {
    changed,
    unmatched: seeded(rest(now.unmatched), seed).slice(0, opts.unmatched),
    decoy: seeded(rest(now.matched.keys()), seed).slice(0, opts.decoys),
  };
  const groupOf = new Map(RECORD_GROUPS.flatMap((g) => groups[g].map((id) => [id, g] as const)));
  // Another seed for the order: under the first one, the sampled groups would lead the list.
  return seeded([...groupOf.keys()], seed + 1).map((id, i) => ({
    n: i + 1,
    id,
    group: groupOf.get(id)!,
    shown: now.matched.get(id)?.government_id ?? NO_GOVERNMENT,
  }));
}

export interface RecordCheckRow extends RecordSampleRow {
  read: string;
  verdict: "correct" | "wrong" | "unreadable";
}

const canonical = (v: unknown): string => {
  const s = typeof v === "number" || typeof v === "string" ? String(v).trim().toLowerCase() : "";
  // Census ids have six digits; a reader's tool can drop a leading zero.
  return /^\d{1,5}$/.test(s) ? s.padStart(6, "0") : s;
};

export function compareRecords(
  rows: readonly RecordSampleRow[],
  answers: readonly { n: number; answer: unknown }[],
): RecordCheckRow[] {
  const by = new Map<number, string>();
  for (const a of answers) {
    if (by.has(a.n)) throw new Error(`record ${a.n} is answered twice`);
    by.set(a.n, canonical(a.answer));
  }
  const bad = rows.filter((r) => !/^(?:\d{6}|none|unreadable)$/.test(by.get(r.n) ?? ""));
  if (bad.length)
    throw new Error(
      `no Census id, "none" or "unreadable" for record ${bad.map((r) => r.n).join(", ")}`,
    );
  return rows.map((r) => {
    const read = by.get(r.n)!;
    const verdict = read === UNREADABLE ? "unreadable" : read === r.shown ? "correct" : "wrong";
    return { ...r, read, verdict };
  });
}

export function tallyRecords(rows: readonly RecordCheckRow[]) {
  const of = (group: RecordGroup) => {
    const all = rows.filter((r) => r.group === group);
    const judged = all.filter((r) => r.verdict !== "unreadable");
    const wrong = judged.filter((r) => r.verdict === "wrong").length;
    return { drawn: all.length, judged: judged.length, wrong };
  };
  const groups = { changed: of("changed"), unmatched: of("unmatched"), decoy: of("decoy") };
  const { judged, wrong } = groups.unmatched;
  return {
    groups,
    /** Percent of unmatched records that do belong to a government, with its Wilson interval. */
    missed: judged ? { percent: (100 * wrong) / judged, interval: wilson(wrong, judged)! } : null,
    /** Every changed record and every decoy was read, and read as we show it. */
    holds: [groups.changed, groups.decoy].every((g) => g.wrong === 0 && g.judged === g.drawn),
  };
}
