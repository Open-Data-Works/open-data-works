// Parser replay (efficiency ratchet, tasks/odw-v-legistar-headings-2): measure a parser change on
// stored agenda answers before deploy, as counts. scripts/agenda-items-replay.mjs reads the stored
// answers back through GET /admin/agenda-items/snapshot/:id and runs two builds of the parser on
// each; this module compares the two readings. Counts and ids only: item text never leaves the
// working folder.

import type { ParsedAgenda, ParsedAgendaItem } from "./agenda-items.js";

/** The fields a parser change can move, in the order the replay reports them. */
export const REPLAY_FIELDS = [
  "itemNumber",
  "sequence",
  "section",
  "title",
  "outcome",
  "matterId",
  "action",
  "attachments",
] as const;
export type ReplayField = (typeof REPLAY_FIELDS)[number];

/** One answer's comparison: rows only one reading lists, and rows whose fields moved. */
export interface ReplayDiff {
  /** Listed by the old reading, not the new (the reshape would supersede them). */
  dropped: string[];
  /** Listed by the new reading only. */
  added: string[];
  /** vendorItemId → the fields that differ. */
  changed: Map<string, ReplayField[]>;
}

function fieldValue(item: ParsedAgendaItem, f: ReplayField): string {
  if (f === "attachments")
    return item.attachments
      .map((a) => a.vendorAttachmentId)
      .sort()
      .join(",");
  const v = item[f];
  return v === null ? "\u0000" : String(v);
}

/** Compares two readings of one stored answer by vendor item id. */
export function diffParsedAgendas(before: ParsedAgenda, after: ParsedAgenda): ReplayDiff {
  const a = new Map(before.items.map((i) => [i.vendorItemId, i]));
  const b = new Map(after.items.map((i) => [i.vendorItemId, i]));
  const changed = new Map<string, ReplayField[]>();
  for (const [id, x] of a) {
    const y = b.get(id);
    if (!y) continue;
    const fields = REPLAY_FIELDS.filter((f) => fieldValue(x, f) !== fieldValue(y, f));
    if (fields.length > 0) changed.set(id, fields);
  }
  return {
    dropped: [...a.keys()].filter((id) => !b.has(id)),
    added: [...b.keys()].filter((id) => !a.has(id)),
    changed,
  };
}

/** How a changed row's section moved: it had one and has none, has another, or had none. */
export type ReplaySectionKind = "lost" | "moved" | "gained";

/** The changed rows whose section differs, by kind (what the reshape gate judges). */
export function sectionChangesOf(
  before: ParsedAgenda,
  after: ParsedAgenda,
): {
  vendorItemId: string;
  kind: ReplaySectionKind;
  before: string | null;
  after: string | null;
}[] {
  const b = new Map(after.items.map((i) => [i.vendorItemId, i.section]));
  return before.items.flatMap((i) => {
    const now = b.get(i.vendorItemId);
    if (now === undefined || now === i.section) return [];
    const kind = now === null ? "lost" : i.section === null ? "gained" : "moved";
    return [{ vendorItemId: i.vendorItemId, kind, before: i.section, after: now }];
  });
}

/** The replay's totals over many answers. */
export interface ReplayTally {
  answers: number;
  /** Answers the old reading could not parse (counted, not compared). */
  unreadable: number;
  /** Answers the old reading parsed and the new one could not: a regression, never noise. */
  newFailed: number;
  /** Answers with any dropped, added or changed row. */
  meetingsChanged: number;
  rowsDropped: number;
  rowsAdded: number;
  /** Rows with at least one changed field. */
  rowsChanged: number;
  /** Rows per changed field (a row can count under several). */
  byField: Record<ReplayField, number>;
  /** Changed, dropped and added rows per group (the platform's tenant), most first. */
  byGroup: { group: string; meetings: number; rows: number; dropped: number; added: number }[];
}

/** Adds up the diffs; `group` names each answer's tenant (or any grouping). */
export function tallyReplay(
  diffs: { group: string; diff: ReplayDiff | "unreadable" | "new_failed" }[],
): ReplayTally {
  const byField = Object.fromEntries(REPLAY_FIELDS.map((f) => [f, 0])) as Record<
    ReplayField,
    number
  >;
  const groups = new Map<
    string,
    { group: string; meetings: number; rows: number; dropped: number; added: number }
  >();
  let unreadable = 0;
  let newFailed = 0;
  let meetingsChanged = 0;
  let rowsDropped = 0;
  let rowsAdded = 0;
  let rowsChanged = 0;
  for (const { group, diff } of diffs) {
    if (diff === "unreadable") {
      unreadable++;
      continue;
    }
    if (diff === "new_failed") {
      newFailed++;
      continue;
    }
    const moved = diff.changed.size + diff.dropped.length + diff.added.length;
    if (moved === 0) continue;
    meetingsChanged++;
    rowsDropped += diff.dropped.length;
    rowsAdded += diff.added.length;
    rowsChanged += diff.changed.size;
    for (const fields of diff.changed.values()) for (const f of fields) byField[f]++;
    const g = groups.get(group) ?? { group, meetings: 0, rows: 0, dropped: 0, added: 0 };
    g.meetings++;
    g.rows += diff.changed.size;
    g.dropped += diff.dropped.length;
    g.added += diff.added.length;
    groups.set(group, g);
  }
  return {
    answers: diffs.length,
    unreadable,
    newFailed,
    meetingsChanged,
    rowsDropped,
    rowsAdded,
    rowsChanged,
    byField,
    byGroup: [...groups.values()].sort(
      (x, y) =>
        y.rows + y.dropped + y.added - (x.rows + x.dropped + x.added) ||
        x.group.localeCompare(y.group),
    ),
  };
}
