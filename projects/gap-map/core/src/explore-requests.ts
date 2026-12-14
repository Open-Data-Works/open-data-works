/**
 * Large Explore exports by emailed link (Desk spec 2026-12-14). The requester's email is stored
 * only to send that export: cleared the moment the link is sent (or the request gives up), and any
 * row still holding one is purged 30 days after it was made. No other use, no marketing. The file
 * is written to R2 `civic-exports` under requests/, its link expires, and the link is a long random
 * token (no account). Everything here is a bounded step so the api's cron can run it one request
 * per tick and retry; nothing loops over the whole directory in one query.
 * @module
 */
import {
  EMAIL_MAX_CHARS,
  EXPLORE_PAGE,
  FORMATS,
  contentType,
  countMatches,
  exportFilename,
  fetchRows,
  filtersToQuery,
  parseExploreFilters,
  renderRows,
  type ExploreFilters,
} from "./explore.js";
import type { Row } from "./public-site.js";

export const EXPORT_STATUSES = ["pending", "ready", "sent", "failed"] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

/** The emailed link works this many days. */
export const EXPORT_LINK_DAYS = 7;
/** A row (and any email still on it) is deleted this many days after the request. */
export const EXPORT_RETAIN_DAYS = 30;
/** Build/send tries before a request is given up on (and its email cleared). */
export const EXPORT_MAX_ATTEMPTS = 3;
/** New requests per rolling day, and requests waiting at once, across everyone. */
export const EXPORT_DAILY_MAX = 200;
export const EXPORT_PENDING_MAX = 50;
/** Rows in one emailed export (the whole directory is under 40,000). */
export const EXPORT_ROWS_MAX = 100_000;
/** R2 key prefix for emailed exports. */
export const EXPORT_PREFIX = "requests/";
/** Rows purged per run, so one invocation stays small. */
export const PURGE_BATCH = 100;
/** A tick holds a request this long; another tick may take it only after (the invocation died). */
export const EXPORT_LEASE_MINUTES = 10;

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString();
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);

/** An export id: 192 random bits as hex. Unguessable, so the link needs no account. */
export function newExportId(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export const EXPORT_ID_RE = /^[0-9a-f]{48}$/;

/** A plain address check (one @, a dotted domain, no spaces or angle brackets); the send is the real test. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  if (e.length > EMAIL_MAX_CHARS || e.length < 6) return null;
  return /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[a-z]{2,}$/.test(e) ? e : null;
}

export type CreateResult =
  | { ok: true; id: string; rows: number }
  | { ok: false; reason: "busy" | "daily_cap" | "empty" | "already_waiting" };

export async function createExportRequest(
  db: D1Database,
  input: { email: string; filters: ExploreFilters; now?: Date; id?: string },
): Promise<CreateResult> {
  const now = input.now ?? new Date();
  const rows = await countMatches(db, input.filters, now);
  if (rows === 0) return { ok: false, reason: "empty" };
  const id = input.id ?? newExportId();
  // One statement checks the caps and inserts, so simultaneous requests cannot all pass the check.
  const made = await db
    .prepare(
      `INSERT INTO export_requests (id, email, query, format, created_at, purge_after)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
       WHERE (SELECT COUNT(*) FROM export_requests WHERE status IN ('pending','ready')) < ?7
         AND (SELECT COUNT(*) FROM export_requests WHERE created_at >= ?8) < ?9
         AND NOT EXISTS (SELECT 1 FROM export_requests
                         WHERE email = ?2 AND status IN ('pending','ready'))`,
    )
    .bind(
      id,
      input.email,
      filtersToQuery(input.filters, { withOutput: true }),
      input.filters.format,
      iso(now),
      iso(plusDays(now, EXPORT_RETAIN_DAYS)),
      EXPORT_PENDING_MAX,
      iso(plusDays(now, -1)),
      EXPORT_DAILY_MAX,
    )
    .run();
  if ((made.meta?.changes ?? 0) > 0) return { ok: true, id, rows };
  // Say which limit stopped it (a second read, for the message only).
  const why = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM export_requests WHERE status IN ('pending','ready')) AS waiting,
              (SELECT COUNT(*) FROM export_requests WHERE email = ?1 AND status IN ('pending','ready')) AS mine`,
    )
    .bind(input.email)
    .first<{ waiting: number; mine: number }>();
  if ((why?.mine ?? 0) > 0) return { ok: false, reason: "already_waiting" };
  return { ok: false, reason: (why?.waiting ?? 0) >= EXPORT_PENDING_MAX ? "busy" : "daily_cap" };
}

/** The one thing that sends mail: a Cloudflare send_email binding (or a test double). */
export interface Mailer {
  send(message: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}

export interface ProcessDeps {
  db: D1Database;
  bucket: R2Bucket;
  mailer: Mailer;
  /** Public origin for the link, e.g. https://opendataworks.org */
  baseUrl: string;
  /** Sender address on the sending domain. */
  from: string;
  now?: Date;
}

export type ProcessResult =
  | { processed: false }
  | { processed: true; id: string; status: ExportStatus; error_kind?: string; error?: unknown };

interface RequestRow {
  id: string;
  email: string | null;
  query: string;
  status: ExportStatus;
  attempts: number;
  r2_key: string | null;
  row_count: number | null;
  expires_at: string | null;
}

/** Build the export file for a request: page by page, ordered by id, into one R2 object. */
async function buildExport(
  db: D1Database,
  bucket: R2Bucket,
  req: RequestRow,
  now: Date,
): Promise<{ key: string; rows: number }> {
  const parsed = parseExploreFilters(new URLSearchParams(req.query));
  if (!parsed.ok) throw new Error(`stored query no longer parses: ${parsed.error}`);
  const f = parsed.filters;
  const all: Row[] = [];
  let afterId: string | undefined;
  for (;;) {
    const page = await fetchRows(db, f, {
      ...(afterId === undefined ? {} : { afterId }),
      limit: EXPLORE_PAGE,
      now,
    });
    all.push(...page);
    if (all.length > EXPORT_ROWS_MAX) throw new Error("export is over the row cap");
    if (page.length < EXPLORE_PAGE) break;
    afterId = String(page[page.length - 1]!.id);
  }
  const key = `${EXPORT_PREFIX}${req.id}.${f.format}`;
  await bucket.put(key, renderRows(all, f), {
    httpMetadata: { contentType: contentType(f.format) },
  });
  return { key, rows: all.length };
}

/**
 * One step: take the oldest request still pending or ready, build its file if needed, send its
 * link, clear the email. A failure is recorded (coarse `error_kind`, never the address) and
 * returned for the caller to log; after EXPORT_MAX_ATTEMPTS the request is `failed` and its email
 * cleared.
 */
export async function processNextExport(deps: ProcessDeps): Promise<ProcessResult> {
  const now = deps.now ?? new Date();
  const lease = iso(new Date(now.getTime() - EXPORT_LEASE_MINUTES * 60_000));
  // A request whose invocation died on its last attempts never reports back: give it up, email cleared.
  await deps.db
    .prepare(
      `UPDATE export_requests SET status = 'failed', email = NULL,
              error_kind = COALESCE(error_kind, 'abandoned')
       WHERE status IN ('pending','ready') AND attempts >= ?1 AND claimed_at < ?2`,
    )
    .bind(EXPORT_MAX_ATTEMPTS, lease)
    .run();
  const req = await deps.db
    .prepare(
      `SELECT id, email, query, status, attempts, r2_key, row_count, expires_at
       FROM export_requests
       WHERE status IN ('pending','ready') AND attempts < ?1
         AND (claimed_at IS NULL OR claimed_at < ?2)
       ORDER BY created_at, id LIMIT 1`,
    )
    .bind(EXPORT_MAX_ATTEMPTS, lease)
    .first<RequestRow>();
  if (!req) return { processed: false };
  const claimed = await deps.db
    .prepare(
      `UPDATE export_requests SET attempts = attempts + 1, claimed_at = ?3
       WHERE id = ?1 AND attempts = ?2`,
    )
    .bind(req.id, req.attempts, iso(now))
    .run();
  // Another invocation took it between the read and the claim.
  if ((claimed.meta?.changes ?? 0) === 0) return { processed: false };

  let stage: "build_failed" | "send_failed" = "build_failed";
  try {
    let key = req.r2_key;
    let rows = req.row_count;
    let expires = req.expires_at;
    if (req.status === "pending" || !key) {
      const built = await buildExport(deps.db, deps.bucket, req, now);
      key = built.key;
      rows = built.rows;
      expires = iso(plusDays(now, EXPORT_LINK_DAYS));
      await deps.db
        .prepare(
          `UPDATE export_requests SET status = 'ready', r2_key = ?2, row_count = ?3,
                  built_at = ?4, expires_at = ?5 WHERE id = ?1`,
        )
        .bind(req.id, key, rows, iso(now), expires)
        .run();
    }
    stage = "send_failed";
    if (!req.email) throw new Error("request has no email to send to");
    const link = `${deps.baseUrl.replace(/\/$/, "")}/v1/explore/download/${req.id}`;
    await deps.mailer.send({
      from: deps.from,
      to: req.email,
      subject: "Your Open Data Works export is ready",
      text: [
        `Your export of ${rows ?? 0} governments is ready:`,
        "",
        link,
        "",
        `The link works until ${expires?.slice(0, 10)} (UTC).`,
        "",
        "We used your email address only to send this message and have now deleted it from our records.",
        "We will not email you again. Questions: https://opendataworks.org/contact",
      ].join("\n"),
    });
    await deps.db
      .prepare(
        `UPDATE export_requests SET status = 'sent', email = NULL, sent_at = ?2, error_kind = NULL
         WHERE id = ?1`,
      )
      .bind(req.id, iso(now))
      .run();
    return { processed: true, id: req.id, status: "sent" };
  } catch (error) {
    const giveUp = req.attempts + 1 >= EXPORT_MAX_ATTEMPTS;
    await deps.db
      .prepare(
        `UPDATE export_requests SET error_kind = ?2, claimed_at = NULL,
                status = CASE WHEN ?3 = 1 THEN 'failed' ELSE status END,
                email = CASE WHEN ?3 = 1 THEN NULL ELSE email END WHERE id = ?1`,
      )
      .bind(req.id, stage, giveUp ? 1 : 0)
      .run();
    return {
      processed: true,
      id: req.id,
      status: giveUp ? "failed" : stage === "send_failed" ? "ready" : req.status,
      error_kind: stage,
      error,
    };
  }
}

/**
 * Housekeeping: delete the file of every request whose link has expired, and the row (with any
 * email) of every request past its retention. Bounded per call.
 */
export async function purgeExports(
  db: D1Database,
  bucket: R2Bucket,
  now: Date = new Date(),
): Promise<{ files: number; rows: number }> {
  const t = iso(now);
  const expired = await db
    .prepare(
      `SELECT id, r2_key FROM export_requests
       WHERE r2_key IS NOT NULL AND expires_at <= ?1 LIMIT ?2`,
    )
    .bind(t, PURGE_BATCH)
    .all<{ id: string; r2_key: string }>();
  for (const r of expired.results) {
    await bucket.delete(r.r2_key);
    await db.prepare(`UPDATE export_requests SET r2_key = NULL WHERE id = ?1`).bind(r.id).run();
  }
  // Rows past retention go with any file they could own, even one whose key was never recorded
  // (the put landed but the update after it did not).
  const old = await db
    .prepare(`SELECT id FROM export_requests WHERE purge_after <= ?1 LIMIT ?2`)
    .bind(t, PURGE_BATCH)
    .all<{ id: string }>();
  for (const r of old.results) {
    for (const ext of FORMATS) await bucket.delete(`${EXPORT_PREFIX}${r.id}.${ext}`);
    await db.prepare(`DELETE FROM export_requests WHERE id = ?1`).bind(r.id).run();
  }
  return { files: expired.results.length, rows: old.results.length };
}

export type DownloadResult =
  | { status: "ok"; body: ReadableStream; filename: string; contentType: string }
  | { status: "not_found" | "expired" | "not_ready" };

/** Look up an emailed export by its link token. Expired links answer `expired`, never the file. */
export async function getExportDownload(
  db: D1Database,
  bucket: R2Bucket,
  id: string,
  now: Date = new Date(),
): Promise<DownloadResult> {
  if (!EXPORT_ID_RE.test(id)) return { status: "not_found" };
  const row = await db
    .prepare(
      `SELECT query, status, r2_key, expires_at, built_at FROM export_requests WHERE id = ?1`,
    )
    .bind(id)
    .first<{
      query: string;
      status: string;
      r2_key: string | null;
      expires_at: string | null;
      built_at: string | null;
    }>();
  if (!row) return { status: "not_found" };
  if (row.status !== "ready" && row.status !== "sent") return { status: "not_ready" };
  if (!row.expires_at || row.expires_at <= iso(now) || !row.r2_key) return { status: "expired" };
  const parsed = parseExploreFilters(new URLSearchParams(row.query));
  if (!parsed.ok) return { status: "not_found" };
  const obj = await bucket.get(row.r2_key);
  if (!obj) return { status: "expired" };
  return {
    status: "ok",
    body: obj.body,
    filename: exportFilename(parsed.filters, (row.built_at ?? iso(now)).slice(0, 10)),
    contentType: contentType(parsed.filters.format),
  };
}
