// Carrying a CivicClerk cross-check verdict over a reshape (chief's ruling 2026-12-24). A verdict
// names the item tree it judged (treeKeySql), and any row a reshape writes makes a new tree, even
// when only the order of the items moved. The cross-check compares numbers, titles and each item's
// own heading with the agenda PDF. When none of those changed, and the raw answer is the one the
// check read, the PDF would be judged the same: the verdict is recorded again for the new tree
// (method "carried"), naming the original check's id and date. Whatever cannot be shown leaves the
// meeting `not_checked`, for scripts/agenda-crosscheck.mjs to read again. A carried verdict is never
// a new check: every page that dates a verdict reads verdictCheckedAtSql.
import {
  AGENDA_CROSSCHECK_FLOW,
  type AgendaCrosscheckVerdict,
  type CrosscheckTree,
  latestVerdictSql,
  normalizeAgendaText,
  ownHeading,
  treeKeySql,
} from "./agenda-crosscheck.js";
import { sha256Hex } from "./sources.js";

/** flow_runs method of a verdict carried over; a check of the PDF is "pdf". */
export const CARRIED_METHOD = "carried";

/**
 * What a reshape does to a changed meeting's verdict. `carried`: it stays valid. The rest leave the
 * meeting `not_checked`: an item listed, dropped, renumbered or retitled; an item under another
 * heading; a check that does not name the raw answer this reshape reads. `none`: the meeting had no
 * verdict for its items and agenda as they were.
 */
export const VERDICT_FATES = ["carried", "items", "heading", "answer", "none"] as const;
export type VerdictFate = (typeof VERDICT_FATES)[number];

/** A verdict that holds for the meeting's items and agenda as they are now. */
export interface CurrentVerdict {
  id: number;
  status: AgendaCrosscheckVerdict;
  ranAt: string;
  detail: Record<string, unknown>;
}

/** What the cross-check reads of an item. */
export interface JudgedItem {
  itemNumber: string | null;
  title: string;
  section: string | null;
}

const treeNames = (tree: CrosscheckTree) =>
  new Set(tree.rows.map((r) => normalizeAgendaText(r.title)));
const own = (x: JudgedItem, names: ReadonlySet<string>) =>
  x.section === null ? null : ownHeading(x.section, names);

/**
 * The fate of a verdict. `pairs` are the meeting's items before and after, one entry an item;
 * `sameItems` is false when the reshape lists or drops one.
 */
export function verdictFate(
  verdict: Pick<CurrentVerdict, "detail"> | null,
  snapshotId: number,
  sameItems: boolean,
  pairs: readonly { before: JudgedItem; after: JudgedItem }[],
  tree: CrosscheckTree | null,
): VerdictFate {
  if (!verdict) return "none";
  if (verdict.detail["treeSnapshotId"] !== snapshotId || !tree) return "answer";
  if (
    !sameItems ||
    pairs.some(
      ({ before, after }) => before.itemNumber !== after.itemNumber || before.title !== after.title,
    )
  )
    return "items";
  // An outer section's name joined in front ("Liquor Licenses: Renewals") is not another heading.
  const names = treeNames(tree);
  return pairs.some(({ before, after }) => own(before, names) !== own(after, names))
    ? "heading"
    : "carried";
}

/** Fingerprint of what the cross-check reads of a meeting's items, whatever their order. */
export function judgedHash(
  items: readonly (JudgedItem & { vendorItemId: string })[],
  tree: CrosscheckTree,
): Promise<string> {
  const names = treeNames(tree);
  const rows = items
    .map((x) => JSON.stringify([x.vendorItemId, x.itemNumber, x.title, own(x, names)]))
    .sort();
  return sha256Hex(new TextEncoder().encode(rows.join("\n")).buffer as ArrayBuffer);
}

/** "<live items>:<items read>" of a treeKeySql key: all but the newest updated_at. */
const treeOf = (key: string) => key.split(":").slice(0, 2).join(":");

/**
 * The meeting's verdict, or null when it has none for its live items and its agenda link. A verdict
 * carried just before a write that then failed names a tree that was never (wholly) written: it
 * holds when the items stored now are, by their fingerprint, the ones the check judged.
 */
export async function currentVerdict(
  db: D1Database,
  meetingId: number,
  live: readonly (JudgedItem & { vendorItemId: string })[],
  tree: CrosscheckTree | null,
): Promise<CurrentVerdict | null> {
  const r = await db
    .prepare(
      `SELECT f.id, f.status, f.ran_at, f.detail, ${treeKeySql("?1")} k
       FROM flow_runs f JOIN meetings m ON m.id = ?1
       WHERE f.id = ${latestVerdictSql("?1")}
         AND json_extract(f.detail, '$.url') = m.agenda_url`,
    )
    .bind(meetingId)
    .first<{
      id: number;
      status: AgendaCrosscheckVerdict;
      ran_at: string;
      detail: string;
      k: string;
    }>();
  if (!r) return null;
  const detail = JSON.parse(r.detail) as Record<string, unknown>;
  const key = String(detail["treeKey"]);
  if (key !== r.k) {
    const judged = detail["judged"];
    if (typeof judged !== "string" || !tree || treeOf(key) !== treeOf(r.k)) return null;
    if (judged !== (await judgedHash(live, tree))) return null;
  }
  return { id: r.id, status: r.status, ranAt: r.ran_at, detail };
}

/**
 * Records `verdict` for the tree a reshape is about to write: the same items, their newest
 * updated_at at `at`. Before the write, so that a write that fails part-way loses nothing: the next
 * try finds the verdict by its fingerprint (currentVerdict). False when a newer verdict came between.
 */
export async function carryVerdict(
  db: D1Database,
  meetingId: number,
  verdict: CurrentVerdict,
  judged: string,
  at: string,
): Promise<boolean> {
  const detail = {
    ...verdict.detail,
    treeKey: `${treeOf(String(verdict.detail["treeKey"]))}:${at}`,
    judged,
    // Carried twice: still the check that read the PDF.
    carriedFrom: verdict.detail["carriedFrom"] ?? { runId: verdict.id, checkedAt: verdict.ranAt },
  };
  const row = await db
    .prepare(
      `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
       SELECT ?2, 'meeting:' || CAST(?1 AS INTEGER), ?3, ?4, ?5, ?6
       WHERE ${latestVerdictSql("?1")} = ?7 RETURNING id`,
    )
    .bind(
      meetingId,
      AGENDA_CROSSCHECK_FLOW,
      verdict.status,
      CARRIED_METHOD,
      JSON.stringify(detail),
      at,
      verdict.id,
    )
    .first<{ id: number }>();
  return row !== null;
}

/** Whether the meeting's latest verdict names its items as they are now. */
export async function verdictHolds(db: D1Database, meetingId: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 ok FROM flow_runs f WHERE f.id = ${latestVerdictSql("?1")}
         AND json_extract(f.detail, '$.treeKey') = ${treeKeySql("?1")}`,
    )
    .bind(meetingId)
    .first<{ ok: number }>();
  return row !== null;
}
