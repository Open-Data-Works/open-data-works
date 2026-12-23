/**
 * Minutes a platform does not label: many boards print the minutes they are about to approve inside
 * the next meeting's agenda packet. A runner reads those packets (rules and blind check:
 * docs/research/minutes-in-packets) and posts one results file per batch here.
 *
 * No migration: a find is a `meeting_documents` row of kind PACKET_MINUTES_KIND whose url is the
 * packet's address with `#page=N` and whose snapshot is the stored results file, which holds the
 * rules' version, the check date and the proof page's snapshot. The kind is ours, so it is not in
 * MEETING_DOCUMENT_KINDS (what platforms list) and never counts as the platform's own minutes.
 * Each meeting read, found or not, is one flow_runs row, so no packet is read twice.
 * @module
 */
import { storeUploadedSnapshot } from "./directory.js";
import { PACKET_MINUTES_KIND, packetMinutesLabel } from "./packet-minutes-kind.js";
import { MEETING_DOCUMENT_SOURCE } from "./meetings-doc-text.js";
import { sha256Hex } from "./sources.js";

/** flow_runs.flow (one row per meeting read) and source_snapshots.source of the results files. */
export const PACKET_MINUTES_FLOW = "packet_minutes";
export const MAX_PACKET_MINUTES_POST = 50;
export const MAX_PACKET_MINUTES_PAGE = 1000;

export const PACKET_MINUTES_STATUSES = [
  "found",
  "not_found",
  /** Not found, but some packet or page could not be read. */
  "not_found_some_unread",
  "nothing_readable",
  /** The host refused us, or gave no usable answer: asked again after PACKET_MINUTES_RETRY_DAYS. */
  "refused",
  "no_answer",
] as const;
export const PACKET_MINUTES_RETRY_DAYS = 7;
export type PacketMinutesStatus = (typeof PACKET_MINUTES_STATUSES)[number];

export interface PacketMinutesResult {
  meetingId: number;
  status: PacketMinutesStatus;
  /** The later meeting whose packet was read. */
  packetMeetingId: number;
  packetUrl: string | null;
  page: number | null;
  /** The proof page, stored first with PUT /admin/meetings/documents. */
  evidenceSnapshotId: number | null;
}

export interface PacketMinutesFile {
  /** sha256 of the rules file that made the finds. */
  rules: string;
  checkedAt: string;
  results: PacketMinutesResult[];
}

export class PacketMinutesError extends Error {}

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

function packetUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000 || v.includes("#")) return null;
  try {
    return /^https?:$/.test(new URL(v).protocol) ? v : null;
  } catch {
    return null;
  }
}

/** Reads a posted results file: {rules, checked_at, results: [{meeting_id, status, ...}]}. */
export function parsePacketMinutes(raw: string, now: Date = new Date()): PacketMinutesFile {
  const fail = (message: string): never => {
    throw new PacketMinutesError(message);
  };
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return fail("body must be JSON");
  }
  if (typeof body !== "object" || body === null) return fail("body must be a JSON object");
  const { rules, checked_at: checkedAt, results: list } = body;
  if (typeof rules !== "string" || !/^[0-9a-f]{64}$/.test(rules))
    return fail("rules must be the sha256 of the rules file");
  const at = typeof checkedAt === "string" ? Date.parse(checkedAt) : NaN;
  if (!Number.isFinite(at) || at > now.getTime() + 5 * 60_000)
    return fail("checked_at must be a time that is not in the future");
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PACKET_MINUTES_POST)
    return fail(`results must hold 1 to ${MAX_PACKET_MINUTES_POST} rows`);
  const seen = new Set<number>();
  const results = (list as unknown[]).map((item, i): PacketMinutesResult => {
    const r = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const where = `results[${i}]`;
    const status = PACKET_MINUTES_STATUSES.find((s) => s === r["status"]);
    if (!status)
      return fail(`${where}.status must be one of ${PACKET_MINUTES_STATUSES.join(", ")}`);
    const meetingId = r["meeting_id"];
    const packetMeetingId = r["packet_meeting_id"];
    if (!isId(meetingId) || !isId(packetMeetingId))
      return fail(`${where}: meeting_id and packet_meeting_id must be meeting ids`);
    if (seen.has(meetingId)) return fail(`${where}: meeting ${meetingId} is listed twice`);
    seen.add(meetingId);
    if (status !== "found")
      return {
        meetingId,
        status,
        packetMeetingId,
        packetUrl: packetUrl(r["packet_url"]),
        page: null,
        evidenceSnapshotId: null,
      };
    const url = packetUrl(r["packet_url"]);
    const page = r["page"];
    const evidence = r["evidence_snapshot_id"];
    if (!url) return fail(`${where}.packet_url must be an http(s) URL without a #`);
    if (!isId(page) || page > 10_000) return fail(`${where}.page must be a page number`);
    if (!isId(evidence)) return fail(`${where}: a find needs the evidence_snapshot_id of its page`);
    return {
      meetingId,
      status,
      packetMeetingId,
      packetUrl: url,
      page,
      evidenceSnapshotId: evidence,
    };
  });
  return { rules, checkedAt: new Date(at).toISOString(), results };
}

export interface PacketMinutesRecorded {
  snapshotId: number;
  /** This exact file was recorded before; nothing was written. */
  duplicate: boolean;
  /** Links added. */
  added: number;
  /** Finds not stored: the platform lists minutes by now, or an earlier find stands. */
  skipped: number;
}

interface MeetingRow {
  id: number;
  government_id: string;
  meeting_date: string;
  body: string | null;
  agenda_url: string | null;
  detail_url: string | null;
}

/**
 * Whether an address is that meeting's packet: its agenda link, whatever the query (AgendaCenter's
 * `?packet=true`), or a file of the same CivicClerk tenant. So a mispaired row can never put
 * another place's file on a receipt.
 */
function isPacketOf(url: string, m: MeetingRow): boolean {
  const bare = (v: string | null) => v?.replace(/[?#].*$/, "") ?? null;
  if (bare(url) === bare(m.agenda_url)) return true;
  const tenant = (v: string | null) =>
    /^https:\/\/([^./]+)\.(?:api|portal)\.civicclerk\.com\//i.exec(v ?? "")?.[1]?.toLowerCase();
  const t = tenant(url);
  return t !== undefined && (t === tenant(m.detail_url) || t === tenant(m.agenda_url));
}

/**
 * Stores one results file byte for byte and writes its links and runs. Refused whole, before
 * anything is stored, when a row's packet is not a later meeting of the same board, or a find's proof page is not a stored meeting document.
 */
export async function recordPacketMinutes(
  db: D1Database,
  bucket: R2Bucket,
  raw: string,
  now: Date = new Date(),
): Promise<PacketMinutesRecorded> {
  const file = parsePacketMinutes(raw, now);
  const lookUp = async <T extends { id: number }>(
    sql: string,
    ids: number[],
    ...first: string[]
  ) => {
    const out = new Map<number, T>();
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 90) {
      const chunk = unique.slice(i, i + 90);
      const { results } = await db
        .prepare(`${sql} (${chunk.map(() => "?").join(", ")})`)
        .bind(...first, ...chunk)
        .all<T>();
      for (const r of results) out.set(r.id, r);
    }
    return out;
  };
  const meetings = await lookUp<MeetingRow>(
    `SELECT id, government_id, meeting_date, body, agenda_url, detail_url FROM meetings WHERE id IN`,
    file.results.flatMap((r) => [r.meetingId, r.packetMeetingId]),
  );
  const finds = file.results.filter((r) => r.status === "found");
  const proof = await lookUp<{ id: number }>(
    `SELECT id FROM source_snapshots WHERE source = ? AND id IN`,
    finds.map((r) => r.evidenceSnapshotId!),
    MEETING_DOCUMENT_SOURCE,
  );
  for (const r of file.results) {
    const m = meetings.get(r.meetingId);
    const p = meetings.get(r.packetMeetingId);
    if (!m || !p)
      throw new PacketMinutesError(`meeting ${m ? r.packetMeetingId : r.meetingId} is unknown`);
    if (
      p.government_id !== m.government_id ||
      // No body means "no board known" (a catch-all category), which matches nothing.
      m.body === null ||
      p.body !== m.body ||
      p.meeting_date <= m.meeting_date
    )
      throw new PacketMinutesError(
        `meeting ${p.id} is not a later meeting of the same board as meeting ${m.id}`,
      );
    if (r.status === "found" && !isPacketOf(r.packetUrl!, p))
      throw new PacketMinutesError(`${r.packetUrl} is not a packet of meeting ${p.id}`);
    if (r.evidenceSnapshotId !== null && !proof.has(r.evidenceSnapshotId))
      throw new PacketMinutesError(
        `snapshot ${r.evidenceSnapshotId} is not a stored meeting document`,
      );
  }

  const bytes = new TextEncoder().encode(raw);
  const snap = await storeUploadedSnapshot(
    db,
    bucket,
    {
      source: PACKET_MINUTES_FLOW,
      sourceUrl: `rules:${file.rules}`,
      // Under its hash: two batches at once must never share a key (one would overwrite the other).
      filename: `${(await sha256Hex(bytes.buffer as ArrayBuffer)).slice(0, 12)}-results.json`,
      contentType: "application/json",
    },
    bytes.buffer as ArrayBuffer,
    now,
  );
  // The links and runs are one batch, so a stored file without its runs is a request that failed
  // part-way: the same file sent again finishes it.
  const ref = `snapshot:${snap.snapshotId}`;
  const done = await db
    .prepare(`SELECT 1 FROM flow_runs WHERE flow = ? AND subject_id = ? AND method = ?`)
    .bind(PACKET_MINUTES_FLOW, String(file.results[0]!.meetingId), ref)
    .first();
  if (done) return { snapshotId: snap.snapshotId, duplicate: true, added: 0, skipped: 0 };

  const at = now.toISOString();
  const links = finds.map((r) =>
    db
      .prepare(
        `INSERT INTO meeting_documents (meeting_id, kind, label, url, format, snapshot_id,
                                        first_seen_at, updated_at)
         SELECT m.id, ?, ?, ?, 'pdf', ?, ?, ? FROM meetings m
         WHERE m.id = ? AND m.minutes_url IS NULL
           AND NOT EXISTS (SELECT 1 FROM meeting_documents d
                           WHERE d.meeting_id = m.id AND d.kind IN ('minutes', ?))`,
      )
      .bind(
        PACKET_MINUTES_KIND,
        packetMinutesLabel(r.page!),
        `${r.packetUrl}#page=${r.page}`,
        snap.snapshotId,
        at,
        at,
        r.meetingId,
        PACKET_MINUTES_KIND,
      ),
  );
  const runs = file.results.map((r) =>
    db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, detail, ran_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        PACKET_MINUTES_FLOW,
        String(r.meetingId),
        r.status,
        ref,
        JSON.stringify({ packet_meeting_id: r.packetMeetingId, packet_url: r.packetUrl }),
        file.checkedAt,
      ),
  );
  const written = await db.batch([...links, ...runs]);
  const added = written.slice(0, links.length).reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
  return {
    snapshotId: snap.snapshotId,
    duplicate: false,
    added,
    skipped: finds.length - added,
  };
}

export interface PacketMinutesRead {
  meetingId: number;
  status: string;
  packetUrl: string | null;
  at: string;
}

/** The meetings already read, each with its latest status (SQLite takes it from the MAX(id) row): the runner leaves them out. */
export async function listPacketMinutesRead(
  db: D1Database,
  opts: { afterId?: number; limit?: number } = {},
): Promise<{ items: PacketMinutesRead[]; nextAfterId: number | null }> {
  const limit = Math.min(
    Math.max(opts.limit ?? MAX_PACKET_MINUTES_PAGE, 1),
    MAX_PACKET_MINUTES_PAGE,
  );
  // Paged by the id as text, which the index is ordered by.
  const { results } = await db
    .prepare(
      `SELECT subject_id, status, json_extract(detail, '$.packet_url') url, ran_at, MAX(id)
       FROM flow_runs
       WHERE flow = ?1 AND subject_id > ?2 GROUP BY subject_id
       ORDER BY subject_id LIMIT ?3`,
    )
    .bind(PACKET_MINUTES_FLOW, opts.afterId ? String(opts.afterId) : "", limit)
    .all<{ subject_id: string; status: string; url: string | null; ran_at: string }>();
  const items = results.map((r) => ({
    meetingId: Number(r.subject_id),
    status: r.status,
    packetUrl: r.url,
    at: r.ran_at,
  }));
  return { items, nextAfterId: items.length === limit ? items[items.length - 1]!.meetingId : null };
}
