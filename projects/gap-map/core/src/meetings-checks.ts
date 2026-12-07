/**
 * Hand checks of the meetings index (migration 0021 `meeting_checks`, ADR 0026 "Hand checks"):
 * one row per sampled meeting or self-hosted extraction, compared by a person or agent with the
 * official page, so accuracy is a query (GET /admin/meetings/status `checks`), not a note.
 *
 * Written only through POST /admin/meetings/checks. A check names exactly one target (a `meetings`
 * row or a `page_meeting_extractions` row) that must exist; a second check of the same target in
 * the same sample is skipped, so a retried post never counts a meeting twice.
 * @module
 */
import { MEETING_CHECK_VERDICTS, type MeetingCheckVerdict } from "./meetings.js";

/** Most checks one post may carry (each is one D1 statement in one batch). */
export const MAX_MEETING_CHECKS_POST = 50;
/** `meeting_checks.sample`: a short, stable name ("trial-2026-12-seed20261201"). */
const SAMPLE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const MAX_NOTE = 1000;
const MAX_CHECKED_BY = 200;
const MAX_URL = 2000;
/** The field checks a row may carry: 1 right, 0 wrong, null could not tell. */
export const MEETING_CHECK_FIELDS = ["date_ok", "time_ok", "body_ok", "agenda_ok"] as const;
type CheckField = (typeof MEETING_CHECK_FIELDS)[number];

export interface MeetingCheckInput {
  meetingId: number | null;
  extractionId: number | null;
  checkedUrl: string;
  evidenceSnapshotId: number | null;
  fields: Record<CheckField, 0 | 1 | null>;
  verdict: MeetingCheckVerdict;
  note: string | null;
  checkedBy: string;
  checkedAt: string;
}

export interface MeetingChecksInput {
  sample: string;
  checks: MeetingCheckInput[];
}

export interface MeetingChecksResult {
  sample: string;
  inserted: number;
  /** Checks of a target this sample had already checked: not written again. */
  duplicates: number;
}

export class MeetingCheckError extends Error {}

function positiveId(v: unknown): number | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;
}

function isoTime(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) && /^\d{4}-\d{2}-\d{2}T/.test(v) ? new Date(t).toISOString() : null;
}

/** Validates a POST /admin/meetings/checks body; every check or none. */
export function parseMeetingChecks(
  body: unknown,
  now: Date = new Date(),
): { ok: true; input: MeetingChecksInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;
  if (typeof b.sample !== "string" || !SAMPLE_RE.test(b.sample)) {
    return { ok: false, error: "sample must be 1-100 letters, digits, '.', '_', ':' or '-'" };
  }
  if (!Array.isArray(b.checks) || b.checks.length === 0) {
    return { ok: false, error: "checks must be a non-empty array" };
  }
  if (b.checks.length > MAX_MEETING_CHECKS_POST) {
    return { ok: false, error: `at most ${MAX_MEETING_CHECKS_POST} checks per post` };
  }
  const defaultBy = typeof b.checked_by === "string" ? b.checked_by : null;
  const checks: MeetingCheckInput[] = [];
  const targets = new Set<string>();
  for (const [i, raw] of b.checks.entries()) {
    const at = `checks[${i}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { ok: false, error: `${at} must be an object` };
    }
    const c = raw as Record<string, unknown>;
    const meetingId = positiveId(c.meeting_id);
    const extractionId = positiveId(c.extraction_id);
    if (meetingId === undefined || extractionId === undefined) {
      return { ok: false, error: `${at}: meeting_id and extraction_id must be positive integers` };
    }
    if ((meetingId === null) === (extractionId === null)) {
      return { ok: false, error: `${at}: exactly one of meeting_id and extraction_id is required` };
    }
    const target = meetingId !== null ? `m${meetingId}` : `x${extractionId}`;
    if (targets.has(target)) return { ok: false, error: `${at}: the same target twice` };
    targets.add(target);
    let checkedUrl: string | null = null;
    if (typeof c.checked_url === "string" && c.checked_url.length <= MAX_URL) {
      try {
        const u = new URL(c.checked_url);
        if (u.protocol === "https:" || u.protocol === "http:") checkedUrl = u.toString();
      } catch {
        // refused below
      }
    }
    if (!checkedUrl) return { ok: false, error: `${at}: checked_url must be an http(s) URL` };
    const evidence = positiveId(c.evidence_snapshot_id);
    if (evidence === undefined) {
      return { ok: false, error: `${at}: evidence_snapshot_id must be a positive integer` };
    }
    const fields = {} as Record<CheckField, 0 | 1 | null>;
    for (const f of MEETING_CHECK_FIELDS) {
      const v = c[f];
      if (v === undefined || v === null) fields[f] = null;
      else if (v === 0 || v === 1 || v === true || v === false)
        fields[f] = v === 1 || v === true ? 1 : 0;
      else return { ok: false, error: `${at}: ${f} must be 1, 0, true, false or null` };
    }
    if (!(MEETING_CHECK_VERDICTS as readonly unknown[]).includes(c.verdict)) {
      return {
        ok: false,
        error: `${at}: verdict must be one of ${MEETING_CHECK_VERDICTS.join(", ")}`,
      };
    }
    if (c.note !== undefined && c.note !== null && typeof c.note !== "string") {
      return { ok: false, error: `${at}: note must be a string` };
    }
    const note = typeof c.note === "string" ? c.note.trim().slice(0, MAX_NOTE) || null : null;
    const by = typeof c.checked_by === "string" ? c.checked_by : defaultBy;
    if (!by || by.trim().length === 0 || by.length > MAX_CHECKED_BY) {
      return { ok: false, error: `${at}: checked_by (the session id) is required` };
    }
    let checkedAt = now.toISOString();
    if (c.checked_at !== undefined && c.checked_at !== null) {
      const t = isoTime(c.checked_at);
      if (!t || t > now.toISOString()) {
        return { ok: false, error: `${at}: checked_at must be an ISO time, not in the future` };
      }
      checkedAt = t;
    }
    checks.push({
      meetingId,
      extractionId,
      checkedUrl,
      evidenceSnapshotId: evidence,
      fields,
      verdict: c.verdict as MeetingCheckVerdict,
      note,
      checkedBy: by.trim(),
      checkedAt,
    });
  }
  return { ok: true, input: { sample: b.sample, checks } };
}

/** The ids of `table` among `ids` that do not exist. */
async function missingIds(
  db: D1Database,
  table: "meetings" | "page_meeting_extractions" | "source_snapshots",
  ids: number[],
): Promise<number[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const { results } = await db
    .prepare(`SELECT id FROM ${table} WHERE id IN (${unique.map(() => "?").join(", ")})`)
    .bind(...unique)
    .all<{ id: number }>();
  const found = new Set(results.map((r) => r.id));
  return unique.filter((id) => !found.has(id));
}

/**
 * Writes the checks: refuses the whole post (MeetingCheckError) when a target or evidence snapshot
 * does not exist; skips a check whose target this sample already holds.
 */
export async function recordMeetingChecks(
  db: D1Database,
  input: MeetingChecksInput,
): Promise<MeetingChecksResult> {
  const ids = (pick: (c: MeetingCheckInput) => number | null) =>
    input.checks.map(pick).filter((v): v is number => v !== null);
  const missing = [
    ...(
      await missingIds(
        db,
        "meetings",
        ids((c) => c.meetingId),
      )
    ).map((id) => `meeting ${id}`),
    ...(
      await missingIds(
        db,
        "page_meeting_extractions",
        ids((c) => c.extractionId),
      )
    ).map((id) => `extraction ${id}`),
    ...(
      await missingIds(
        db,
        "source_snapshots",
        ids((c) => c.evidenceSnapshotId),
      )
    ).map((id) => `snapshot ${id}`),
  ];
  if (missing.length > 0) throw new MeetingCheckError(`unknown ${missing.join(", ")}`);
  const statements = input.checks.map((c) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO meeting_checks (sample, meeting_id, extraction_id, checked_url,
           evidence_snapshot_id, date_ok, time_ok, body_ok, agenda_ok, verdict, note, checked_by,
           checked_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13
         WHERE NOT EXISTS (SELECT 1 FROM meeting_checks
                           WHERE sample = ?1 AND meeting_id IS ?2 AND extraction_id IS ?3)`,
      )
      .bind(
        input.sample,
        c.meetingId,
        c.extractionId,
        c.checkedUrl,
        c.evidenceSnapshotId,
        c.fields.date_ok,
        c.fields.time_ok,
        c.fields.body_ok,
        c.fields.agenda_ok,
        c.verdict,
        c.note,
        c.checkedBy,
        c.checkedAt,
      ),
  );
  const results = await db.batch(statements);
  const inserted = results.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
  return { sample: input.sample, inserted, duplicates: input.checks.length - inserted };
}
