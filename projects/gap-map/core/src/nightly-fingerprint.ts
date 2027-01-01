// The nightly public data files (scripts/nightly-export.mjs): the change check, the manifest and
// the retention rule. Pure and Worker-safe; the zip packaging is in nightly-pack.ts (it needs
// fflate and is a separate entry point so the api does not bundle it).
//
// The meetings and links packs are built every night without counting (everyNight). For the others
// the fingerprint is deliberately wider than the gates: it counts rows and takes the latest
// timestamp of every table a published row or its gate reads, so it can only err towards
// rebuilding. A rebuild that changes nothing is caught afterwards by the content hash
// (sameNightlyContent), so a false "changed" costs a few minutes of CI and a false "unchanged"
// cannot happen for a gated row that was inserted, edited or withdrawn.

import type { PassedCounts } from "./agenda-outcome.js";
import type { AnswerCounts } from "./directory-answers.js";
import { officialPublishedSql } from "./officials-public.js";
import { isD1Overloaded } from "./d1-overload.js";
import { SITE_TAKEDOWN_FLOW, TAKEDOWN_FLOW } from "./takedowns.js";
import { FINANCE_BLANK_VERSION } from "./census-finance.js";
import { datasetFingerprint, type V1DatasetName } from "./release-datasets.js";
import { MEETING_PLATFORM_RULE_VERSION } from "./meeting-platforms-version.js";

/** Bumped when a published column is renamed or removed (adding one at the end is not a break). */
export const NIGHTLY_SCHEMA_VERSION = "1";
/**
 * Bump a pack's number with any change to its export query, gate or shaping that has no version of
 * its own (FINANCE_BLANK_VERSION): no stored row changes then, and the change check would keep the
 * old files. export-rules.test.ts fails when this is forgotten. The meetings and links packs need
 * none: they are built every night.
 */
export const NIGHTLY_EXPORT_RULES = {
  directory: "2",
  finance: "1",
  officials: "1",
  jobs: "1",
  permits: "1",
  water: "1",
  opioid: "1",
} as const;
/** Dated nightly folders kept in R2 (the latest is one of them). */
export const NIGHTLY_KEEP = 30;

export const NIGHTLY_PACKS = [
  {
    id: "directory",
    label: "Directory",
    what: "Every government with its official website and where each civic essential lives.",
    tables: ["governments"],
  },
  {
    id: "meetings",
    label: "Meetings",
    what: "Meetings, agenda items and per-member votes.",
    tables: ["meetings", "meeting_pages", "agenda_items", "agenda_item_votes"],
  },
  {
    id: "finance",
    label: "Finance",
    what: "Census revenue, expenditure and debt totals per government.",
    tables: ["census_finance"],
  },
  {
    id: "officials",
    label: "Officials",
    what: "People in office by name, with each office and term a source states.",
    tables: ["officials", "official_terms"],
  },
  {
    id: "links",
    label: "Document links",
    what: "Links to meeting documents and to the files attached to agenda items.",
    tables: ["meeting_documents", "agenda_item_attachments"],
  },
  {
    id: "jobs",
    label: "Public jobs",
    what: "Employees and March pay by job function, for each county, city and township (Census, 2022).",
    tables: ["census_employment"],
  },
  {
    id: "permits",
    label: "Building permits",
    what: "New homes authorized by building permits, by place and county (Census).",
    tables: ["census_building_permits"],
  },
  {
    id: "water",
    label: "Drinking water",
    what: "Community water systems with their violations and newest lead result (EPA).",
    tables: ["epa_water_systems"],
  },
  {
    id: "opioid",
    label: "Opioid settlement money",
    what: "Payments to local governments in Minnesota, New York and Ohio. Projected amounts are marked.",
    tables: ["opioid_payments"],
  },
] as const;
export type NightlyPackId = (typeof NIGHTLY_PACKS)[number]["id"];
/**
 * Packs that fail alone: when one cannot be built, the others are published without waiting for it,
 * its files stay the last ones built (none, if a name was removed on request since), and the next
 * night tries again. They come last in NIGHTLY_PACKS and V1_TABLES, so nothing else is still to do
 * when one fails (tested).
 */
export const NIGHTLY_ALONE_PACKS: readonly NightlyPackId[] = [
  "finance",
  "officials",
  "links",
  "jobs",
  "permits",
  "water",
  "opioid",
];
export const NIGHTLY_FORMATS = ["csv", "parquet"] as const;
export type NightlyFormat = (typeof NIGHTLY_FORMATS)[number];

export const NIGHTLY_MANIFEST = "manifest.json";

/** File name of one pack in one format: odw-<pack>-<format>.zip. */
export function nightlyZipName(pack: NightlyPackId, format: NightlyFormat): string {
  return `odw-${pack}-${format}.zip`;
}

/** Every published file name, manifest last. */
export const NIGHTLY_FILE_NAMES: readonly string[] = [
  ...NIGHTLY_PACKS.flatMap((p) => NIGHTLY_FORMATS.map((f) => nightlyZipName(p.id, f))),
  NIGHTLY_MANIFEST,
];

/** A name the site may serve from /data/<folder>/<name>: exactly the published files. */
export function isNightlyFileName(name: string): boolean {
  return NIGHTLY_FILE_NAMES.includes(name);
}

/** A dated folder name, YYYY-MM-DD, that is a real calendar date. */
export function isNightlyDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** The change check of names removed on request (takedowns.ts), in every pack with platform text. */
export const TAKEDOWNS_KEY = "takedowns";

/** One source the change check reads: its row count and (where it has one) latest timestamp. */
export interface FingerprintSource {
  key: string;
  sql: string;
}

const src = (key: string, table: string, column: string | null): FingerprintSource => ({
  key,
  sql: column
    ? `SELECT COUNT(*) AS n, MAX(${column}) AS latest FROM ${table}`
    : `SELECT COUNT(*) AS n, MAX(snapshot_id) AS latest FROM ${table}`,
});

const takedownSource = () =>
  src(TAKEDOWNS_KEY, `flow_runs WHERE flow = '${TAKEDOWN_FLOW}'`, "ran_at");

const siteTakedownSource = () =>
  src("site_takedowns", `flow_runs WHERE flow = '${SITE_TAKEDOWN_FLOW}'`, "ran_at");

/** Officials taken off on request (officials-public.ts): they also leave the links from votes. */
const retiredSource = () =>
  src("officials_retired", "officials WHERE status = 'retired'", "updated_at");

/** The checks of names removed on request, read again before a build is published. */
const REMOVAL_SOURCES: readonly FingerprintSource[] = [
  takedownSource(),
  siteTakedownSource(),
  retiredSource(),
];
/** Their keys. The meetings pack, which never fails alone, has every one of them. */
export const REMOVAL_KEYS: readonly string[] = REMOVAL_SOURCES.map((s) => s.key);

/** The removed names as they are now, by check: a build's own checks were read when it started. */
export async function readRemovals(db: D1Database): Promise<Record<string, FingerprintEntry>> {
  const out: Record<string, FingerprintEntry> = {};
  for (const { key, sql } of REMOVAL_SOURCES) {
    const r = await db.prepare(sql).first<{ n: number; latest: string | number | null }>();
    out[key] = { rows: Number(r?.n ?? 0), latest: r?.latest ?? null };
  }
  return out;
}

/**
 * A safety net for changes no timestamp shows (an UPDATE that skips updated_at, a re-parse that
 * rewrites values in place): the calendar week changes, so every pack is rebuilt at least weekly
 * and the content hash decides whether anything is uploaded.
 */
const weekly = (): FingerprintSource => ({
  key: "weekly_refresh",
  sql: "SELECT 0 AS n, strftime('%Y-%W', 'now') AS latest",
});

/**
 * Never the same twice, so the pack is built every night. Its tables are our largest and loaders
 * write to them every day, so counting them cost D1 a lot and always said "changed". The content
 * hash still decides whether anything is uploaded.
 */
const everyNight = (): FingerprintSource => ({
  key: "every_night",
  sql: "SELECT 0 AS n, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS latest",
});

const dataset = (
  pack: keyof typeof NIGHTLY_EXPORT_RULES,
  name: V1DatasetName,
): FingerprintSource[] => [
  ...datasetFingerprint(name).map((f) => src(f.key, f.table, f.column)),
  rule("export_rules", NIGHTLY_EXPORT_RULES[pack]),
  weekly(),
];

/** A rule's version as a source: it changes only when the version does. */
const rule = (key: string, version: string): FingerprintSource => ({
  key,
  sql: `SELECT 0 AS n, '${version}' AS latest`,
});

/** Tables read by each pack, with the column that says when a row last changed. */
export const NIGHTLY_FINGERPRINT_SOURCES: Readonly<Record<NightlyPackId, FingerprintSource[]>> = {
  directory: [
    src("governments", "governments", "updated_at"),
    src("government_websites", "government_websites", "updated_at"),
    // `website_check` comes from the check's reasons, and a mark (refused:worker, an unread re-check)
    // changes them without touching updated_at. Not checked_at: it moves with every check.
    {
      key: "website_check_reasons",
      sql:
        "SELECT COUNT(*) AS n, SUM(length(c.reasons)) || ':' || SUM(c.http_status IS NULL) AS latest " +
        "FROM government_websites w JOIN website_candidates c ON c.id = w.candidate_id " +
        "WHERE w.status = 'found'",
    },
    src("essential_locations", "essential_locations", "COALESCE(verified_at, found_at)"),
    src(
      "essential_locations_confirmed",
      "essential_locations WHERE verdict = 'confirmed'",
      "COALESCE(verified_at, found_at)",
    ),
    src("government_essentials", "government_essentials", "updated_at"),
    src("website_absences", "website_absences", "found_at"),
    // `meetings_platform` (meeting-platforms.ts): the sources we publish, and the rule itself.
    src("meeting_sources_published", "meeting_sources WHERE status <> 'shared'", "created_at"),
    {
      key: "meeting_platform_rule",
      sql: `SELECT 0 AS n, '${MEETING_PLATFORM_RULE_VERSION}' AS latest`,
    },
    // directory_status and the not-found answer come from these results, which leave
    // website_absences alone; one drops out of the answer after 365 days (NOT_FOUND_REPEAT_DAYS).
    src(
      "website_research_not_found",
      "flow_runs WHERE flow = 'website_research' AND status = 'not_found'",
      "ran_at",
    ),
    src(
      "website_research_not_found_recent",
      "flow_runs WHERE flow = 'website_research' AND status = 'not_found' AND ran_at > datetime('now', '-365 days')",
      "ran_at",
    ),
    rule("export_rules", NIGHTLY_EXPORT_RULES.directory),
    weekly(),
  ],
  // Not counted (everyNight). The removal checks stay: a build compares them before it publishes.
  meetings: [everyNight(), takedownSource(), siteTakedownSource(), retiredSource()],
  links: [everyNight(), takedownSource()],
  finance: [
    src("src_census_finance", "src_census_finance WHERE government_id IS NOT NULL", null),
    // The rule that leaves unlisted amounts empty: no row changes when the rule does.
    rule("finance_blank_rule", FINANCE_BLANK_VERSION),
    rule("export_rules", NIGHTLY_EXPORT_RULES.finance),
    weekly(),
  ],
  officials: [
    src("officials", "officials", "updated_at"),
    src("officials_published", `officials o WHERE ${officialPublishedSql("o")}`, "updated_at"),
    retiredSource(),
    src("official_terms", "official_terms", "updated_at"),
    rule("export_rules", NIGHTLY_EXPORT_RULES.officials),
    weekly(),
  ],
  jobs: dataset("jobs", "census_employment"),
  permits: dataset("permits", "census_building_permits"),
  water: dataset("water", "epa_water_systems"),
  opioid: dataset("opioid", "opioid_payments"),
};

export interface FingerprintEntry {
  rows: number;
  latest: string | number | null;
}
export type NightlyFingerprint = Record<NightlyPackId, Record<string, FingerprintEntry>>;

/** Most retries in one reading when D1 says it is overloaded: it must end before the next minute's tick. */
export const FINGERPRINT_OVERLOAD_RETRIES = 3;
/** Longer than the 10-second window D1 counts resources over. */
export const FINGERPRINT_OVERLOAD_WAIT_MS = 12_000;
/** After each source, wait this many times what its query took ... */
export const FINGERPRINT_REST_FACTOR = 2;
/** ... but never longer than this. */
export const FINGERPRINT_MAX_REST_MS = 10_000;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Reads the fingerprint: one aggregate query per source table, one at a time, resting between them.
 * Each scans its table (~10M rows in all on 2026-12-22, 6 s back to back), and D1 refuses queries
 * once a database uses too much within 10 seconds: that night every start of the export failed for
 * its whole two-hour window. Resting keeps the scans to about a third of the time; a refused one is
 * asked again after the window has passed.
 */
export async function nightlyFingerprint(
  db: D1Database,
  opts: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<NightlyFingerprint> {
  const sleep = opts.sleep ?? wait;
  const now = opts.now ?? Date.now;
  let retries = 0;
  // A table two packs read is scanned once.
  const seen = new Map<string, FingerprintEntry>();
  const read = async (source: FingerprintSource): Promise<FingerprintEntry> => {
    const known = seen.get(source.sql);
    if (known) return known;
    for (;;) {
      try {
        const started = now();
        const r = await db
          .prepare(source.sql)
          .first<{ n: number; latest: string | number | null }>();
        const rest = Math.min((now() - started) * FINGERPRINT_REST_FACTOR, FINGERPRINT_MAX_REST_MS);
        if (rest > 0) await sleep(rest);
        const entry = { rows: Number(r?.n ?? 0), latest: r?.latest ?? null };
        seen.set(source.sql, entry);
        return entry;
      } catch (err) {
        if (!isD1Overloaded(err) || retries >= FINGERPRINT_OVERLOAD_RETRIES) throw err;
        retries++;
        await sleep(FINGERPRINT_OVERLOAD_WAIT_MS);
      }
    }
  };
  const out = {} as NightlyFingerprint;
  for (const pack of NIGHTLY_PACKS) {
    const entries: Record<string, FingerprintEntry> = {};
    try {
      for (const source of NIGHTLY_FINGERPRINT_SOURCES[pack.id])
        entries[source.key] = await read(source);
      out[pack.id] = entries;
    } catch (err) {
      if (!NIGHTLY_ALONE_PACKS.includes(pack.id)) throw err;
      // Never equal to an earlier check, so the pack counts as changed.
      out[pack.id] = {
        check_failed: { rows: 0, latest: `${new Date(now()).toISOString()} ${String(err)}` },
      };
    }
  }
  return out;
}

/** The packs whose fingerprint differs from the last build's (all of them when there was none). */
export function changedPacks(
  last: NightlyFingerprint | null | undefined,
  now: NightlyFingerprint,
): NightlyPackId[] {
  return NIGHTLY_PACKS.map((p) => p.id).filter(
    (id) => JSON.stringify(last?.[id] ?? null) !== JSON.stringify(now[id]),
  );
}

export interface NightlyTableInfo {
  table: string;
  rows: number;
  governments: number;
}
export interface NightlyFileInfo {
  name: string;
  pack: NightlyPackId;
  format: NightlyFormat;
  rows: number;
  tables: NightlyTableInfo[];
  bytes: number;
  /** sha256 of the zip as published. */
  sha256: string;
  /**
   * sha256 over the data members only (not VERSION.txt or zip bookkeeping). The build date is
   * stamped into every file, so the zip's own hash changes nightly; this one changes only when
   * the data does, and is what "skip the upload if unchanged" compares.
   */
  content_sha256: string;
}
export interface NightlyManifest {
  schema_version: string;
  /** UTC calendar date of the build, YYYY-MM-DD: the folder name. */
  build_date: string;
  built_at: string;
  /** Latest timestamp in the published data, a human "Last changed". */
  files: NightlyFileInfo[];
  fingerprint: NightlyFingerprint;
  /** Packs this build could not make; absent when it made all of them. */
  not_rebuilt?: NightlyNotRebuilt[];
  /** The directory's answers, counted from its rows as they were read; absent in older builds. */
  directory_answers?: AnswerCounts;
  /** Of the agenda items as they were read; absent in older builds. */
  agenda_passed?: PassedCounts;
}
export interface NightlyNotRebuilt {
  pack: NightlyPackId;
  /** The build its files in this folder come from; null when there are none, so it has no files. */
  files_from: string | null;
}

export class NightlyError extends Error {
  override name = "NightlyError";
}

export function buildNightlyManifest(input: {
  builtAt: string;
  files: NightlyFileInfo[];
  fingerprint: NightlyFingerprint;
  notRebuilt?: NightlyNotRebuilt[];
  directoryAnswers?: AnswerCounts | undefined;
  agendaPassed?: PassedCounts | undefined;
}): NightlyManifest {
  const buildDate = input.builtAt.slice(0, 10);
  if (!isNightlyDate(buildDate))
    throw new NightlyError(`builtAt is not a timestamp: ${input.builtAt}`);
  const names = input.files.map((f) => f.name).sort();
  const notRebuilt = input.notRebuilt ?? [];
  const bad = notRebuilt.find((n) => !NIGHTLY_ALONE_PACKS.includes(n.pack));
  if (bad) throw new NightlyError(`${bad.pack} may not be missing from a build`);
  const absent = new Set(notRebuilt.filter((n) => n.files_from === null).map((n) => n.pack));
  const want = NIGHTLY_PACKS.filter((p) => !absent.has(p.id))
    .flatMap((p) => NIGHTLY_FORMATS.map((f) => nightlyZipName(p.id, f)))
    .sort();
  if (JSON.stringify(names) !== JSON.stringify(want))
    throw new NightlyError(
      `manifest files ${names.join(",")} are not the published set ${want.join(",")}`,
    );
  for (const f of input.files) {
    if (!/^[0-9a-f]{64}$/.test(f.sha256) || !/^[0-9a-f]{64}$/.test(f.content_sha256))
      throw new NightlyError(`${f.name}: sha256 is not a 64-digit hex string`);
    if (!(f.bytes > 0)) throw new NightlyError(`${f.name}: empty file`);
  }
  return {
    schema_version: NIGHTLY_SCHEMA_VERSION,
    build_date: buildDate,
    built_at: input.builtAt,
    files: [...input.files].sort((a, b) => a.name.localeCompare(b.name)),
    fingerprint: input.fingerprint,
    ...(notRebuilt.length > 0 ? { not_rebuilt: notRebuilt } : {}),
    ...(input.directoryAnswers ? { directory_answers: input.directoryAnswers } : {}),
    ...(input.agendaPassed ? { agenda_passed: input.agendaPassed } : {}),
  };
}

/** True when every file's data hash equals the latest published build's (nothing to upload). */
export function sameNightlyContent(
  latest: NightlyManifest | null | undefined,
  next: NightlyManifest,
): boolean {
  if (!latest || latest.schema_version !== next.schema_version) return false;
  if (latest.files.length !== next.files.length) return false;
  const have = new Map(latest.files.map((f) => [f.name, f.content_sha256]));
  return next.files.every((f) => have.get(f.name) === f.content_sha256);
}

/**
 * Dated folders to delete: everything past the newest `keep`. Dates that are not dates are never
 * returned (a stray key is left alone, not deleted by a guess).
 */
export function nightlyDatesToPrune(dates: readonly string[], keep = NIGHTLY_KEEP): string[] {
  const valid = [...new Set(dates.filter(isNightlyDate))].sort().reverse();
  return valid.slice(keep);
}

/** The text of VERSION.txt inside every zip. */
export function nightlyVersionText(
  buildDate: string,
  pack: NightlyPackId,
  format: NightlyFormat,
): string {
  return [
    "Open Data Works public data files",
    `schema_version: ${NIGHTLY_SCHEMA_VERSION}`,
    `build_date: ${buildDate}`,
    `pack: ${pack}`,
    `format: ${format}`,
    "All files join on government_id, the Census of Governments unit id (PID6).",
    "Licenses and field dictionary: https://opendataworks.org/data",
    "",
  ].join("\n");
}
