/**
 * Website research: governments the automatic sources could not settle, looked up on the web
 * by a research agent or a person (.claude/skills/website-research/SKILL.md).
 *
 * - researchQueue: active governments without a website, most populous first, with what was
 *   already tried; governments researched in the last RESEARCH_REPEAT_DAYS are skipped, unless
 *   a research "none" of theirs was withdrawn since (withdrawResearchAbsences).
 * - recordResearch: one results file → stored raw in R2 and registered as an `ai_research`
 *   snapshot (.claude/rules/sources.md) → one `website_candidates` row per URL (source `ai` or
 *   `manual`, source_ref `snapshot:<id>`) → one flow_runs row per government. The cron then
 *   verifies the candidates like any other; acceptOnSource (website-verify.ts) says what the
 *   research proves when the page alone is inconclusive. A "none" (searched, no website) is
 *   also recorded as an absence from publisher `research` (website-absence.ts): one of the two
 *   independent voices that confirm a government has no website.
 * @module
 */
import { sha256Hex } from "./sources.js";
import {
  RESEARCH_PUBLISHER,
  WITHDRAWN_PUBLISHER_PREFIX,
  absenceStatement,
  refreshNoneStatusStatement,
  WEBSITE_JOIN,
  WEBSITE_STATUS_SQL,
  type WebsiteStatus,
} from "./website-absence.js";
import {
  UNLOADABLE_REF,
  normalizeCandidateUrl,
  RESEARCH_SOURCES,
  REQUEUE_REASON_RE,
} from "./website-verify.js";

export const WEBSITE_RESEARCH_FLOW = "website_research";
/** source_snapshots.source of a stored results file; its source_url is the research session. */
export const RESEARCH_SNAPSHOT_SOURCE = "ai_research";
/** Items + none per request: one request stays well inside a Worker's limits. */
export const MAX_RESEARCH_ITEMS = 100;
/** A government researched more recently than this leaves the queue. */
export const RESEARCH_REPEAT_DAYS = 90;
/** Every status a website_research flow run can carry. */
export const RESEARCH_STATUSES = [
  "proposed",
  "duplicate",
  "none_found",
  "unknown_government",
] as const;
export type ResearchStatus = (typeof RESEARCH_STATUSES)[number];

const MAX_NOTE = 500;
const MAX_EVIDENCE = 10;

export interface ResearchEvidence {
  url: string;
  note: string;
}
export interface ResearchItem {
  governmentId: string;
  url: string;
  evidence: ResearchEvidence[];
  note: string | null;
  /** The site cannot be loaded from here and research vouches for it (UNLOADABLE_REF). */
  unloadable: boolean;
}
export interface ResearchNone {
  governmentId: string;
  note: string;
}
export interface ResearchInput {
  /** Where the research happened (the agent session's link); the snapshot's source_url. */
  session: string;
  source: string;
  items: ResearchItem[];
  none: ResearchNone[];
}

type Parsed = { ok: true; value: ResearchInput } | { ok: false; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isHttpUrl = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 2_000 && /^https?:\/\/[^\s]+$/i.test(v);
const isGovId = (v: unknown): v is string => typeof v === "string" && /^[0-9A-Za-z]{1,20}$/.test(v);
const note = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, MAX_NOTE) : null;

/** A URL's host, lowercased without `www.` (null for what is not a URL). */
function siteHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** The same URL written the other way: trailing slash added or removed. */
export function otherSpelling(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : `${url}/`;
}

/** The same URL on the other scheme: http becomes https and the reverse. */
export function otherScheme(url: string): string {
  return url.startsWith("https://") ? `http://${url.slice(8)}` : `https://${url.slice(7)}`;
}

/** Validates a results file (the shape in the website-research skill). */
export function parseResearch(body: unknown): Parsed {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const { session, items = [], none = [] } = body;
  const source = body["source"] ?? "ai";
  if (!isHttpUrl(session) || !session.startsWith("https://")) {
    return { ok: false, error: "session must be the https link of the research session" };
  }
  if (typeof source !== "string" || !RESEARCH_SOURCES.includes(source)) {
    return { ok: false, error: `source must be one of: ${RESEARCH_SOURCES.join(", ")}` };
  }
  if (!Array.isArray(items) || !Array.isArray(none)) {
    return { ok: false, error: "items and none must be arrays" };
  }
  if (items.length + none.length === 0) return { ok: false, error: "nothing to record" };
  if (items.length + none.length > MAX_RESEARCH_ITEMS) {
    return { ok: false, error: `at most ${MAX_RESEARCH_ITEMS} items + none per request` };
  }
  const parsedItems: ResearchItem[] = [];
  for (const [i, raw] of (items as unknown[]).entries()) {
    const where = `items[${i}]`;
    if (!isObject(raw) || !isGovId(raw["government_id"])) {
      return { ok: false, error: `${where}: government_id is required` };
    }
    const url = isHttpUrl(raw["url"]) ? normalizeCandidateUrl(raw["url"]) : null;
    if (!url) return { ok: false, error: `${where}: url must be an http(s) URL` };
    const evidence = Array.isArray(raw["evidence"]) ? (raw["evidence"] as unknown[]) : [];
    const cited = evidence
      .filter((e): e is Record<string, unknown> => isObject(e) && isHttpUrl(e["url"]))
      .slice(0, MAX_EVIDENCE)
      .map((e) => ({ url: e["url"] as string, note: note(e["note"]) ?? "" }));
    if (cited.length === 0) {
      return { ok: false, error: `${where}: at least one evidence entry with a url is required` };
    }
    let unloadable = false;
    if (raw["unloadable"] !== undefined && raw["unloadable"] !== false) {
      // A site no path can load is accepted on research alone: the evidence must say why it is
      // this government's (website-verify.ts acceptUnloadable).
      const host = siteHost(url);
      const u = raw["unloadable"];
      const indexed = isObject(u) && Array.isArray(u["indexed_pages"]) ? u["indexed_pages"] : [];
      const onSite = indexed.filter((p): p is string => isHttpUrl(p) && siteHost(p) === host);
      const offSite = cited.filter((e) => siteHost(e.url) !== host && e.note !== "");
      if (offSite.length < 2 || onSite.length < 1) {
        return {
          ok: false,
          error:
            `${where}: unloadable needs at least 2 evidence entries on other sites, each with a ` +
            `note, and at least 1 indexed_pages url on ${host ?? "the site"}`,
        };
      }
      unloadable = true;
    }
    parsedItems.push({
      governmentId: raw["government_id"],
      url,
      evidence: cited,
      note: note(raw["note"]),
      unloadable,
    });
  }
  const parsedNone: ResearchNone[] = [];
  for (const [i, raw] of (none as unknown[]).entries()) {
    if (!isObject(raw) || !isGovId(raw["government_id"])) {
      return { ok: false, error: `none[${i}]: government_id is required` };
    }
    parsedNone.push({ governmentId: raw["government_id"], note: note(raw["note"]) ?? "" });
  }
  return { ok: true, value: { session, source, items: parsedItems, none: parsedNone } };
}

export interface ResearchResult {
  snapshotId: number;
  r2Key: string;
  /** True when this exact file was recorded before; nothing new was written. */
  duplicate: boolean;
  counts: Record<ResearchStatus, number>;
  candidateIds: number[];
}

/**
 * Records one results file. `raw` is the request body as received: it is what gets stored,
 * byte for byte, so the snapshot is exactly what the researcher sent.
 */
export async function recordResearch(
  db: D1Database,
  bucket: R2Bucket,
  input: ResearchInput,
  raw: string,
  now: Date = new Date(),
): Promise<ResearchResult> {
  const counts = Object.fromEntries(RESEARCH_STATUSES.map((s) => [s, 0])) as Record<
    ResearchStatus,
    number
  >;
  const bytes = new TextEncoder().encode(raw);
  const sha256 = await sha256Hex(bytes.buffer as ArrayBuffer);
  const seen = await db
    .prepare(`SELECT id, r2_key FROM source_snapshots WHERE source = ? AND sha256 = ?`)
    .bind(RESEARCH_SNAPSHOT_SOURCE, sha256)
    .first<{ id: number; r2_key: string }>();
  if (seen) {
    return { snapshotId: seen.id, r2Key: seen.r2_key, duplicate: true, counts, candidateIds: [] };
  }

  const at = now.toISOString();
  const r2Key = `sources/${RESEARCH_SNAPSHOT_SOURCE}/${at.slice(0, 10)}/${sha256.slice(0, 16)}.json`;
  await bucket.put(r2Key, bytes, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { sourceUrl: input.session, sha256, fetchedAt: at },
  });
  const snap = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at, row_count, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(
      RESEARCH_SNAPSHOT_SOURCE,
      input.session,
      r2Key,
      sha256,
      bytes.byteLength,
      at,
      input.items.length + input.none.length,
      `website research (${input.source})`,
    )
    .first<{ id: number }>();
  const snapshotId = snap!.id;

  const ids = [...new Set([...input.items, ...input.none].map((x) => x.governmentId))];
  const { results: known } = await db
    .prepare(
      `SELECT id FROM governments WHERE is_active = 1 AND id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(...ids)
    .all<{ id: string }>();
  const active = new Set(known.map((g) => g.id));

  const proposals = input.items.filter((it) => active.has(it.governmentId));
  // One row per (government, url): when another source already lists exactly this URL, the
  // research is recorded on another spelling of it (trailing slash toggled, else the other
  // scheme; same page, same site key), so the finding keeps its own source and acceptOnSource can
  // apply to it. fordtownship.org was listed by census and wikidata under both slash spellings, so
  // a research proposal was swallowed as a duplicate and its evidence never reached the verifier
  // (2026-10-15). A research candidate already on exactly this URL stays as it is, except that
  // research now vouching for an unloadable site marks it (it counts as proposed again: it has
  // new evidence to verify).
  const inserted =
    proposals.length === 0
      ? []
      : await db.batch(
          proposals.map((it) =>
            db
              .prepare(
                `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
                 SELECT ?,
                        CASE WHEN EXISTS (SELECT 1 FROM website_candidates
                                          WHERE government_id = ? AND url = ?
                                            AND source NOT IN (SELECT value FROM json_each(?)))
                             THEN CASE WHEN EXISTS (SELECT 1 FROM website_candidates
                                                    WHERE government_id = ? AND url = ?
                                                      AND source NOT IN (SELECT value FROM json_each(?)))
                                       THEN ? ELSE ? END
                             ELSE ? END, ?, ?, ?
                 WHERE true
                 ON CONFLICT (government_id, url) DO UPDATE
                   SET source_ref = website_candidates.source_ref || '${UNLOADABLE_REF}'
                   WHERE ? = 1 AND website_candidates.source IN (SELECT value FROM json_each(?))
                     AND website_candidates.source_ref NOT LIKE '%${UNLOADABLE_REF}'
                 RETURNING id`,
              )
              .bind(
                it.governmentId,
                it.governmentId,
                it.url,
                JSON.stringify(RESEARCH_SOURCES),
                it.governmentId,
                otherSpelling(it.url),
                JSON.stringify(RESEARCH_SOURCES),
                otherScheme(it.url),
                otherSpelling(it.url),
                it.url,
                input.source,
                `snapshot:${snapshotId}${it.unloadable ? UNLOADABLE_REF : ""}`,
                at,
                it.unloadable ? 1 : 0,
                JSON.stringify(RESEARCH_SOURCES),
              ),
          ),
        );
  const candidateIds: number[] = [];
  const log = (
    governmentId: string,
    status: ResearchStatus,
    noteText: string | null,
    detail: Record<string, unknown>,
  ) => {
    counts[status]++;
    return db
      .prepare(
        `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        WEBSITE_RESEARCH_FLOW,
        governmentId,
        status,
        input.source,
        noteText,
        JSON.stringify({ snapshot_id: snapshotId, ...detail }),
        at,
      );
  };
  const runs: D1PreparedStatement[] = [];
  proposals.forEach((it, i) => {
    const id = (inserted[i]?.results as { id: number }[] | undefined)?.[0]?.id;
    if (id !== undefined) candidateIds.push(id);
    runs.push(
      log(it.governmentId, id === undefined ? "duplicate" : "proposed", it.url, {
        candidate_id: id ?? null,
        evidence: it.evidence.length,
        ...(it.note ? { note: it.note } : {}),
      }),
    );
  });
  for (const it of input.items) {
    if (!active.has(it.governmentId))
      runs.push(log(it.governmentId, "unknown_government", it.url, {}));
  }
  for (const n of input.none) {
    runs.push(
      log(
        n.governmentId,
        active.has(n.governmentId) ? "none_found" : "unknown_government",
        n.note,
        {},
      ),
    );
    if (active.has(n.governmentId)) {
      runs.push(
        absenceStatement(
          db,
          {
            governmentId: n.governmentId,
            source: input.source,
            publisher: RESEARCH_PUBLISHER,
            sourceRef: `snapshot:${snapshotId}`,
            note: n.note,
          },
          at,
        ),
      );
    }
  }
  // Last, so it sees this request's absences and candidates: a "none" may confirm a government
  // has no website; a new candidate holds a confirmation back until it is checked.
  const touched = [...proposals, ...input.none]
    .map((x) => x.governmentId)
    .filter((id) => active.has(id));
  if (touched.length > 0) runs.push(refreshNoneStatusStatement(db, touched, at));
  if (runs.length > 0) await db.batch(runs);
  return { snapshotId, r2Key, duplicate: false, counts, candidateIds };
}

export interface ResearchQueueItem {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  population: number | null;
  /** Every candidate already tried, with its verdict and first reason. */
  candidates: { url: string; source: string; verdict: string; reason: string | null }[];
}

/**
 * The next governments to research: no website, not researched lately (research since withdrawn
 * does not count), most populous first.
 */
export async function researchQueue(
  db: D1Database,
  opts: { limit: number; offset?: number; now?: Date },
): Promise<ResearchQueueItem[]> {
  const limit = Math.max(1, Math.min(Math.floor(opts.limit), MAX_RESEARCH_ITEMS));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const since = new Date(
    (opts.now ?? new Date()).getTime() - RESEARCH_REPEAT_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();
  const { results } = await db
    .prepare(
      `SELECT q.*,
              (SELECT json_group_array(json_object('url', c.url, 'source', c.source,
                        'verdict', c.verdict, 'reason', json_extract(c.reasons, '$[0]')))
               FROM website_candidates c WHERE c.government_id = q.id) candidates
       FROM (SELECT g.id, g.name, g.gov_type, g.state, g.county_name, g.population
             FROM governments g ${WEBSITE_JOIN}
             WHERE g.is_active = 1 AND ${WEBSITE_STATUS_SQL} IN ('unresolved', 'none_found')
               AND NOT EXISTS (SELECT 1 FROM flow_runs f
                               WHERE f.flow = ? AND f.subject_id = g.id AND f.ran_at > ?
                                 AND NOT EXISTS (SELECT 1 FROM flow_runs x
                                                 WHERE x.flow = '${ABSENCE_WITHDRAW_FLOW}'
                                                   AND x.subject_id = g.id
                                                   AND x.status = 'withdrawn'
                                                   AND x.ran_at >= f.ran_at))
             ORDER BY g.population DESC, g.id
             LIMIT ? OFFSET ?) q
       ORDER BY q.population DESC, q.id`,
    )
    .bind(WEBSITE_RESEARCH_FLOW, since, limit, offset)
    .all<Omit<ResearchQueueItem, "candidates"> & { candidates: string | null }>();
  return results.map((r) => ({
    ...r,
    candidates: r.candidates ? (JSON.parse(r.candidates) as ResearchQueueItem["candidates"]) : [],
  }));
}

/** flow_runs.flow of a withdrawn research "none" (one row per absence withdrawn). */
export const ABSENCE_WITHDRAW_FLOW = "website_absence_withdraw";
/** Every status an ABSENCE_WITHDRAW_FLOW run can carry. */
export const ABSENCE_WITHDRAW_STATUSES = ["withdrawn"] as const;
/** Governments per withdraw request. */
export const MAX_ABSENCE_WITHDRAW = 200;

export interface AbsenceWithdrawInput {
  governmentIds: string[];
  /** Why, as a short slug (REQUEUE_REASON_RE): `wrong_none`, `site_found_by_hand`. */
  reason: string;
  /** Who withdrew it: a session link or a person's name. */
  by: string;
}

type WithdrawParsed = { ok: true; value: AbsenceWithdrawInput } | { ok: false; error: string };

/** Validates POST /admin/websites/research-absences/withdraw: {government_ids, reason, by}. */
export function parseAbsenceWithdraw(body: unknown): WithdrawParsed {
  if (!isObject(body)) return { ok: false, error: "body must be a JSON object" };
  const ids = body["government_ids"];
  const reason = body["reason"];
  const by = body["by"];
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_ABSENCE_WITHDRAW ||
    !ids.every(isGovId)
  ) {
    return { ok: false, error: `government_ids must be 1..${MAX_ABSENCE_WITHDRAW} government ids` };
  }
  if (typeof reason !== "string" || !REQUEUE_REASON_RE.test(reason)) {
    return { ok: false, error: `reason must be a short slug matching ${REQUEUE_REASON_RE}` };
  }
  if (typeof by !== "string" || by.trim() === "" || by.trim().length > 200) {
    return { ok: false, error: "by (who withdraws it: a session link or a name) is required" };
  }
  return { ok: true, value: { governmentIds: [...new Set(ids)], reason, by: by.trim() } };
}

export interface AbsenceWithdrawSummary {
  /** Research absences withdrawn now. */
  withdrawn: number;
  /** Governments with no research "none" to withdraw (never recorded, or already withdrawn). */
  skipped: string[];
  /** Of the withdrawn governments, how many website statuses changed. */
  statusChanged: number;
  /** Each withdrawn government's website status afterwards. */
  statuses: Record<string, WebsiteStatus>;
}

/**
 * Withdraws research "none"s (publisher RESEARCH_PUBLISHER) found to be wrong, so a later
 * research run looks again. Withdrawn, not deleted: each absence is renamed
 * `withdrawn_research:<id>` with who and why appended to its note, and one flow_runs row
 * (ABSENCE_WITHDRAW_FLOW) records who, why and the absence as it stood. It stops counting
 * toward the government's status (re-derived here, so a confirmed_none it supported drops back),
 * the government re-enters the research queue even if researched within RESEARCH_REPEAT_DAYS,
 * and a new research "none" can be recorded. Never touches a website: government_websites
 * changes only through refreshNoneStatus, which leaves `found` governments alone. One batch: the
 * log, the rename and the status commit together or not at all.
 */
export async function withdrawResearchAbsences(
  db: D1Database,
  input: AbsenceWithdrawInput,
  now: Date = new Date(),
): Promise<AbsenceWithdrawSummary> {
  const at = now.toISOString();
  const { results: rows } = await db
    .prepare(
      `SELECT id, government_id, source, source_ref, found_at, note FROM website_absences
       WHERE publisher = ? AND government_id IN (SELECT value FROM json_each(?))`,
    )
    .bind(RESEARCH_PUBLISHER, JSON.stringify(input.governmentIds))
    .all<{
      id: number;
      government_id: string;
      source: string;
      source_ref: string;
      found_at: string;
      note: string | null;
    }>();
  if (rows.length === 0) {
    return { withdrawn: 0, skipped: input.governmentIds, statusChanged: 0, statuses: {} };
  }
  const stamp = `[withdrawn ${at} by ${input.by}: ${input.reason}]`;
  // One batch, so one transaction, run in order: for each absence the log row first, written only
  // while the row is still a research "none" (an overlapping request that withdrew it first
  // leaves nothing to log), then the rename under the same guard, then the re-derived status.
  const writes: D1PreparedStatement[] = [];
  for (const r of rows) {
    writes.push(
      db
        .prepare(
          `INSERT INTO flow_runs (flow, subject_id, status, method, note, detail, ran_at)
           SELECT ?, ?, 'withdrawn', ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM website_absences WHERE id = ? AND publisher = ?)`,
        )
        .bind(
          ABSENCE_WITHDRAW_FLOW,
          r.government_id,
          input.by.slice(0, 200),
          input.reason,
          JSON.stringify({
            by: input.by,
            absence_id: r.id,
            publisher: RESEARCH_PUBLISHER,
            source: r.source,
            source_ref: r.source_ref,
            found_at: r.found_at,
            note: r.note,
          }),
          at,
          r.id,
          RESEARCH_PUBLISHER,
        ),
      db
        .prepare(
          `UPDATE website_absences
           SET publisher = ? || id, note = substr(COALESCE(note || ' ', '') || ?, 1, 1000)
           WHERE id = ? AND publisher = ?`,
        )
        .bind(
          `${WITHDRAWN_PUBLISHER_PREFIX}${RESEARCH_PUBLISHER}:`,
          stamp,
          r.id,
          RESEARCH_PUBLISHER,
        ),
    );
  }
  writes.push(
    refreshNoneStatusStatement(
      db,
      rows.map((r) => r.government_id),
      at,
    ),
  );
  const out = await db.batch(writes);
  const renamed = rows.filter((_, i) => (out[2 * i]?.meta?.changes ?? 0) > 0);
  const done = new Set(renamed.map((r) => r.government_id));
  const skipped = input.governmentIds.filter((id) => !done.has(id));
  if (renamed.length === 0) return { withdrawn: 0, skipped, statusChanged: 0, statuses: {} };
  const statusChanged = out.at(-1)?.meta?.changes ?? 0;
  const { results: after } = await db
    .prepare(
      `SELECT g.id, ${WEBSITE_STATUS_SQL} AS status FROM governments g ${WEBSITE_JOIN}
       WHERE g.id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify([...done]))
    .all<{ id: string; status: WebsiteStatus }>();
  return {
    withdrawn: renamed.length,
    skipped,
    statusChanged,
    statuses: Object.fromEntries(after.map((r) => [r.id, r.status])),
  };
}
