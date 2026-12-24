/**
 * The pages behind the directory's websites, as last checked: what scripts/website-rules-replay.mjs
 * re-judges when the website rules change. Two kinds: each found website's page,
 * and the pages an audit rejected (which must not come back). Reads only.
 * @module
 */
import { MAX_VERIFY_PAGE_CHARS } from "./essentials-verify.js";
import { ESSENTIALS_VERIFY_FLOW } from "./flow-names.js";
import { AUDIT_PREFIX } from "./website-verify.js";

/** Most stored pages one listing returns. */
export const MAX_STORED_PAGE_LIST = 1000;

export interface StoredPage {
  /** The candidate's id. */
  id: number;
  government_id: string;
  url: string;
  source: string;
  source_ref: string | null;
  http_status: number;
  final_url: string;
  /** The stored reasons (JSON). */
  reasons: string | null;
  /** 1 when an audit rejected the page; 0 when it is a government's current website. */
  audited: number;
}

const AUDITED_SQL = `(+c.verdict = 'rejected' AND c.reasons LIKE '%"${AUDIT_PREFIX}%')`;
// A website is listed whatever its candidate's latest verdict: a re-check that met a wall keeps the
// website on an inconclusive candidate. `+c.verdict` keeps SQLite on the id range (one ordered
// read per page) instead of gathering and sorting every candidate of a verdict.
const PAGE_SQL = `c.evidence_r2_key IS NOT NULL AND c.http_status IS NOT NULL AND c.final_url IS NOT NULL
  AND ((w.candidate_id = c.id AND w.status = 'found') OR ${AUDITED_SQL})`;

/** One keyset page of the stored pages, by candidate id. `next_after` is null at the end. */
export async function listStoredPages(
  db: D1Database,
  after: number,
  limit: number,
): Promise<{ items: StoredPage[]; next_after: number | null }> {
  const n = Math.max(1, Math.min(Math.floor(limit) || 1, MAX_STORED_PAGE_LIST));
  const { results } = await db
    .prepare(
      `SELECT c.id, c.government_id, c.url, c.source, c.source_ref, c.http_status, c.final_url,
              c.reasons, ${AUDITED_SQL} AS audited
       FROM website_candidates c
       JOIN governments g ON g.id = c.government_id AND g.is_active = 1
       LEFT JOIN government_websites w ON w.government_id = c.government_id
       WHERE c.id > ?1 AND ${PAGE_SQL}
       ORDER BY c.id LIMIT ?2`,
    )
    .bind(after, n)
    .all<StoredPage>();
  return { items: results, next_after: results.length === n ? results[n - 1]!.id : null };
}

/**
 * The stored page of one candidate that listStoredPages names or that is accepted (an address beside
 * the website, gov-beside.ts); null when there is none.
 */
export async function readStoredPage(
  db: D1Database,
  bucket: R2Bucket,
  id: number,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT c.evidence_r2_key AS key FROM website_candidates c
       LEFT JOIN government_websites w ON w.government_id = c.government_id
       WHERE c.id = ? AND ((${PAGE_SQL}) OR (c.verdict = 'accepted' AND c.evidence_r2_key IS NOT NULL))`,
    )
    .bind(id)
    .first<{ key: string }>();
  const object = row ? await bucket.get(row.key) : null;
  return object ? object.text() : null;
}

/** What is stored of one civic page (essential_locations), for a person to look at. */
export interface StoredLocation {
  id: number;
  government_id: string;
  category: string;
  url: string;
  verdict: string;
  verified_at: string | null;
  /** The page its verdict rests on; null when none was read. */
  page: string | null;
  /** The last page a check of it called a block, when one was kept. */
  blocked: {
    at: string;
    /** What was refused: the page, or robots.txt before it (the page was then not asked for). */
    served_for: "page" | "robots.txt";
    http_status: number | null;
    page: string | null;
  } | null;
}

/** One civic page by its location id, each stored page cut to MAX_VERIFY_PAGE_CHARS; null: no such id. */
export async function readStoredLocation(
  db: D1Database,
  bucket: R2Bucket,
  id: number,
): Promise<StoredLocation | null> {
  const row = await db
    .prepare(
      `SELECT id, government_id, category, url, verdict, verified_at, evidence_r2_key AS key
       FROM essential_locations WHERE id = ?`,
    )
    .bind(id)
    .first<Omit<StoredLocation, "page" | "blocked"> & { key: string | null }>();
  if (!row) return null;
  // By government, on idx_flow_runs_subject.
  const wall = await db
    .prepare(
      `SELECT ran_at AS at, json_extract(detail, '$.http_status') AS http_status,
              json_extract(detail, '$.wall_robots_status') AS robots_status,
              json_extract(detail, '$.wall_r2_key') AS key
       FROM flow_runs
       WHERE flow = ? AND subject_id = ? AND json_extract(detail, '$.location_id') = ?
         AND json_extract(detail, '$.wall_r2_key') IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
    )
    .bind(ESSENTIALS_VERIFY_FLOW, row.government_id, id)
    .first<{
      at: string;
      http_status: number | null;
      robots_status: number | null;
      key: string;
    }>();
  const read = async (key: string | null) => {
    const object = key === null ? null : await bucket.get(key);
    return object ? (await object.text()).slice(0, MAX_VERIFY_PAGE_CHARS) : null;
  };
  const { key, ...location } = row;
  return {
    ...location,
    page: await read(key),
    blocked: wall && {
      at: wall.at,
      served_for: wall.robots_status === null ? "page" : "robots.txt",
      http_status: wall.robots_status ?? wall.http_status,
      page: await read(wall.key),
    },
  };
}
