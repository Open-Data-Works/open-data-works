// The release export: one row per government with its website and where each civic essential
// lives on it, for the public CSV + Parquet files (docs/release-checklist.md).
//
// Read-only. `releaseExportPage` reads one keyset page from D1 (two SELECTs); the rest is pure
// shaping, checking and counting, used by GET /admin/export/page and scripts/export-release.mjs.
//
// What is left out on purpose: candidate and location ids, source_ref (an `ai` candidate's is a
// private session link), evidence keys (a private bucket), and anything about people. Every URL
// in a row must be a plain http(s) URL with no user info, so a mailto: or an embedded login can
// never reach the files (checkReleaseRow).

import { WEBSITE_CHECKS, websiteCheck } from "./website-check.js";
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import { ESSENTIAL_STATUSES } from "./essentials-crawl.js";
import {
  DIRECTORY_ANSWERS,
  DIRECTORY_ANSWER_MEANINGS,
  NOT_FOUND_REPEAT_DAYS,
  headlineText,
  answerSplit,
  directoryAnswer,
  emptyAnswerCounts,
  notFoundJoin,
  notFoundSince,
  type AnswerCounts,
  type AnswerSplit,
  type DirectoryAnswer,
} from "./directory-answers.js";
import { isMeetingPlatformId, locatedMeetingPlatforms } from "./meeting-platforms.js";
import { WEBSITE_STATUSES } from "./website-absence.js";
import type { WebsiteStatus } from "./website-absence.js";
import { receiptPath } from "./trust.js";
import type { VendorCategory } from "./vendors.js";

/** Bumped when a column is renamed or removed (adding one at the end is not a break). */
export const RELEASE_SCHEMA_VERSION = 1;

/** Largest page GET /admin/export/page returns. */
export const RELEASE_PAGE_MAX = 1000;

/** Essential statuses a release row can carry (`stale` is folded into `unresolved`). */
export const RELEASE_ESSENTIAL_STATUSES = ESSENTIAL_STATUSES.filter((s) => s !== "stale");
export type ReleaseEssentialStatus = (typeof RELEASE_ESSENTIAL_STATUSES)[number];

const GOVERNMENT_COLUMNS = [
  "government_id",
  "census_gid",
  "name",
  "gov_type",
  "state",
  "county_name",
  "fips_state",
  "fips_county",
  "fips_place",
  "population",
  "is_active",
  "website_status",
  "website_url",
  "website_source",
  "website_last_verified",
] as const;

const essentialColumns = (c: VendorCategory) =>
  [`${c}_status`, `${c}_url`, `${c}_last_verified`] as const;

/**
 * The directory's answer per government (rulings/directory-not-found v2, section 6), at the end
 * so earlier columns keep their places: the status (DIRECTORY_ANSWERS), and for not_found the
 * search date and the receipt path of the record of what was checked.
 */
export const ANSWER_COLUMNS = [
  "directory_status",
  "not_found_searched_at",
  "not_found_record",
] as const;

/** The platform the government's meetings are on (meeting-platforms.ts), empty when not known. */
export const MEETINGS_PLATFORM_COLUMN = "meetings_platform";
/** What the check behind the website did (WEBSITE_CHECKS, website-check.ts); set when found. */
export const WEBSITE_CHECK_COLUMN = "website_check";

/** The release file's columns, in order. Essentials columns follow ESSENTIAL_CATEGORIES. */
export const RELEASE_COLUMNS: readonly string[] = [
  ...GOVERNMENT_COLUMNS,
  ...ESSENTIAL_CATEGORIES.flatMap(essentialColumns),
  ...ANSWER_COLUMNS,
  MEETINGS_PLATFORM_COLUMN,
  WEBSITE_CHECK_COLUMN,
];

const INTEGER_COLUMNS: ReadonlySet<string> = new Set(["population", "is_active"]);

/** Column types for typed formats (Parquet): every column is text except these integers. */
export function releaseColumnType(column: string): "integer" | "string" {
  return INTEGER_COLUMNS.has(column) ? "integer" : "string";
}

export type ReleaseValue = string | number | null;
export type ReleaseRow = Record<string, ReleaseValue>;

export class ReleaseExportError extends Error {
  override name = "ReleaseExportError";
}

/** One government as the page query reads it. */
export interface ReleaseGovernmentRow {
  government_id: string;
  census_gid: string | null;
  name: string;
  gov_type: string;
  state: string;
  county_name: string | null;
  fips_state: string | null;
  fips_county: string | null;
  fips_place: string | null;
  population: number | null;
  is_active: number;
  website_status: string;
  website_url: string | null;
  candidate_source: string | null;
  candidate_verdict: string | null;
  candidate_verified_at: string | null;
  candidate_reasons: string | null;
  candidate_http_status: number | null;
  /** The latest counting not_found run (directory-answers.ts), when there is one. */
  not_found_run_id: number | null;
  /** When that search ran (the record's searched_at, else the run's time). */
  not_found_searched_at: string | null;
}

/** One government_essentials row keyed to the government's current found website. */
export interface ReleaseEssentialRow {
  government_id: string;
  category: string;
  status: string;
  location_url: string | null;
  location_verified_at: string | null;
}

/** Data issues seen while shaping; they do not stop the export but are reported in the manifest. */
export interface ReleaseWarnings {
  /** Found websites whose candidate is not `accepted`. Should be empty. */
  found_not_accepted: string[];
  /** `found` essentials with no confirmed location, exported as `unresolved`. Should be empty. */
  essential_found_without_location: string[];
}

export const emptyWarnings = (): ReleaseWarnings => ({
  found_not_accepted: [],
  essential_found_without_location: [],
});

/**
 * Builds release rows from one page of governments and their current essentials. Website fields
 * are set only for a found website. Essentials apply only to a government with a found website:
 * with one, a category with no current row is `unresolved`, a `stale` row is `unresolved`, and
 * url/last_verified are set only for `found`; without one, all three are empty. `platforms` is the
 * registry id of each government's meeting platform (locatedMeetingPlatforms), where it has one.
 */
export function shapeReleaseRows(
  governments: readonly ReleaseGovernmentRow[],
  essentials: readonly ReleaseEssentialRow[],
  warnings: ReleaseWarnings = emptyWarnings(),
  platforms: ReadonlyMap<string, string> = new Map(),
): ReleaseRow[] {
  const byGov = new Map<string, Map<string, ReleaseEssentialRow>>();
  for (const e of essentials) {
    let m = byGov.get(e.government_id);
    if (!m) {
      m = new Map<string, ReleaseEssentialRow>();
      byGov.set(e.government_id, m);
    }
    m.set(e.category, e);
  }
  return governments.map((g) => {
    const found = g.website_status === "found";
    const answer = directoryAnswer(
      g.is_active === 1,
      g.website_status,
      g.not_found_run_id !== null,
    );
    if (found && g.candidate_verdict !== "accepted")
      warnings.found_not_accepted.push(g.government_id);
    const row: ReleaseRow = {
      government_id: g.government_id,
      census_gid: g.census_gid,
      name: g.name,
      gov_type: g.gov_type,
      state: g.state,
      county_name: g.county_name,
      fips_state: g.fips_state,
      fips_county: g.fips_county,
      fips_place: g.fips_place,
      population: g.population,
      is_active: g.is_active,
      website_status: g.website_status,
      website_url: found ? g.website_url : null,
      website_source: found ? g.candidate_source : null,
      website_last_verified: found ? g.candidate_verified_at : null,
    };
    const mine = byGov.get(g.government_id);
    for (const c of ESSENTIAL_CATEGORIES) {
      const [statusCol, urlCol, verifiedCol] = essentialColumns(c);
      let status: string | null = null;
      let url: string | null = null;
      let verified: string | null = null;
      if (found) {
        const e = mine?.get(c);
        status = !e || e.status === "stale" ? "unresolved" : e.status;
        if (status === "found") {
          if (e?.location_url) {
            url = e.location_url;
            verified = e.location_verified_at;
          } else {
            warnings.essential_found_without_location.push(`${g.government_id}:${c}`);
            status = "unresolved";
          }
        }
      }
      row[statusCol] = status;
      row[urlCol] = url;
      row[verifiedCol] = verified;
    }
    row.directory_status = answer;
    row.not_found_searched_at = answer === "not_found" ? g.not_found_searched_at : null;
    row.not_found_record =
      answer === "not_found" && g.not_found_run_id !== null
        ? receiptPath("search", g.not_found_run_id)
        : null;
    row[MEETINGS_PLATFORM_COLUMN] = found ? (platforms.get(g.government_id) ?? null) : null;
    row[WEBSITE_CHECK_COLUMN] =
      found && g.candidate_verdict !== null
        ? websiteCheck({ reasons: g.candidate_reasons, http_status: g.candidate_http_status })
        : null;
    return row;
  });
}

function checkUrl(v: ReleaseValue | undefined, where: string): void {
  if (v === null || v === undefined) return;
  let u: URL;
  try {
    u = new URL(String(v));
  } catch {
    throw new ReleaseExportError(`${where}: not a URL: ${String(v)}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new ReleaseExportError(`${where}: only http(s) URLs may be exported, got ${u.protocol}`);
  if (u.username || u.password) throw new ReleaseExportError(`${where}: URL carries user info`);
}

const WEBSITE_STATUS_SET: ReadonlySet<string> = new Set(WEBSITE_STATUSES);
const WEBSITE_CHECK_SET: ReadonlySet<string> = new Set(WEBSITE_CHECKS);
const ANSWER_SET: ReadonlySet<string> = new Set(DIRECTORY_ANSWERS);
const SEARCH_RECORD_RE = /^\/receipts\/search\/\d{1,10}$/;
const ESSENTIAL_STATUS_SET: ReadonlySet<string> = new Set(RELEASE_ESSENTIAL_STATUSES);

/**
 * Checks one row before it is written: exactly the release columns, a non-empty id, known
 * statuses, integers where typed, safe URLs, and urls set exactly when the status is found.
 */
export function checkReleaseRow(row: unknown, where: string): ReleaseRow {
  if (typeof row !== "object" || row === null || Array.isArray(row))
    throw new ReleaseExportError(`${where}: not an object`);
  const r = row as Record<string, unknown>;
  const want = new Set(RELEASE_COLUMNS);
  const extra = Object.keys(r).filter((k) => !want.has(k));
  if (extra.length)
    throw new ReleaseExportError(`${where}: unexpected column(s) ${extra.join(", ")}`);
  for (const c of RELEASE_COLUMNS) {
    const v = r[c];
    if (v === undefined) throw new ReleaseExportError(`${where}: missing column ${c}`);
    if (v === null) continue;
    const ok =
      releaseColumnType(c) === "integer"
        ? typeof v === "number" && Number.isInteger(v)
        : typeof v === "string";
    if (!ok) throw new ReleaseExportError(`${where}: column ${c} has the wrong type`);
  }
  const out = r as ReleaseRow;
  if (typeof out.government_id !== "string" || out.government_id === "")
    throw new ReleaseExportError(`${where}: government_id must be non-empty text`);
  const at = `${where} (government ${out.government_id})`;
  if (!WEBSITE_STATUS_SET.has(String(out.website_status)))
    throw new ReleaseExportError(`${at}: unknown website_status ${String(out.website_status)}`);
  if ((out.website_status === "found") !== (out.website_url !== null))
    throw new ReleaseExportError(`${at}: website_url must be set exactly when status is found`);
  checkUrl(out.website_url, `${at} website_url`);
  for (const c of ESSENTIAL_CATEGORIES) {
    const [statusCol, urlCol] = essentialColumns(c);
    const s = out[statusCol];
    if (out.website_status === "found" ? !ESSENTIAL_STATUS_SET.has(String(s)) : s !== null)
      throw new ReleaseExportError(`${at}: ${statusCol} ${String(s)} is not valid here`);
    if ((s === "found") !== (out[urlCol] !== null))
      throw new ReleaseExportError(`${at}: ${urlCol} must be set exactly when status is found`);
    checkUrl(out[urlCol], `${at} ${urlCol}`);
  }
  // The website cell is never blank without a status saying why (ruling v2, section 6).
  const answer = out.directory_status;
  if (!ANSWER_SET.has(String(answer)))
    throw new ReleaseExportError(`${at}: unknown directory_status ${String(answer)}`);
  const notFound = answer === "not_found";
  if (directoryAnswer(out.is_active === 1, String(out.website_status), notFound) !== answer)
    throw new ReleaseExportError(
      `${at}: directory_status ${String(answer)} does not follow website_status ${String(out.website_status)}`,
    );
  // A dissolved government keeps the website it had (its status says why it is not counted).
  if (
    answer === "website"
      ? out.website_url === null
      : out.website_url !== null && answer !== "dissolved"
  )
    throw new ReleaseExportError(`${at}: website_url must be set exactly when status is website`);
  if (
    notFound !== (out.not_found_searched_at !== null) ||
    notFound !== (out.not_found_record !== null)
  )
    throw new ReleaseExportError(
      `${at}: not_found_searched_at and not_found_record must be set exactly when status is not_found`,
    );
  if (notFound) {
    if (Number.isNaN(Date.parse(String(out.not_found_searched_at))))
      throw new ReleaseExportError(`${at}: not_found_searched_at is not a date`);
    if (!SEARCH_RECORD_RE.test(String(out.not_found_record)))
      throw new ReleaseExportError(`${at}: not_found_record is not a search receipt path`);
  }
  const platform = out[MEETINGS_PLATFORM_COLUMN];
  if (platform !== null && (out.website_status !== "found" || !isMeetingPlatformId(platform)))
    throw new ReleaseExportError(`${at}: meetings_platform ${String(platform)} is not valid here`);
  // Set with the date it explains: both come from the website's candidate.
  const check = out[WEBSITE_CHECK_COLUMN];
  if (check === null ? out.website_last_verified !== null : !WEBSITE_CHECK_SET.has(String(check)))
    throw new ReleaseExportError(`${at}: website_check ${String(check)} is not valid here`);
  if (check !== null && out.website_status !== "found")
    throw new ReleaseExportError(`${at}: website_check must be empty when no website is found`);
  return out;
}

/** Merges checked pages, refusing a government that appears twice; sorted by id. */
export function mergeReleaseRows(pages: readonly (readonly unknown[])[]): ReleaseRow[] {
  const seen = new Set<string>();
  const rows: ReleaseRow[] = [];
  pages.forEach((page, p) =>
    page.forEach((raw, i) => {
      const row = checkReleaseRow(raw, `page ${p + 1} row ${i + 1}`);
      const id = row.government_id as string;
      if (seen.has(id)) throw new ReleaseExportError(`government ${id} appears twice`);
      seen.add(id);
      rows.push(row);
    }),
  );
  return rows.sort((a, b) => ((a.government_id as string) < (b.government_id as string) ? -1 : 1));
}

function csvCell(v: ReleaseValue): string {
  if (v === null) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV: a header line, CRLF line ends, fields quoted only when needed, null as empty. */
export function toReleaseCsv(rows: readonly ReleaseRow[]): string {
  const lines = [RELEASE_COLUMNS.join(",")];
  for (const r of rows) lines.push(RELEASE_COLUMNS.map((c) => csvCell(r[c] ?? null)).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

export interface ReleaseCounts {
  governments: number;
  active: number;
  /** Every government (active or not: the ruling's one base) by directory_status. */
  directory_status: Record<DirectoryAnswer, number>;
  /** Active governments by website status. */
  website_status: Record<WebsiteStatus, number>;
  /** Active governments with a found website: per category, how many have each status. */
  essentials: Record<string, Record<ReleaseEssentialStatus, number>>;
}

export function countRelease(rows: readonly ReleaseRow[]): ReleaseCounts {
  const website_status = Object.fromEntries(WEBSITE_STATUSES.map((s) => [s, 0])) as Record<
    WebsiteStatus,
    number
  >;
  const essentials = Object.fromEntries(
    ESSENTIAL_CATEGORIES.map((c) => [
      c,
      Object.fromEntries(RELEASE_ESSENTIAL_STATUSES.map((s) => [s, 0])),
    ]),
  ) as Record<string, Record<ReleaseEssentialStatus, number>>;
  const directory_status = emptyAnswerCounts().governments;
  let active = 0;
  for (const r of rows) {
    directory_status[r.directory_status as DirectoryAnswer]++;
    if (r.is_active !== 1) continue;
    active++;
    website_status[r.website_status as WebsiteStatus]++;
    if (r.website_status !== "found") continue;
    for (const c of ESSENTIAL_CATEGORIES) {
      const counts = essentials[c] as Record<ReleaseEssentialStatus, number>;
      counts[r[`${c}_status`] as ReleaseEssentialStatus]++;
    }
  }
  return { governments: rows.length, active, directory_status, website_status, essentials };
}

export interface ReleaseCoverage {
  /**
   * The directory's answers on one base, every government in the file (ruling v2, section 4),
   * by count and by population. The `resolved` fields below are the older, active-only measure.
   */
  answered_by_count: AnswerSplit;
  answered_by_population: AnswerSplit;
  active: number;
  /** Active governments whose website question is answered: a website found, or confirmed none. */
  resolved: number;
  resolved_share_by_count: number | null;
  population_active: number;
  population_resolved: number;
  resolved_share_by_population: number | null;
}

const ratio = (n: number, d: number): number | null =>
  d > 0 ? Math.round((n / d) * 1e6) / 1e6 : null;

/**
 * Directory coverage over active governments, by count and by population (a null population
 * counts as 0). "Resolved" is website_status found or confirmed_none; the other two statuses
 * (unresolved, none_found) are still open work.
 */
export function releaseCoverage(rows: readonly ReleaseRow[]): ReleaseCoverage {
  const answers: AnswerCounts = emptyAnswerCounts();
  for (const r of rows) {
    const a = r.directory_status as DirectoryAnswer;
    answers.governments[a]++;
    answers.population[a] += Number(r.population ?? 0) || 0;
  }
  let active = 0;
  let resolved = 0;
  let popActive = 0;
  let popResolved = 0;
  for (const r of rows) {
    if (r.is_active !== 1) continue;
    const pop = Number(r.population ?? 0) || 0;
    active++;
    popActive += pop;
    if (r.website_status === "found" || r.website_status === "confirmed_none") {
      resolved++;
      popResolved += pop;
    }
  }
  return {
    answered_by_count: answerSplit(answers.governments),
    answered_by_population: answerSplit(answers.population),
    active,
    resolved,
    resolved_share_by_count: ratio(resolved, active),
    population_active: popActive,
    population_resolved: popResolved,
    resolved_share_by_population: ratio(popResolved, popActive),
  };
}

export interface ReleaseFile {
  name: string;
  bytes: number;
  sha256: string;
}

/** manifest.json: what the release is, its columns, its counts, and each file's checksum. */
export function buildReleaseManifest(input: {
  version: string;
  generatedAt: string;
  rows: readonly ReleaseRow[];
  files: readonly ReleaseFile[];
  warnings: ReleaseWarnings;
}): Record<string, unknown> {
  return {
    dataset: "Open Data Works: U.S. local government websites and civic essentials",
    version: input.version,
    schema_version: RELEASE_SCHEMA_VERSION,
    generated_at: input.generatedAt,
    licenses: {
      website_columns: "CC0-1.0",
      other_columns: "CC-BY-4.0",
      details: "DATA-LICENSE.md",
    },
    columns: RELEASE_COLUMNS.map((name) => ({ name, type: releaseColumnType(name) })),
    counts: countRelease(input.rows),
    coverage: releaseCoverage(input.rows),
    warnings: {
      found_not_accepted: input.warnings.found_not_accepted.length,
      essential_found_without_location: input.warnings.essential_found_without_location.length,
    },
    files: input.files.map((f) => ({ ...f, rows: input.rows.length })),
  };
}

/**
 * One keyset page of release rows: governments with id > `after`, by id, at most `limit`
 * (clamped to 1..RELEASE_PAGE_MAX). `next_after` is the last id, null when the page was short
 * (the last one). Read-only.
 */
export async function releaseExportPage(
  db: D1Database,
  after: string,
  limit: number,
  now: Date = new Date(),
): Promise<{ rows: ReleaseRow[]; warnings: ReleaseWarnings; next_after: string | null }> {
  const n = Math.max(1, Math.min(Math.floor(limit) || RELEASE_PAGE_MAX, RELEASE_PAGE_MAX));
  const { results: governments } = await db
    .prepare(
      `SELECT g.id government_id, g.census_gid, g.name, g.gov_type, g.state, g.county_name,
              g.fips_state, g.fips_county, g.fips_place, g.population, g.is_active,
              COALESCE(w.status, 'unresolved') website_status,
              w.website_url, c.source candidate_source, c.verdict candidate_verdict,
              c.verified_at candidate_verified_at, c.reasons candidate_reasons,
              c.http_status candidate_http_status, nf.run_id not_found_run_id,
              COALESCE(json_extract(f.detail, '$.searched_at'), f.ran_at) not_found_searched_at
       FROM governments g
       LEFT JOIN government_websites w ON w.government_id = g.id
       LEFT JOIN website_candidates c ON c.id = w.candidate_id
       ${notFoundJoin(3)}
       LEFT JOIN flow_runs f ON f.id = nf.run_id
       WHERE g.id > ?1
       ORDER BY g.id
       LIMIT ?2`,
    )
    .bind(after, n, notFoundSince(now))
    .all<ReleaseGovernmentRow>();
  const foundIds = governments
    .filter((g) => g.website_status === "found")
    .map((g) => g.government_id);
  let essentials: ReleaseEssentialRow[] = [];
  if (foundIds.length > 0) {
    // Only rows keyed to the website the government has now: a row for an older candidate is
    // stale by construction (0006_civic_essentials.sql), the same rule as the coverage query.
    ({ results: essentials } = await db
      .prepare(
        `SELECT e.government_id, e.category, e.status,
                l.url location_url, l.verified_at location_verified_at
         FROM government_essentials e
         JOIN government_websites w
           ON w.government_id = e.government_id AND w.status = 'found'
          AND w.candidate_id = e.website_candidate_id
         LEFT JOIN essential_locations l ON l.id = e.location_id AND l.verdict = 'confirmed'
         WHERE e.government_id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(foundIds))
      .all<ReleaseEssentialRow>());
  }
  const warnings = emptyWarnings();
  const located = await locatedMeetingPlatforms(db, foundIds);
  const platforms = new Map([...located].map(([id, l]) => [id, l.platform.id]));
  const rows = shapeReleaseRows(governments, essentials, warnings, platforms);
  const last = governments[governments.length - 1];
  return {
    rows,
    warnings,
    next_after: governments.length === n && last ? last.government_id : null,
  };
}

/** A blind check of a batch of not_found results (ruling v2, section 3), as the readme cites it. */
export interface NotFoundBlindCheck {
  checkedOn: string;
  /** Governments re-searched blind. */
  sampled: number;
  /** Of those, how many had an official site after all. */
  sitesFound: number;
  /** Where the check is written up (a repo path or URL). */
  source: string;
}

/** The ruling's bar: a batch fails when the blind check finds a site for this many or more. */
export const BLIND_CHECK_FAIL_AT = 2;

const STANDARD_SEARCH_SUMMARY = [
  "1. **Registries**: CISA .gov registry, Wikidata's official website, the state's local-government",
  "   directory, the state municipal league or township association.",
  "2. **Parent pages**: the county website's list of towns and townships, and the state's pages for",
  "   the government.",
  "3. **Address probes**: the scripted common-address patterns (name + type + state on .gov, .org,",
  "   .us, .com), fetched politely.",
  "4. **Web search**: four fixed queries, the top 10 results of each read.",
  "5. **Hosting platforms**: the common small-government site builders and hosts, by name and state.",
];

const num0 = (n: number) => n.toLocaleString("en-US");
const share = (p: number | null) => (p === null ? "n/a" : `${p.toFixed(1)}%`);

/**
 * README-DIRECTORY.md, written beside the directory files on every export (ruling v2, section 6):
 * what each status means, the standard search, the latest blind check, and counts by status on
 * the same base and rule as the site's headline. Later layers are described on their own base.
 */
export function renderDirectoryReadme(input: {
  version: string;
  generatedAt: string;
  counts: ReleaseCounts;
  coverage: ReleaseCoverage;
  blindCheck?: NotFoundBlindCheck | null;
}): string {
  const byCount = input.coverage.answered_by_count;
  const byPop = input.coverage.answered_by_population;
  const withSite = byCount.counts.website;
  const out = [
    `# Open Data Works directory, ${input.version}`,
    "",
    `Exported ${input.generatedAt}. Generated by projects/gap-map/scripts/export-release.mjs; do not`,
    "edit the numbers by hand.",
    "",
    "## The headline",
    "",
    `${headlineText(byCount)}`,
    "",
    `By population: ${headlineText(byPop, "people")} Population is each government's own,`,
    "summed, so a city's residents also count in their county.",
    "",
    `The base is every government in the file (${num0(byCount.base)}, including`,
    `${num0(byCount.counts.dissolved)} since dissolved or merged, counted as \`dissolved\`); it`,
    "never shrinks. A government is *answered* when its status is website, none or not_found;",
    "only website means it has one. A dissolved government is neither answered nor open; one that",
    "had a website keeps it in `website_url`.",
    "",
    "## Counts by status (`directory_status`)",
    "",
    "| Status | Meaning | Governments | Share of all | People | Share of people |",
    "| ------ | ------- | ----------: | -----------: | -----: | --------------: |",
    ...DIRECTORY_ANSWERS.map(
      (a) =>
        `| \`${a}\` | ${DIRECTORY_ANSWER_MEANINGS[a]} | ${num0(byCount.counts[a])} | ` +
        `${share(byCount.pct[a])} | ${num0(byPop.counts[a])} | ${share(byPop.pct[a])} |`,
    ),
    `| **all** | | **${num0(byCount.base)}** | 100.0% | **${num0(byPop.base)}** | 100.0% |`,
    "",
    "The website cell (`website_url`) is empty only when `directory_status` says why. A `not_found`",
    "row carries the date of the search (`not_found_searched_at`) and the path of the record of what",
    "it checked (`not_found_record`, a page on the api: `/receipts/search/<id>`).",
    "",
    "## The standard search",
    "",
    "`not_found` means this search ran in full, the same five steps for every government, and found",
    "no official site. The government's name is tried as listed and in its common forms (Town of,",
    "City of, Village of, Township, Twp, Saint/St.).",
    "",
    ...STANDARD_SEARCH_SUMMARY,
    "",
    "A page on a county or state site, a social-media page or a third-party listing is noted but",
    "does not make a government a `website`. A `not_found` is a dated finding, not a permanent fact:",
    `it is searched again ${NOT_FOUND_REPEAT_DAYS} days after it was recorded, after a source refresh that adds`,
    "sites, or when someone reports a site.",
    "",
    "## Blind check of not_found",
    "",
    ...(input.blindCheck
      ? [
          `Latest (${input.blindCheck.checkedOn}): an independent researcher re-searched`,
          `${num0(input.blindCheck.sampled)} not_found governments without seeing the first answer and`,
          `found an official site for ${num0(input.blindCheck.sitesFound)}. The batch ` +
            (input.blindCheck.sitesFound >= BLIND_CHECK_FAIL_AT
              ? `**failed** (${BLIND_CHECK_FAIL_AT} or more found): those governments went back to the queue.`
              : `passed (it fails at ${BLIND_CHECK_FAIL_AT} or more).`),
          `Write-up: ${input.blindCheck.source}.`,
        ]
      : [
          "No blind check of not_found results is recorded for this export. Each batch is to be",
          `checked on a random sample of 20; it fails when ${BLIND_CHECK_FAIL_AT} or more have a site.`,
        ]),
    "",
    "## Later layers",
    "",
    "Where each civic essential lives (the `*_status`, `*_url`, `*_last_verified` columns) and the",
    "meetings-index files (`odw-meetings`, `odw-meeting-pages`, `odw-agenda-items`, `odw-votes`)",
    "can only exist where there is a website, so they list only governments with a website and are",
    `measured against that base: **${num0(withSite)} governments with a website** in this export`,
    `(${share(byCount.pct.website)} of all ${num0(byCount.base)}). Their essentials columns are empty`,
    "for every other row.",
    "",
  ];
  return `${out.join("\n").trimEnd()}\n`;
}
