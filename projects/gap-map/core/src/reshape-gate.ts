// The gate before a reshape is applied (chief, 2026-12-21; the Legistar reshape after #56 took a
// correct section off 47 Fontana CA rows that the dry run's totals did not show). A dry run lists
// every row whose section it would lose, move or gain, and every row it would drop or list; a
// seeded sample of each kind, spread over the tenants, is read against the source, and a
// reshape writes only with a gate in which every kind is at least RESHAPE_GATE.minRight right.
// The rule is enforced where the write happens: reshapeAgendaItems takes a PassedGate, which only
// passGate makes, and refuses a meeting whose row changes are not the gate's, so no script and no
// direct POST can skip it. What it cannot see is whether the verdicts were really read.
// Pure functions but for storeReshapeGate / loadReshapeGate. The gate holds section text: it
// stays out of git, and is kept in R2 under its own hash.
import { seededShuffle } from "./directory-benchmark.js";
import { sha256Hex } from "./sources.js";

/**
 * The changes a reader judges: a section taken off, replaced, or given to a row that had none; a
 * row "dropped" (no longer an item) or "listed" (an item now, under its new section).
 */
export const SECTION_CHANGES = ["lost", "moved", "gained", "dropped", "listed"] as const;
export type SectionChangeKind = (typeof SECTION_CHANGES)[number];

export const RESHAPE_GATE = {
  /** Rows to read of each kind (all of them when there are fewer). */
  sample: 30,
  /** Share of each kind's judged rows that must be right. */
  minRight: 0.95,
} as const;

/**
 * Why a stored row is no item of its answer any more. None looks at what the title says of a person.
 */
export const DROP_REASONS = {
  heading: "a heading: it has rows under it, or is a section",
  file_label: "a file's label, filed as a row",
  placeholder: "a pointer to the agenda file, a template's heading or a blank row",
  note: "a note or a file under an item, with no number of its own",
  no_number: "a row with neither an outline nor a file number",
  no_name: "a row with no name",
  deleted: "deleted by the clerk in the platform",
  folded_line: "a lettered line no longer read apart from its row",
  not_in_answer: "not in the stored answer, or not listed by this platform's parser",
} as const;
export type DropReason = keyof typeof DROP_REASONS;

/** One row a reshape changes: its section before and after. */
export interface SectionChange {
  kind: SectionChangeKind;
  meetingId: number;
  vendorItemId: string;
  /** The stored answer to read the row in: GET /admin/agenda-items/snapshot/:id. */
  snapshotId: number;
  tenant: string;
  before: string | null;
  after: string | null;
  /** Dropped rows: why the parse does not list the row (DROP_REASONS), and its title. */
  reason?: DropReason;
  title?: string;
}

/** Rows a reshape changes in one tenant, by kind. */
export type SectionMoves = { tenant: string } & Record<SectionChangeKind, number>;

/**
 * "right": the change is right (lost: the old section was not the item's; moved and gained: the
 * new one is; dropped: the row is no item; listed: it is one, and its section is right). "wrong":
 * anything else.
 */
export const GATE_VERDICTS = ["right", "wrong"] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

export interface ReshapeGate {
  platform: string;
  keepDropped: boolean;
  /** The meetings the dry run was limited to; null: none, it read the whole platform. */
  meetingIds: number[] | null;
  /** The dry run read every meeting (of meetingIds), from the first to the last. */
  complete: boolean;
  seed: number;
  /** Every row the dry run would change: an apply may change no other, and none otherwise. */
  rows: SectionChange[];
  sample: (SectionChange & { n: number; verdict: GateVerdict | null })[];
}

/** What a reshape and its gate must share. */
export interface ReshapeRun {
  platform: string;
  keepDropped: boolean;
  /** Only these meetings (reshapeIds); null or absent: every meeting of the platform. */
  meetingIds?: readonly number[] | null | undefined;
}

/** Most meetings a reshape limited to a list takes. */
export const MAX_RESHAPE_IDS = 1000;

/** A list of meeting ids as a run holds it: each once, in order; null when it is not one. */
export function reshapeIds(v: unknown): number[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_RESHAPE_IDS) return null;
  if (!v.every((x) => Number.isSafeInteger(x) && (x as number) > 0)) return null;
  return [...new Set(v as number[])].sort((a, b) => a - b);
}

/** One change, whole: the row, the kind and both sections. */
function changeKey(x: SectionChange): string {
  return JSON.stringify([x.kind, x.meetingId, x.vendorItemId, x.before, x.after]);
}

/** Dropped rows counted by reason. */
export function dropReasonsOf(rows: readonly SectionChange[]): Partial<Record<DropReason, number>> {
  const out: Partial<Record<DropReason, number>> = {};
  for (const r of rows)
    if (r.kind === "dropped") {
      const k = r.reason ?? "not_in_answer";
      out[k] = (out[k] ?? 0) + 1;
    }
  return out;
}

/** Counts changes per tenant, most losses first. */
export function sectionMovesOf(rows: readonly SectionChange[]): SectionMoves[] {
  const by = new Map<string, SectionMoves>();
  for (const r of rows) {
    let t = by.get(r.tenant);
    if (!t) {
      t = { tenant: r.tenant, lost: 0, moved: 0, gained: 0, dropped: 0, listed: 0 };
      by.set(r.tenant, t);
    }
    t[r.kind]++;
  }
  return [...by.values()].sort(
    (a, b) =>
      b.lost - a.lost || b.moved - a.moved || b.gained - a.gained || (a.tenant < b.tenant ? -1 : 1),
  );
}

/** Up to RESHAPE_GATE.sample rows, one tenant after another, so a big tenant cannot fill it. */
function acrossTenants(rows: readonly SectionChange[], seed: number): SectionChange[] {
  const by = new Map<string, SectionChange[]>();
  for (const r of seededShuffle([...rows], seed)) {
    const q = by.get(r.tenant);
    if (q) q.push(r);
    else by.set(r.tenant, [r]);
  }
  const queues = [...by.values()];
  const out: SectionChange[] = [];
  for (let round = 0; out.length < Math.min(RESHAPE_GATE.sample, rows.length); round++)
    for (const q of queues) if (q[round] && out.length < RESHAPE_GATE.sample) out.push(q[round]!);
  return out;
}

/** The gate of a dry run: a seeded sample of each kind, verdicts still to fill in. */
export function reshapeGateOf(input: {
  platform: string;
  keepDropped: boolean;
  meetingIds?: readonly number[] | null | undefined;
  complete: boolean;
  seed: number;
  rows: readonly SectionChange[];
}): ReshapeGate {
  const rows = input.rows
    .slice()
    .sort(
      (a, b) =>
        a.meetingId - b.meetingId ||
        (a.vendorItemId < b.vendorItemId ? -1 : a.vendorItemId > b.vendorItemId ? 1 : 0),
    );
  return {
    platform: input.platform,
    keepDropped: input.keepDropped,
    meetingIds: input.meetingIds ? [...input.meetingIds] : null,
    complete: input.complete,
    seed: input.seed,
    rows,
    sample: SECTION_CHANGES.flatMap((kind) =>
      acrossTenants(
        rows.filter((r) => r.kind === kind),
        input.seed,
      ),
    ).map((x, i) => ({ n: i + 1, ...x, verdict: null })),
  };
}

function isSectionChange(v: unknown): v is SectionChange {
  const x = v as Partial<SectionChange> | null;
  const text = (s: unknown) => s === null || typeof s === "string";
  return (
    typeof x === "object" &&
    x !== null &&
    (SECTION_CHANGES as readonly unknown[]).includes(x.kind) &&
    Number.isInteger(x.meetingId) &&
    typeof x.vendorItemId === "string" &&
    Number.isInteger(x.snapshotId) &&
    typeof x.tenant === "string" &&
    text(x.before) &&
    text(x.after)
  );
}

/** Why a gate does not allow this apply; null when it does. */
export function reshapeGateProblem(gate: unknown, run: ReshapeRun): string | null {
  const g = gate as Partial<ReshapeGate> | null;
  if (
    typeof g !== "object" ||
    g === null ||
    !Array.isArray(g.rows) ||
    !Array.isArray(g.sample) ||
    !Number.isInteger(g.seed) ||
    !g.rows.every(isSectionChange) ||
    !g.sample.every(isSectionChange)
  )
    return "not a gate file";
  if (g.platform !== run.platform) return `the gate is for ${g.platform}, not ${run.platform}`;
  if (g.keepDropped !== run.keepDropped)
    return "the gate's dry run and this apply differ in keep_dropped";
  const ids = g.meetingIds ?? null; // a gate made before a run could be limited has none
  if (ids !== null && JSON.stringify(reshapeIds(ids)) !== JSON.stringify(ids))
    return "the gate's meeting ids are not a list of ids, each once and in order";
  if (JSON.stringify(ids) !== JSON.stringify(run.meetingIds ?? null))
    return "the gate's dry run and this apply are not limited to the same meetings";
  if (ids !== null && !g.rows.every((x) => ids.includes(x.meetingId)))
    return "the gate lists changes in a meeting it is not limited to";
  if (g.complete !== true) return "the gate's dry run did not read every meeting";
  // The sample must be the one the seed draws from the rows, not one picked by hand.
  const drawn = reshapeGateOf(g as ReshapeGate).sample;
  const sample = g.sample;
  if (
    sample.length !== drawn.length ||
    !drawn.every((x, i) => changeKey(x) === changeKey(sample[i]!))
  )
    return `the sample is not the ${drawn.length} rows its seed draws from the dry run's changes`;
  for (const kind of SECTION_CHANGES) {
    const judged = sample.filter((x) => x.kind === kind);
    const unread = judged.filter(
      (x) => !(GATE_VERDICTS as readonly unknown[]).includes(x.verdict),
    ).length;
    if (unread > 0) return `${unread} sampled ${kind} rows have no verdict`;
    const right = judged.filter((x) => x.verdict === "right").length;
    if (right < judged.length * RESHAPE_GATE.minRight)
      return `${right} of ${judged.length} sampled ${kind} rows are right; ${RESHAPE_GATE.minRight * 100}% are needed`;
  }
  return null;
}

/** Changes the gate's dry run did not list as they are: another row, kind or section. */
export function changesOutsideGate(
  gate: Pick<ReshapeGate, "rows">,
  changes: readonly SectionChange[],
): SectionChange[] {
  const known = new Set(gate.rows.map(changeKey));
  return changes.filter((x) => !known.has(changeKey(x)));
}

const passed: unique symbol = Symbol("passed reshape gate");

/** A gate that passed: the only thing reshapeAgendaItems writes with. Made by passGate alone. */
export interface PassedGate {
  readonly [passed]: true;
  /** Its sha256: where it is stored, and what flow_runs records. */
  readonly id: string;
  readonly platform: string;
  readonly keepDropped: boolean;
  /** The only meetings it lets a reshape write; null: any. */
  readonly meetingIds: readonly number[] | null;
  /** The changes it does not cover. */
  readonly outside: (changes: readonly SectionChange[]) => SectionChange[];
}

/** The gate as a PassedGate, or why it does not pass. */
export function passGate(
  id: string,
  gate: unknown,
  run: ReshapeRun,
): PassedGate | { problem: string } {
  const problem = reshapeGateProblem(gate, run);
  if (problem !== null) return { problem };
  const known = new Set((gate as ReshapeGate).rows.map(changeKey));
  return {
    [passed]: true,
    id,
    platform: run.platform,
    keepDropped: run.keepDropped,
    meetingIds: run.meetingIds ?? null,
    outside: (changes) => changes.filter((x) => !known.has(changeKey(x))),
  };
}

export const RESHAPE_GATE_ID_RE = /^[0-9a-f]{64}$/;
const gateObjectKey = (id: string) => `gates/agenda-reshape/${id}.json`;

/** Checks a judged gate and stores it in R2 under its hash; the id is what an apply names. */
export async function storeReshapeGate(
  bucket: R2Bucket,
  gate: unknown,
  run: ReshapeRun,
): Promise<{ id: string } | { problem: string }> {
  const problem = reshapeGateProblem(gate, run);
  if (problem !== null) return { problem };
  const bytes = new TextEncoder().encode(JSON.stringify(gate));
  const id = await sha256Hex(bytes.buffer as ArrayBuffer);
  await bucket.put(gateObjectKey(id), bytes, {
    httpMetadata: { contentType: "application/json" },
  });
  return { id };
}

/** A stored gate, checked again for this run. */
export async function loadReshapeGate(
  bucket: R2Bucket,
  id: string,
  run: ReshapeRun,
): Promise<PassedGate | { problem: string }> {
  const stored = RESHAPE_GATE_ID_RE.test(id) ? await bucket.get(gateObjectKey(id)) : null;
  if (!stored) return { problem: "no such gate is stored" };
  let gate: unknown;
  try {
    gate = JSON.parse(await stored.text());
  } catch {
    return { problem: "not a gate file" };
  }
  return passGate(id, gate, run);
}
