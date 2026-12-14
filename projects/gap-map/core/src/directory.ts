/**
 * State directories: a township association's or state agency's list of its local
 * governments with their websites (Michigan Townships Association, PSATS, in.gov/townships...).
 * One directory proposes hundreds of candidates at once, where research finds one at a time.
 *
 * The file is stored raw first (storeUploadedSnapshot, source `directory_<slug>`); a script
 * parses it into rows of name + county + website (each directory's format differs, so parsing
 * stays in the script); loadDirectoryRows matches each row to exactly one government of that
 * state and county and inserts a `directory` candidate (source_ref `snapshot:<id>:<row ref>`).
 * The cron verifies them like any other; acceptOnSource treats a directory listing like
 * research (website-verify.ts).
 *
 * A row with an empty website is the directory listing that government without one: it is
 * recorded as an absence (website-absence.ts, publisher = the snapshot's source), one of the
 * two independent voices that confirm a government has no website. The load reports how many
 * such rows name a government whose website we already verified (`contradicted`): how far that
 * directory's blanks can be trusted.
 * @module
 */
import { sha256Hex } from "./sources.js";
import { putWithRetry } from "./r2-put.js";
import {
  absenceStatement,
  refreshNoneStatusStatement,
  WEBSITE_JOIN,
  WEBSITE_STATUS_SQL,
} from "./website-absence.js";
import { nameForms, normalizeText, type GovernmentIdentity } from "./website-assess.js";
import { normalizeCandidateUrl } from "./website-verify.js";

export const DIRECTORY_SOURCE = "directory";
/** source_snapshots.source of a directory file: `directory_<slug>`, e.g. directory_mi_townships. */
export const DIRECTORY_SLUG_RE = /^[a-z]{2}_[a-z0-9_]{2,40}$/;
/** Rows per request: one request stays well inside a Worker's limits. */
export const MAX_DIRECTORY_ROWS = 500;
/** Every outcome a directory row can have. */
export const DIRECTORY_OUTCOMES = [
  "proposed",
  "duplicate",
  "absent", // listed without a website: absence recorded
  "absent_duplicate", // listed without a website, already recorded from this directory
  "ambiguous",
  "unmatched",
  "invalid_url",
] as const;
export type DirectoryOutcome = (typeof DIRECTORY_OUTCOMES)[number];

export interface DirectoryRow {
  /** As the directory writes it: "Washington Township", "Town of Lisbon". */
  name: string;
  /**
   * County the government is in, to tell same-named places apart. Empty when the directory gives
   * none: the row then matches only a name no other government in the state shares.
   */
  county: string;
  /** Empty when the directory lists the government without a website. */
  website: string;
  /** The directory's own id or page for this entry, kept in source_ref. */
  ref?: string;
}

export interface DirectoryGovernment extends GovernmentIdentity {
  id: string;
  county_name: string | null;
  website_status?: string;
}

/** "ALLEN", "Allen County", "St. Joseph Co." → "allen" / "st joseph". */
export function countyKey(county: string): string {
  // Spaces dropped: Census writes "DE KALB" and "LA SALLE", directories "DeKalb" and "LaSalle".
  return normalizeText(county)
    .replace(/ (?:county|parish|co|borough)\s*$/, " ")
    .replace(/ /g, "");
}

/** One spelling for both sides: "Twp" is "township", "Charter" is dropped, spaces removed. */
function nameKey(text: string): string {
  return normalizeText(text)
    .replace(/ twp /g, " township ")
    .replace(/ charter /g, " ")
    .replace(/ /g, "");
}

/** "Albion Township" and "Township of Albion" as one exact key: "townshipofalbion". */
function exactKey(text: string): string {
  const n = normalizeText(text)
    .replace(/ twp /g, " township ")
    .replace(/ charter /g, " ")
    .trim();
  const m = /^(.+) (township|town|city|village|borough|county|parish)$/.exec(n);
  return (m ? `${m[2]} of ${m[1]}` : n).replace(/ /g, "");
}

/** Lookup keys for one government: "<county>|<name form>". */
function governmentKeys(g: DirectoryGovernment): string[] {
  if (!g.county_name) return [];
  const county = countyKey(g.county_name);
  const forms = nameForms(g);
  // A municipality also answers to its bare name ("Alliance"), for directories that list
  // names alone; counties and townships do not, so "Adams" never means Adams County.
  const bare = g.gov_type === "municipal" ? forms.names : [];
  const keys = new Set<string>([...forms.phrases, g.name, ...bare].map(nameKey));
  return [...keys].map((k) => `${county}|${k}`);
}

/**
 * An office or page named after a government's name: "Harvey Township Board", "Lee Township
 * Trustees", "Brunswick Township Information" (kanabeccounty.org).
 */
const OFFICE_TAIL_RE =
  /\s+(?:board of (?:trustees|supervisors)|board|trustees?|supervisors|information|info)\s*$/i;

/** A city in several counties is listed as "Adair, Guthrie" (or "A and B", "A/B"). */
function rowCounties(row: DirectoryRow): string[] {
  const counties = row.county
    .split(/,|\/| and | & /)
    .map(countyKey)
    .filter((c) => c.length > 0);
  return counties.length > 0 ? counties : ["*"];
}

/** Lookup keys for one directory row, same shape: one per county it names. */
function rowKeys(row: DirectoryRow): string[] {
  return rowCounties(row).map((c) => `${c}|${nameKey(row.name)}`);
}

export type DirectoryMatch =
  | { kind: "matched"; governmentId: string }
  | { kind: "ambiguous"; governmentIds: string[] }
  | { kind: "unmatched" };

/** Indexes one state's governments by county + name for matchDirectoryRow. */
export function indexDirectoryGovernments(
  govs: readonly DirectoryGovernment[],
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const add = (k: string, id: string) => {
    const ids = index.get(k);
    if (!ids) index.set(k, [id]);
    else if (!ids.includes(id)) ids.push(id);
  };
  for (const g of govs) {
    for (const k of governmentKeys(g)) {
      add(k, g.id);
      // State-wide, for directories that give no county; a name shared by two governments
      // anywhere in the state stays ambiguous there.
      add(`*|${k.slice(k.indexOf("|") + 1)}`, g.id);
    }
    // The Census name itself, to settle a tie: "TOWN OF ALBION" and "TOWNSHIP OF ALBION" in
    // the same county both answer to "town of albion" (Census types NY/WI towns as townships).
    if (g.county_name) add(`exact:${countyKey(g.county_name)}|${exactKey(g.name)}`, g.id);
  }
  return index;
}

/**
 * A row matches when its county + name names exactly one government, or, when it names
 * several, exactly one of them has that name as its Census name.
 */
export function matchDirectoryRow(row: DirectoryRow, index: Map<string, string[]>): DirectoryMatch {
  const ids = new Set<string>();
  for (const k of rowKeys(row)) for (const id of index.get(k) ?? []) ids.add(id);
  if (ids.size === 1) return { kind: "matched", governmentId: [...ids][0]! };
  if (ids.size === 0) {
    // A county page lists a township by its board: "Harvey Township Board" (Meeker County, MN).
    const withoutOffice = row.name.replace(OFFICE_TAIL_RE, "");
    if (withoutOffice !== row.name) {
      const bare = matchDirectoryRow({ ...row, name: withoutOffice }, index);
      if (bare.kind === "matched") return bare;
    }
    // Census and the directory often disagree on city/town/village ("City of Alba" is
    // Census's TOWN OF ALBA): retry with the municipal type word dropped, which matches a
    // municipality's bare name only.
    const bareName = row.name.replace(
      /^\s*(?:city|town|village) of\s+|\s+(?:city|town|village)\s*$/i,
      "",
    );
    if (bareName !== row.name) {
      const bare = matchDirectoryRow({ ...row, name: bareName }, index);
      if (bare.kind === "matched") return bare;
    }
  }
  if (ids.size > 1) {
    const exact = [
      ...new Set(
        rowCounties(row).flatMap((c) => index.get(`exact:${c}|${exactKey(row.name)}`) ?? []),
      ),
    ].filter((id) => ids.has(id));
    if (exact.length === 1) return { kind: "matched", governmentId: exact[0]! };
    return { kind: "ambiguous", governmentIds: [...ids] };
  }
  return { kind: "unmatched" };
}

export interface UploadedSnapshot {
  snapshotId: number;
  r2Key: string;
  sha256: string;
  bytes: number;
  duplicate: boolean;
}

/**
 * Stores a source file that a script downloaded (a directory the Worker cannot page through
 * itself) byte for byte in R2 and registers it. An identical file of the same source is not
 * stored twice.
 */
export async function storeUploadedSnapshot(
  db: D1Database,
  bucket: R2Bucket,
  input: { source: string; sourceUrl: string; filename: string; contentType: string },
  data: ArrayBuffer,
  now: Date = new Date(),
): Promise<UploadedSnapshot> {
  const sha256 = await sha256Hex(data);
  const seen = await db
    .prepare(`SELECT id, r2_key FROM source_snapshots WHERE source = ? AND sha256 = ?`)
    .bind(input.source, sha256)
    .first<{ id: number; r2_key: string }>();
  if (seen) {
    return {
      snapshotId: seen.id,
      r2Key: seen.r2_key,
      sha256,
      bytes: data.byteLength,
      duplicate: true,
    };
  }
  const at = now.toISOString();
  const day = `sources/${input.source}/${at.slice(0, 10)}`;
  let r2Key = `${day}/${input.filename}`;
  // A stored file is never overwritten: a different file of the same name the same day (an
  // empty fetch, then a fixed one) is stored beside it, under its hash. Writing first and
  // failing on the unique r2_key replaced Georgia's first file (2026-10-11).
  const taken = await db
    .prepare(`SELECT 1 FROM source_snapshots WHERE r2_key = ?`)
    .bind(r2Key)
    .first();
  if (taken) r2Key = `${day}/${sha256.slice(0, 12)}-${input.filename}`;
  // R2's internal error (10001) is tried once more, then a 503 to the caller (r2-put.ts).
  await putWithRetry(bucket, r2Key, data, {
    httpMetadata: { contentType: input.contentType },
    customMetadata: { sourceUrl: input.sourceUrl, sha256, fetchedAt: at },
  });
  const row = await db
    .prepare(
      `INSERT INTO source_snapshots (source, source_url, r2_key, sha256, bytes, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(input.source, input.sourceUrl, r2Key, sha256, data.byteLength, at)
    .first<{ id: number }>();
  return { snapshotId: row!.id, r2Key, sha256, bytes: data.byteLength, duplicate: false };
}

export class DirectoryLoadError extends Error {}

export interface DirectoryLoadResult {
  snapshotId: number;
  counts: Record<DirectoryOutcome, number>;
  /**
   * Rows listing a government without a website when we have verified one for it: the
   * directory's blanks are stale for these (recorded anyway; a found website always wins).
   */
  contradicted: number;
  /** Governments whose website_status changed (none_found / confirmed_none / back). */
  statusChanged: number;
  /** A few rows that matched nothing or more than one government, to tune the parser. */
  samples: { outcome: DirectoryOutcome; row: string }[];
}

/**
 * Matches one batch of parsed rows to the snapshot's state and proposes each matched website.
 * Rows are re-sent safely: a candidate already proposed is a duplicate.
 */
export async function loadDirectoryRows(
  db: D1Database,
  snapshotId: number,
  rows: readonly DirectoryRow[],
  now: Date = new Date(),
): Promise<DirectoryLoadResult> {
  const snap = await db
    .prepare(`SELECT source FROM source_snapshots WHERE id = ?`)
    .bind(snapshotId)
    .first<{ source: string }>();
  if (!snap) throw new DirectoryLoadError(`unknown snapshot ${snapshotId}`);
  const slug = snap.source.startsWith("directory_") ? snap.source.slice("directory_".length) : "";
  if (!DIRECTORY_SLUG_RE.test(slug)) {
    throw new DirectoryLoadError(`snapshot ${snapshotId} is ${snap.source}, not a directory`);
  }
  const state = slug.slice(0, 2).toUpperCase();
  const { results: govs } = await db
    .prepare(
      `SELECT g.id, g.name, g.gov_type, g.state, g.county_name,
              ${WEBSITE_STATUS_SQL} AS website_status
       FROM governments g ${WEBSITE_JOIN} WHERE g.state = ? AND g.is_active = 1`,
    )
    .bind(state)
    .all<DirectoryGovernment>();
  const index = indexDirectoryGovernments(govs);
  const statusOf = new Map(govs.map((g) => [g.id, g.website_status]));

  const counts = Object.fromEntries(DIRECTORY_OUTCOMES.map((o) => [o, 0])) as Record<
    DirectoryOutcome,
    number
  >;
  const samples: DirectoryLoadResult["samples"] = [];
  const note = (outcome: DirectoryOutcome, row: DirectoryRow) => {
    counts[outcome]++;
    const quiet: DirectoryOutcome[] = ["proposed", "duplicate", "absent", "absent_duplicate"];
    if (!quiet.includes(outcome) && samples.length < 20) {
      samples.push({ outcome, row: `${row.name} (${row.county}) ${row.website}` });
    }
  };
  const at = now.toISOString();
  const sourceRef = (row: DirectoryRow) =>
    `snapshot:${snapshotId}${row.ref ? `:${row.ref.slice(0, 200)}` : ""}`;
  const inserts: { row: DirectoryRow; absent: boolean; stmt: D1PreparedStatement }[] = [];
  const matched = new Set<string>();
  let contradicted = 0;
  for (const row of rows) {
    if (row.website.trim() === "") {
      const m = matchDirectoryRow(row, index);
      if (m.kind !== "matched") {
        note(m.kind, row);
        continue;
      }
      matched.add(m.governmentId);
      if (statusOf.get(m.governmentId) === "found") contradicted++;
      inserts.push({
        row,
        absent: true,
        stmt: absenceStatement(
          db,
          {
            governmentId: m.governmentId,
            source: DIRECTORY_SOURCE,
            publisher: snap.source,
            sourceRef: sourceRef(row),
          },
          at,
        ),
      });
      continue;
    }
    const url = normalizeCandidateUrl(row.website);
    if (!url || !/^https?:\/\//i.test(url)) {
      note("invalid_url", row);
      continue;
    }
    const m = matchDirectoryRow(row, index);
    if (m.kind !== "matched") {
      note(m.kind, row);
      continue;
    }
    matched.add(m.governmentId);
    inserts.push({
      row,
      absent: false,
      stmt: db
        .prepare(
          `INSERT INTO website_candidates (government_id, url, source, source_ref, found_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT (government_id, url) DO NOTHING RETURNING id`,
        )
        .bind(m.governmentId, url, DIRECTORY_SOURCE, sourceRef(row), at),
    });
  }
  if (inserts.length === 0) return { snapshotId, counts, contradicted, statusChanged: 0, samples };
  // Status last, in the same batch: it reads the absences and candidates just written.
  const written = await db.batch([
    ...inserts.map((i) => i.stmt),
    refreshNoneStatusStatement(db, [...matched], at),
  ]);
  inserts.forEach((i, n) => {
    const added = (written[n]?.results ?? []).length > 0;
    if (i.absent) note(added ? "absent" : "absent_duplicate", i.row);
    else note(added ? "proposed" : "duplicate", i.row);
  });
  const statusChanged = written[inserts.length]?.meta?.changes ?? 0;
  return { snapshotId, counts, contradicted, statusChanged, samples };
}

/** Validates the rows of a load request. */
export function parseDirectoryRows(
  raw: unknown,
): { ok: true; rows: DirectoryRow[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "rows must be an array" };
  if (raw.length > MAX_DIRECTORY_ROWS) {
    return { ok: false, error: `at most ${MAX_DIRECTORY_ROWS} rows per request` };
  }
  const rows: DirectoryRow[] = [];
  for (const [i, r] of (raw as unknown[]).entries()) {
    const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
    const { name, county, website, ref } = o;
    if (typeof name !== "string" || typeof county !== "string" || typeof website !== "string") {
      return { ok: false, error: `rows[${i}]: name, county and website are required strings` };
    }
    rows.push({
      name: name.slice(0, 200),
      county: county.slice(0, 100),
      website: website.slice(0, 2000),
      ...(typeof ref === "string" && ref ? { ref } : {}),
    });
  }
  return { ok: true, rows };
}
