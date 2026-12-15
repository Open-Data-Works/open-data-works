/**
 * Governments that no longer exist (migration 0004): dissolved, merged or incorporated into
 * another since the Census of Governments listed them. Research turns them up — Baldwin
 * Township, MN became the City of Baldwin in 2024 — and they can never be resolved: they have
 * no website and "no website" is not true of them either. Recording one, with the source that
 * says so, sets governments.is_active = 0 (user decision 2026-10-12): it leaves the coverage
 * denominators and every work queue, and a Census reload keeps it inactive (governments.ts).
 *
 * The request is stored raw in R2 and registered like any source (.claude/rules/sources.md).
 * @module
 */
import { storeUploadedSnapshot } from "./directory.js";
import { BAS_BASE_URL, BAS_NO_SUCCESSOR } from "./dissolution-precheck.js";

/** source_snapshots.source of a stored dissolutions request. */
export const DISSOLUTION_SNAPSHOT_SOURCE = "dissolutions";
export const MAX_DISSOLUTIONS = 50;
/** Every outcome one item can have. */
export const DISSOLUTION_OUTCOMES = ["recorded", "duplicate", "unknown_government"] as const;
export type DissolutionOutcome = (typeof DISSOLUTION_OUTCOMES)[number];

export interface Dissolution {
  governmentId: string;
  successorId: string | null;
  successorName: string;
  effectiveDate: string;
  sourceUrl: string;
  note: string | null;
}

export interface DissolutionInput {
  /** Who recorded it (a session URL or a person), the snapshot's source_url. */
  ranBy: string;
  items: Dissolution[];
}

const DATE_RE = /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Validates a dissolutions request. */
export function parseDissolutions(
  raw: unknown,
): { ok: true; value: DissolutionInput } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null)
    return { ok: false, error: "body must be an object" };
  const o = raw as Record<string, unknown>;
  const ranBy = str(o["ran_by"]);
  if (!ranBy || !/^https?:\/\//.test(ranBy)) {
    return { ok: false, error: "ran_by (the session or person's http(s) URL) is required" };
  }
  if (!Array.isArray(o["items"]) || o["items"].length === 0) {
    return { ok: false, error: "items must be a non-empty array" };
  }
  if (o["items"].length > MAX_DISSOLUTIONS) {
    return { ok: false, error: `at most ${MAX_DISSOLUTIONS} items per request` };
  }
  const items: Dissolution[] = [];
  for (const [i, it] of (o["items"] as unknown[]).entries()) {
    const x = (it ?? {}) as Record<string, unknown>;
    const governmentId = str(x["government_id"]);
    const successorName = str(x["successor_name"]);
    const effectiveDate = str(x["effective_date"]);
    const sourceUrl = str(x["source_url"]);
    if (!governmentId || !successorName || !effectiveDate || !sourceUrl) {
      return {
        ok: false,
        error: `item ${i}: government_id, successor_name, effective_date and source_url are required`,
      };
    }
    if (!DATE_RE.test(effectiveDate)) {
      return { ok: false, error: `item ${i}: effective_date must be YYYY, YYYY-MM or YYYY-MM-DD` };
    }
    if (successorName === BAS_NO_SUCCESSOR || sourceUrl.startsWith(BAS_BASE_URL)) {
      return {
        ok: false,
        error: `item ${i}: name the successor and cite an official record, not the Census BAS file`,
      };
    }
    if (!/^https?:\/\//.test(sourceUrl)) {
      return { ok: false, error: `item ${i}: source_url must be an http(s) URL` };
    }
    items.push({
      governmentId,
      successorId: str(x["successor_id"]),
      successorName: successorName.slice(0, 200),
      effectiveDate,
      sourceUrl: sourceUrl.slice(0, 500),
      note: str(x["note"])?.slice(0, 500) ?? null,
    });
  }
  return { ok: true, value: { ranBy: ranBy.slice(0, 300), items } };
}

export interface DissolutionResult {
  snapshotId: number;
  duplicate: boolean;
  counts: Record<DissolutionOutcome, number>;
}

/** Stores the request raw, records each dissolution once and deactivates its government. */
export async function recordDissolutions(
  db: D1Database,
  bucket: R2Bucket,
  input: DissolutionInput,
  raw: string,
  now: Date = new Date(),
): Promise<DissolutionResult> {
  const counts: Record<DissolutionOutcome, number> = {
    recorded: 0,
    duplicate: 0,
    unknown_government: 0,
  };
  const snap = await storeUploadedSnapshot(
    db,
    bucket,
    {
      source: DISSOLUTION_SNAPSHOT_SOURCE,
      sourceUrl: input.ranBy,
      filename: `dissolutions-${now.getTime()}.json`,
      contentType: "application/json",
    },
    new TextEncoder().encode(raw).buffer as ArrayBuffer,
    now,
  );
  if (snap.duplicate) return { snapshotId: snap.snapshotId, duplicate: true, counts };
  const ids = [...new Set(input.items.map((d) => d.governmentId))];
  const { results: known } = await db
    .prepare(`SELECT id FROM governments WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids))
    .all<{ id: string }>();
  const exists = new Set(known.map((r) => r.id));
  const at = now.toISOString();
  const stmts: D1PreparedStatement[] = [];
  const recorded: string[] = [];
  for (const d of input.items) {
    if (!exists.has(d.governmentId)) {
      counts.unknown_government++;
      continue;
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO government_dissolutions (government_id, successor_id, successor_name,
             effective_date, source_url, source_ref, recorded_at, note)
           VALUES (?, (SELECT id FROM governments WHERE id = ?), ?, ?, ?, ?, ?, ?)
           ON CONFLICT (government_id) DO NOTHING RETURNING government_id`,
        )
        .bind(
          d.governmentId,
          d.successorId,
          d.successorName,
          d.effectiveDate,
          d.sourceUrl,
          `snapshot:${snap.snapshotId}`,
          at,
          d.note,
        ),
    );
    recorded.push(d.governmentId);
  }
  if (stmts.length > 0) {
    stmts.push(
      db
        .prepare(
          `UPDATE governments SET is_active = 0, updated_at = ?
           WHERE id IN (SELECT value FROM json_each(?)) AND is_active = 1`,
        )
        .bind(at, JSON.stringify(recorded)),
    );
    const out = await db.batch(stmts);
    for (let i = 0; i < recorded.length; i++) {
      const r = out[i] as { results?: unknown[] } | undefined;
      if ((r?.results?.length ?? 0) > 0) counts.recorded++;
      else counts.duplicate++;
    }
  }
  return { snapshotId: snap.snapshotId, duplicate: false, counts };
}
