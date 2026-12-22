/**
 * The denominator: general-purpose governments from the Census of Governments. Rows are
 * shaped from a stored `census_gus` source snapshot and upserted by Census id. Census fields
 * are always overwritten by a newer snapshot; the website result columns never are.
 *
 * Every Census-listed website also becomes a `website_candidates` row (source `census`,
 * verdict `pending`) — the Census URL is a lead to verify, not a fact.
 * @module
 */
import { HOSTED_PAGE_REF, PROBE_PUBLISHER, PROBE_SOURCE } from "./address-probe.js";
import { STRONG_PROBE_PUBLISHER, WEBSITE_JOIN, WEBSITE_STATUS_SQL } from "./website-absence.js";

export const GOV_TYPES = ["county", "municipal", "township"] as const;
export type GovType = (typeof GOV_TYPES)[number];

/** Census UNIT_TYPE ("1 - COUNTY", "2 - MUNICIPAL", "3 - TOWNSHIP") → gov_type. */
export const CENSUS_UNIT_TYPES: Readonly<Record<string, GovType>> = {
  "1 - COUNTY": "county",
  "2 - MUNICIPAL": "municipal",
  "3 - TOWNSHIP": "township",
};

export interface GovernmentInput {
  id: string;
  census_gid: string | null;
  name: string;
  gov_type: GovType;
  state: string;
  fips_state: string | null;
  fips_county: string | null;
  fips_place: string | null;
  county_name: string | null;
  population: number | null;
  census_website: string | null;
  is_active: boolean;
}

export type ValidationResult = { ok: true; value: GovernmentInput } | { ok: false; error: string };

function optString(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

/**
 * USPS code by state FIPS code (Census). The Census GUS file's STATE column is the mailing
 * address's state, which differs from where ~45 governments are (a Kansas township with a
 * Michigan mailing address); FIPS_STATE is where the government is.
 */
export const STATE_BY_FIPS: Readonly<Record<string, string>> = {
  "01": "AL",
  "02": "AK",
  "04": "AZ",
  "05": "AR",
  "06": "CA",
  "08": "CO",
  "09": "CT",
  "10": "DE",
  "11": "DC",
  "12": "FL",
  "13": "GA",
  "15": "HI",
  "16": "ID",
  "17": "IL",
  "18": "IN",
  "19": "IA",
  "20": "KS",
  "21": "KY",
  "22": "LA",
  "23": "ME",
  "24": "MD",
  "25": "MA",
  "26": "MI",
  "27": "MN",
  "28": "MS",
  "29": "MO",
  "30": "MT",
  "31": "NE",
  "32": "NV",
  "33": "NH",
  "34": "NJ",
  "35": "NM",
  "36": "NY",
  "37": "NC",
  "38": "ND",
  "39": "OH",
  "40": "OK",
  "41": "OR",
  "42": "PA",
  "44": "RI",
  "45": "SC",
  "46": "SD",
  "47": "TN",
  "48": "TX",
  "49": "UT",
  "50": "VT",
  "51": "VA",
  "53": "WA",
  "54": "WV",
  "55": "WI",
  "56": "WY",
};

/** Validates one row posted by a loader. Strict on identity fields, lenient on optional ones. */
export function validateGovernment(input: unknown): ValidationResult {
  if (typeof input !== "object" || input === null)
    return { ok: false, error: "row must be an object" };
  const r = input as Record<string, unknown>;
  const id = optString(r["id"]);
  if (!id || !/^\d{6}$/.test(id))
    return { ok: false, error: `id must be a 6-digit Census PID6, got ${String(r["id"])}` };
  const name = optString(r["name"]);
  if (!name) return { ok: false, error: `row ${id}: name is required` };
  const govType = r["gov_type"];
  if (typeof govType !== "string" || !(GOV_TYPES as readonly string[]).includes(govType))
    return { ok: false, error: `row ${id}: gov_type must be one of ${GOV_TYPES.join(", ")}` };
  const fipsState = optString(r["fips_state"]);
  const state = (fipsState && STATE_BY_FIPS[fipsState]) || optString(r["state"]);
  if (!state || !/^[A-Z]{2}$/.test(state))
    return { ok: false, error: `row ${id}: state must be a 2-letter code` };
  const population = r["population"];
  if (
    population !== null &&
    population !== undefined &&
    (typeof population !== "number" || !Number.isInteger(population) || population < 0)
  )
    return { ok: false, error: `row ${id}: population must be a non-negative integer` };
  const isActive = r["is_active"];
  if (typeof isActive !== "boolean")
    return { ok: false, error: `row ${id}: is_active must be a boolean` };
  return {
    ok: true,
    value: {
      id,
      census_gid: optString(r["census_gid"]),
      name,
      gov_type: govType as GovType,
      state,
      fips_state: fipsState,
      fips_county: optString(r["fips_county"]),
      fips_place: optString(r["fips_place"]),
      county_name: optString(r["county_name"]),
      population: typeof population === "number" ? population : null,
      census_website: optString(r["census_website"]),
      is_active: isActive,
    },
  };
}

export class SnapshotMismatchError extends Error {}

const D1_MAX_PARAMS = 100;
const GOV_COLUMNS = 14;
const CANDIDATE_COLUMNS = 5;

function* chunk<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/**
 * Upserts a batch of validated governments shaped from `snapshotId`, which must be a
 * `census_gus` snapshot. Also seeds one pending `census` website candidate per listed URL.
 */
export async function upsertGovernments(
  db: D1Database,
  snapshotId: number,
  rows: readonly GovernmentInput[],
  now: string = new Date().toISOString(),
): Promise<{ upserted: number; candidates: number }> {
  const snap = await db
    .prepare(`SELECT source FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string }>();
  if (!snap) throw new SnapshotMismatchError(`unknown snapshot ${snapshotId}`);
  if (snap.source !== "census_gus")
    throw new SnapshotMismatchError(`snapshot ${snapshotId} is ${snap.source}, not census_gus`);
  if (rows.length === 0) return { upserted: 0, candidates: 0 };

  const stmts: D1PreparedStatement[] = [];
  for (const c of chunk(rows, Math.floor(D1_MAX_PARAMS / GOV_COLUMNS))) {
    const binds: (string | number | null)[] = [];
    for (const g of c) {
      binds.push(
        g.id,
        g.census_gid,
        g.name,
        g.gov_type,
        g.state,
        g.fips_state,
        g.fips_county,
        g.fips_place,
        g.county_name,
        g.population,
        g.census_website,
        g.is_active ? 1 : 0,
        snapshotId,
        now,
      );
    }
    stmts.push(
      db
        .prepare(
          `INSERT INTO governments (id, census_gid, name, gov_type, state, fips_state, fips_county,
             fips_place, county_name, population, census_website, is_active, snapshot_id, updated_at)
           VALUES ${c.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",")}
           ON CONFLICT (id) DO UPDATE SET
             census_gid = excluded.census_gid, name = excluded.name, gov_type = excluded.gov_type,
             state = excluded.state, fips_state = excluded.fips_state,
             fips_county = excluded.fips_county, fips_place = excluded.fips_place,
             county_name = excluded.county_name, population = excluded.population,
             census_website = excluded.census_website,
             -- A government recorded as dissolved stays inactive (dissolutions.ts).
             is_active = CASE WHEN EXISTS (SELECT 1 FROM government_dissolutions d
                                           WHERE d.government_id = governments.id)
                              THEN 0 ELSE excluded.is_active END,
             snapshot_id = excluded.snapshot_id, updated_at = excluded.updated_at`,
        )
        .bind(...binds),
    );
  }

  const withSite = rows.filter((g) => g.census_website !== null);
  for (const c of chunk(withSite, Math.floor(D1_MAX_PARAMS / CANDIDATE_COLUMNS))) {
    const binds: string[] = [];
    for (const g of c) binds.push(g.id, g.census_website!, "census", `snapshot:${snapshotId}`, now);
    stmts.push(
      db
        .prepare(
          `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
           VALUES ${c.map(() => "(?,?,?,?,?)").join(",")}
           ON CONFLICT (government_id, url) DO NOTHING`,
        )
        .bind(...binds),
    );
  }

  await db.batch(stmts);
  return { upserted: rows.length, candidates: withSite.length };
}

/** Most governments one listing returns. */
export const MAX_GOVERNMENT_LIST = 500;

export interface GovernmentListItem {
  id: string;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  population: number | null;
  website_url: string | null;
  website_status: string;
}

export interface GovernmentListFilters {
  state?: string;
  govType?: string;
  /** website_status values (unresolved | found | none_found | confirmed_none). */
  statuses?: readonly string[];
  /** Only governments the address probe has not settled (no probe absence, no guess). */
  unprobed?: boolean;
  limit: number;
  offset?: number;
}

/**
 * Active governments by state, type and website status, most populous first — the worklist
 * for bulk jobs (the address probe) and the known websites for calibrating them.
 */
export async function listGovernments(
  db: D1Database,
  f: GovernmentListFilters,
): Promise<GovernmentListItem[]> {
  const where = ["g.is_active = 1"];
  const binds: unknown[] = [];
  if (f.state) {
    where.push("g.state = ?");
    binds.push(f.state);
  }
  if (f.govType) {
    where.push("g.gov_type = ?");
    binds.push(f.govType);
  }
  if (f.statuses && f.statuses.length > 0) {
    where.push(`${WEBSITE_STATUS_SQL} IN (SELECT value FROM json_each(?))`);
    binds.push(JSON.stringify(f.statuses));
  }
  if (f.unprobed) {
    where.push(`NOT EXISTS (SELECT 1 FROM website_absences a
                            WHERE a.government_id = g.id AND a.publisher IN (?, ?))
                AND NOT EXISTS (SELECT 1 FROM website_candidates c
                                WHERE c.government_id = g.id AND c.source = ?
                                  AND COALESCE(c.source_ref, '') NOT LIKE ?)`);
    // A guess a hosted page named (website-verify.ts) is no proof the addresses were probed.
    binds.push(PROBE_PUBLISHER, STRONG_PROBE_PUBLISHER, PROBE_SOURCE, `${HOSTED_PAGE_REF}%`);
  }
  const limit = Math.max(1, Math.min(Math.floor(f.limit), MAX_GOVERNMENT_LIST));
  const offset = Math.max(0, Math.floor(f.offset ?? 0));
  const { results } = await db
    .prepare(
      `SELECT g.id, g.name, g.gov_type, g.state, g.county_name, g.population,
              w.website_url, ${WEBSITE_STATUS_SQL} AS website_status
       FROM governments g ${WEBSITE_JOIN} WHERE ${where.join(" AND ")}
       ORDER BY g.population DESC, g.id LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<GovernmentListItem>();
  return results;
}
