/**
 * Wikidata as a source of website candidates: items carrying a FIPS code and an official
 * website (P856). The FIPS code is the same key the Census uses, so the match is exact:
 * a 7-digit FIPS 55-3 place code (P774, "50-48400" or "5048400") is a municipality's or
 * township's fips_state + fips_place; a 5-digit county code (P882) is fips_state + fips_county.
 * Wikidata is CC0. Every match is still only a candidate: verification decides.
 * @module
 */
import { parseCsv } from "./csv.js";

export const WIKIDATA_SOURCE = "wikidata";
/** Rows shaped per load call: keeps one call well inside a Worker's query budget. */
export const WIKIDATA_LOAD_SLICE = 3000;

export interface WikidataRow {
  qid: string;
  website: string;
  /** 7-digit place GEOID or 5-digit county GEOID. */
  fips: string;
}

/** Digits only; a place code must be 7 digits, a county code 5. Anything else is dropped. */
export function normalizeFips(p774: string, p882: string): string | null {
  const place = p774.replace(/\D/g, "");
  if (place.length === 7) return place;
  const county = p882.replace(/\D/g, "");
  if (county.length === 5) return county;
  return null;
}

/** Parses the SPARQL CSV answer (columns item, website, p774, p882). */
export function parseWikidataCsv(text: string): WikidataRow[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const col = (name: string) => header.findIndex((h) => h.trim() === name);
  const [iItem, iSite, i774, i882] = ["item", "website", "p774", "p882"].map(col);
  if (iItem === undefined || iSite === undefined || iItem < 0 || iSite < 0) {
    throw new Error(`unexpected Wikidata header: ${header.join(",")}`);
  }
  const out: WikidataRow[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const qid = (r[iItem] ?? "").split("/").pop() ?? "";
    const website = (r[iSite] ?? "").trim();
    const fips = normalizeFips(
      i774 !== undefined && i774 >= 0 ? (r[i774] ?? "") : "",
      i882 !== undefined && i882 >= 0 ? (r[i882] ?? "") : "",
    );
    if (!/^Q\d+$/.test(qid) || !/^https?:\/\//i.test(website) || !fips) continue;
    const key = `${qid} ${website}`;
    if (seen.has(key)) continue; // an item with two FIPS codes appears twice
    seen.add(key);
    out.push({ qid, website, fips });
  }
  return out;
}

export class WikidataLoadError extends Error {}

export interface WikidataLoadResult {
  snapshotId: number;
  total: number;
  processed: number;
  nextOffset: number | null;
  /** Set on the final slice: governments with a Wikidata website, and new candidates. */
  matched: number;
  candidatesAdded: number;
}

const D1_MAX_PARAMS = 100;
const SRC_COLUMNS = 4;

/**
 * Shapes one slice of a stored wikidata snapshot into src_wikidata; after the last slice,
 * proposes every row whose FIPS code is a government's as a `wikidata` candidate (in SQL,
 * one pass per government level). Resumable: call again with `nextOffset` until null.
 */
export async function loadWikidataSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  snapshotId: number,
  opts: { offset?: number; limit?: number; now?: string } = {},
): Promise<WikidataLoadResult> {
  const snap = await db
    .prepare(`SELECT source, r2_key FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string; r2_key: string }>();
  if (!snap) throw new WikidataLoadError(`unknown snapshot ${snapshotId}`);
  if (snap.source !== WIKIDATA_SOURCE) {
    throw new WikidataLoadError(`snapshot ${snapshotId} is ${snap.source}, not ${WIKIDATA_SOURCE}`);
  }
  const obj = await bucket.get(snap.r2_key);
  if (!obj) throw new WikidataLoadError(`R2 object ${snap.r2_key} is missing`);
  const rows = parseWikidataCsv(await obj.text());
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = Math.max(1, Math.min(opts.limit ?? WIKIDATA_LOAD_SLICE, WIKIDATA_LOAD_SLICE));
  const slice = rows.slice(offset, offset + limit);
  const nextOffset = offset + slice.length < rows.length ? offset + slice.length : null;

  const stmts: D1PreparedStatement[] = [];
  const per = Math.floor(D1_MAX_PARAMS / SRC_COLUMNS);
  for (let i = 0; i < slice.length; i += per) {
    const c = slice.slice(i, i + per);
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO src_wikidata (snapshot_id, qid, fips, website)
           VALUES ${c.map(() => "(?,?,?,?)").join(",")}`,
        )
        .bind(...c.flatMap((r) => [snapshotId, r.qid, r.fips, r.website])),
    );
  }
  if (stmts.length > 0) await db.batch(stmts);

  const result: WikidataLoadResult = {
    snapshotId,
    total: rows.length,
    processed: slice.length,
    nextOffset,
    matched: 0,
    candidatesAdded: 0,
  };
  if (nextOffset !== null) return result;

  // Last slice: match by FIPS. CROSS JOIN pins governments as the outer table so each
  // statement scans it once and probes idx_src_wikidata_fips (~40k rows read). With a plain
  // JOIN, SQLite picks src_wikidata as outer and rescans governments per row (~600M rows).
  const now = opts.now ?? new Date().toISOString();
  const propose = (fipsExpr: string, level: string) =>
    db
      .prepare(
        `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
         SELECT g.id, w.website, 'wikidata', 'snapshot:' || w.snapshot_id || ':' || w.qid, ?
         FROM governments g CROSS JOIN src_wikidata w ON w.fips = ${fipsExpr} AND w.snapshot_id = ?
         WHERE ${level}
         ON CONFLICT (government_id, url) DO NOTHING`,
      )
      .bind(now, snapshotId);
  const counted = db
    .prepare(
      `SELECT COUNT(DISTINCT g.id) n FROM governments g CROSS JOIN src_wikidata w
         ON w.snapshot_id = ?1 AND w.fips = CASE WHEN g.gov_type = 'county'
           THEN g.fips_state || g.fips_county ELSE g.fips_state || g.fips_place END`,
    )
    .bind(snapshotId);
  const [places, counties, matched] = await db.batch([
    propose("g.fips_state || g.fips_place", "g.gov_type <> 'county'"),
    propose("g.fips_state || g.fips_county", "g.gov_type = 'county'"),
    counted,
  ]);
  result.candidatesAdded = (places?.meta?.changes ?? 0) + (counties?.meta?.changes ?? 0);
  result.matched = (matched?.results?.[0] as { n?: number } | undefined)?.n ?? 0;
  await db
    .prepare(`UPDATE source_snapshots SET row_count = ? WHERE id = ?`)
    .bind(rows.length, snapshotId)
    .run();
  return result;
}
