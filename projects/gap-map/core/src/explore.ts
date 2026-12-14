/**
 * The Explore page's read model: filters (parsed from a URL query string), a live match count, and
 * the rows as CSV or JSON. Read-only. Every vocabulary (states, types, website statuses, essentials,
 * platforms, "last checked" bands, sections) is a registry here; the API serves it
 * (GET /v1/explore/options) and the page builds its form from it, so nothing is written twice.
 *
 * Every user value reaches SQL as a bound parameter; the only interpolated text is built from the
 * registries below (never from the request). A statement carries at most MAX_BOUND_PARAMS.
 * @module
 */
import { ESSENTIAL_CATEGORIES } from "./essentials-detect.js";
import { CATEGORY_LABELS, rowsToCsv, stateName, type Row } from "./public-site.js";
import { STATE_NAMES } from "./website-assess.js";
import { VENDOR_FINGERPRINTS } from "./vendors.js";

// ── Limits ────────────────────────────────────────────────────────────────────────────────────

/** An instant download carries at most this many rows; more go by an emailed link. */
export const EXPLORE_INSTANT_MAX = 2000;
/** Rows per page when a large export is built (keyset on the government id). */
export const EXPLORE_PAGE = 1000;
/** D1 allows 100 bound parameters per statement. */
export const MAX_BOUND_PARAMS = 100;
export const COUNTY_MAX_CHARS = 60;
export const EMAIL_MAX_CHARS = 254;

// ── Registries ────────────────────────────────────────────────────────────────────────────────

export const EXPLORE_GOV_TYPES = ["county", "municipal", "township"] as const;
export type GovType = (typeof EXPLORE_GOV_TYPES)[number];

/** Website status as the directory records it; each maps to one SQL condition on the layer-1 row. */
export const EXPLORE_WEBSITE_STATUSES = {
  found: { label: "Has a website", sql: "w.status = 'found'" },
  confirmed_none: { label: "No website, confirmed", sql: "w.status = 'confirmed_none'" },
  none_found: { label: "None found yet", sql: "w.status = 'none_found'" },
  unresolved: {
    label: "Not yet checked",
    sql: "(w.status IS NULL OR w.status = 'unresolved')",
  },
} as const;
export type WebsiteStatus = keyof typeof EXPLORE_WEBSITE_STATUSES;

/** "Last checked" bands over government_websites.checked_at. Days: the age bound; `never`: no check yet. */
export const CHECKED_BANDS = {
  within_7: { label: "In the last 7 days", days: 7, kind: "within" },
  within_30: { label: "In the last 30 days", days: 30, kind: "within" },
  within_90: { label: "In the last 90 days", days: 90, kind: "within" },
  older_90: { label: "More than 90 days ago", days: 90, kind: "older" },
  never: { label: "Never", days: 0, kind: "never" },
} as const;
export type CheckedBand = keyof typeof CHECKED_BANDS;

/** Platforms: the vendor labels the essentials detector knows, from its own fingerprint list. */
export const PLATFORMS: readonly string[] = [
  ...new Set(Object.values(VENDOR_FINGERPRINTS).flatMap((rules) => rules.map((r) => r.label))),
].sort();

/** Extra column groups an export can carry. Identity columns (id … population) are always there. */
export const SECTIONS = {
  website: {
    label: "Website",
    columns: ["website_url", "website_status", "website_checked_at"],
  },
  essentials: {
    label: "Where civic essentials live",
    columns: ESSENTIAL_CATEGORIES.map((c) => `essential_${c}`),
  },
  census: { label: "Census codes", columns: ["fips_state", "fips_county", "fips_place"] },
} as const;
export type SectionKey = keyof typeof SECTIONS;
export const DEFAULT_SECTIONS: readonly SectionKey[] = ["website"];

export const FORMATS = ["csv", "json"] as const;
export type Format = (typeof FORMATS)[number];

const IDENTITY_COLUMNS = ["id", "name", "type", "state", "county", "population"] as const;

export interface ExploreFilters {
  states: string[];
  counties: string[];
  types: GovType[];
  popMin: number | null;
  popMax: number | null;
  website: WebsiteStatus[];
  /** Every listed category must have a found location. */
  essentials: string[];
  platforms: string[];
  /** true: a .gov website; false: a website that is not .gov. */
  gov: boolean | null;
  checked: CheckedBand | null;
  sections: SectionKey[];
  format: Format;
}

/** Query parameters the parser accepts; anything else is an error, not silently ignored. */
export const EXPLORE_PARAMS = [
  "state",
  "county",
  "type",
  "pop_min",
  "pop_max",
  "website",
  "essentials",
  "platform",
  "gov",
  "checked",
  "sections",
  "format",
] as const;

export type ParseResult = { ok: true; filters: ExploreFilters } | { ok: false; error: string };

const list = (v: string | null): string[] =>
  v === null
    ? []
    : [
        ...new Set(
          v
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s !== ""),
        ),
      ];

function pickAll<T extends string>(
  name: string,
  raw: string | null,
  valid: readonly T[],
  fold: (s: string) => string = (s) => s,
): { ok: true; values: T[] } | { ok: false; error: string } {
  const out: T[] = [];
  for (const item of list(raw)) {
    const hit = valid.find((v) => v === fold(item));
    if (!hit)
      return {
        ok: false,
        error: `Unknown ${name} "${item.slice(0, 40)}". Valid: ${valid.join(", ")}.`,
      };
    out.push(hit);
  }
  return { ok: true, values: out };
}

function popValue(name: string, raw: string | null): number | null | string {
  if (raw === null || raw.trim() === "") return null;
  if (!/^\d{1,9}$/.test(raw.trim())) return `${name} must be a whole number of people, 0 or more.`;
  return Number.parseInt(raw.trim(), 10);
}

/** Parse and validate a query string into canonical filters. Pure. */
export function parseExploreFilters(params: URLSearchParams): ParseResult {
  for (const key of params.keys()) {
    if (!(EXPLORE_PARAMS as readonly string[]).includes(key)) {
      return {
        ok: false,
        error: `Unknown parameter "${key.slice(0, 40)}". Valid: ${EXPLORE_PARAMS.join(", ")}.`,
      };
    }
  }
  const one = (k: string): string | null => params.get(k);

  const stateCodes = Object.keys(STATE_NAMES);
  const st = pickAll("state", one("state"), stateCodes, (s) => s.toUpperCase());
  if (!st.ok) return st;
  const ty = pickAll("type", one("type"), EXPLORE_GOV_TYPES, (s) => s.toLowerCase());
  if (!ty.ok) return ty;
  const ws = pickAll(
    "website",
    one("website"),
    Object.keys(EXPLORE_WEBSITE_STATUSES) as WebsiteStatus[],
    (s) => s.toLowerCase(),
  );
  if (!ws.ok) return ws;
  const es = pickAll("essentials", one("essentials"), ESSENTIAL_CATEGORIES as string[], (s) =>
    s.toLowerCase(),
  );
  if (!es.ok) return es;
  const pl = pickAll("platform", one("platform"), PLATFORMS, (s) => s.toLowerCase());
  if (!pl.ok) return pl;
  const se = pickAll("sections", one("sections"), Object.keys(SECTIONS) as SectionKey[], (s) =>
    s.toLowerCase(),
  );
  if (!se.ok) return se;

  const counties = list(one("county"));
  if (counties.some((c) => c.length > COUNTY_MAX_CHARS)) {
    return { ok: false, error: `A county name is at most ${COUNTY_MAX_CHARS} characters.` };
  }
  const popMin = popValue("pop_min", one("pop_min"));
  const popMax = popValue("pop_max", one("pop_max"));
  if (typeof popMin === "string") return { ok: false, error: popMin };
  if (typeof popMax === "string") return { ok: false, error: popMax };
  if (popMin !== null && popMax !== null && popMin > popMax) {
    return { ok: false, error: "pop_min is more than pop_max." };
  }

  const govRaw = one("gov");
  if (govRaw !== null && govRaw !== "" && govRaw !== "yes" && govRaw !== "no") {
    return { ok: false, error: 'gov is "yes" or "no".' };
  }
  const checkedRaw = one("checked");
  if (checkedRaw && !(checkedRaw in CHECKED_BANDS)) {
    return {
      ok: false,
      error: `Unknown checked "${checkedRaw.slice(0, 40)}". Valid: ${Object.keys(CHECKED_BANDS).join(", ")}.`,
    };
  }
  const formatRaw = one("format");
  if (formatRaw && !(FORMATS as readonly string[]).includes(formatRaw)) {
    return { ok: false, error: `format is ${FORMATS.join(" or ")}.` };
  }

  const filters: ExploreFilters = {
    states: st.values,
    counties,
    types: ty.values,
    popMin,
    popMax,
    website: ws.values,
    essentials: es.values,
    platforms: pl.values,
    gov: govRaw === "yes" ? true : govRaw === "no" ? false : null,
    checked: checkedRaw ? (checkedRaw as CheckedBand) : null,
    sections: se.values.length ? se.values : [...DEFAULT_SECTIONS],
    format: (formatRaw as Format | null) || "csv",
  };
  // Bound parameters per statement: bail with a clear message rather than a D1 error.
  const built = buildWhere(filters, new Date(0));
  if (built.params.length > MAX_BOUND_PARAMS - 2) {
    return { ok: false, error: "Too many filter values; narrow the list." };
  }
  return { ok: true, filters };
}

/** The filters back as a canonical query string (stable order); empty filters are left out. */
export function filtersToQuery(f: ExploreFilters, opts: { withOutput?: boolean } = {}): string {
  const p = new URLSearchParams();
  if (f.states.length) p.set("state", f.states.join(","));
  if (f.counties.length) p.set("county", f.counties.join(","));
  if (f.types.length) p.set("type", f.types.join(","));
  if (f.popMin !== null) p.set("pop_min", String(f.popMin));
  if (f.popMax !== null) p.set("pop_max", String(f.popMax));
  if (f.website.length) p.set("website", f.website.join(","));
  if (f.essentials.length) p.set("essentials", f.essentials.join(","));
  if (f.platforms.length) p.set("platform", f.platforms.join(","));
  if (f.gov !== null) p.set("gov", f.gov ? "yes" : "no");
  if (f.checked) p.set("checked", f.checked);
  if (opts.withOutput) {
    p.set("sections", f.sections.join(","));
    p.set("format", f.format);
  }
  return p.toString();
}

// ── SQL ───────────────────────────────────────────────────────────────────────────────────────

const marks = (n: number, start: number): string =>
  Array.from({ length: n }, (_, i) => `?${start + i}`).join(",");

/** SQL for "the website's host is a .gov domain", from the stored URL (scheme, optional port, path). */
function dotGovSql(): string {
  const rest = "substr(w.website_url, instr(w.website_url, '://') + 3)";
  const host = `lower(CASE WHEN instr(${rest}, '/') > 0 THEN substr(${rest}, 1, instr(${rest}, '/') - 1) ELSE ${rest} END)`;
  return `(w.website_url IS NOT NULL AND instr(w.website_url, '://') > 0 AND (${host} LIKE '%.gov' OR ${host} LIKE '%.gov:%'))`;
}

const FROM = `FROM governments g LEFT JOIN government_websites w ON w.government_id = g.id`;

export function buildWhere(
  f: ExploreFilters,
  now: Date,
): { where: string; params: (string | number)[] } {
  const conds: string[] = ["g.is_active = 1"];
  const params: (string | number)[] = [];
  const add = (sql: (firstIndex: number) => string, ...values: (string | number)[]): void => {
    conds.push(sql(params.length + 1));
    params.push(...values);
  };
  if (f.states.length) add((i) => `g.state IN (${marks(f.states.length, i)})`, ...f.states);
  if (f.counties.length) {
    // Match "Adams" and "Adams County" alike, case-insensitively.
    const names = [
      ...new Set(
        f.counties.flatMap((c) => {
          const lower = c.toLowerCase();
          return [lower, lower.replace(/ (county|parish|borough)$/, "")];
        }),
      ),
    ];
    add((i) => `lower(g.county_name) IN (${marks(names.length, i)})`, ...names);
  }
  if (f.types.length) add((i) => `g.gov_type IN (${marks(f.types.length, i)})`, ...f.types);
  if (f.popMin !== null) add((i) => `g.population >= ?${i}`, f.popMin);
  if (f.popMax !== null) add((i) => `g.population <= ?${i}`, f.popMax);
  if (f.website.length)
    conds.push(`(${f.website.map((s) => EXPLORE_WEBSITE_STATUSES[s].sql).join(" OR ")})`);
  for (const category of f.essentials) {
    add(
      (i) => `EXISTS (SELECT 1 FROM government_essentials ge
                      WHERE ge.government_id = g.id AND ge.category = ?${i} AND ge.status = 'found')`,
      category,
    );
  }
  if (f.platforms.length) {
    add(
      (i) => `EXISTS (SELECT 1 FROM government_essentials ge
                      JOIN essential_locations el ON el.id = ge.location_id
                      WHERE ge.government_id = g.id AND ge.status = 'found'
                        AND el.vendor IN (${marks(f.platforms.length, i)}))`,
      ...f.platforms,
    );
  }
  if (f.gov === true) conds.push(dotGovSql());
  if (f.gov === false) conds.push(`(w.website_url IS NOT NULL AND NOT ${dotGovSql()})`);
  if (f.checked) {
    const band = CHECKED_BANDS[f.checked];
    if (band.kind === "never") conds.push("w.checked_at IS NULL");
    else {
      const cutoff = new Date(now.getTime() - band.days * 86_400_000).toISOString();
      add(
        (i) => (band.kind === "within" ? `w.checked_at >= ?${i}` : `w.checked_at < ?${i}`),
        cutoff,
      );
    }
  }
  return { where: conds.join(" AND "), params };
}

/** Output columns for the chosen sections, in a fixed order; SQL is built from the registries only. */
export function outputColumns(sections: readonly SectionKey[]): string[] {
  return [
    ...IDENTITY_COLUMNS,
    ...(Object.keys(SECTIONS) as SectionKey[])
      .filter((k) => sections.includes(k))
      .flatMap((k) => [...SECTIONS[k].columns]),
  ];
}

const SELECT_SQL: Record<string, string> = {
  id: "g.id AS id",
  name: "g.name AS name",
  type: "g.gov_type AS type",
  state: "g.state AS state",
  county: "g.county_name AS county",
  population: "g.population AS population",
  website_url: "w.website_url AS website_url",
  website_status: "COALESCE(w.status, 'unresolved') AS website_status",
  website_checked_at: "w.checked_at AS website_checked_at",
  fips_state: "g.fips_state AS fips_state",
  fips_county: "g.fips_county AS fips_county",
  fips_place: "g.fips_place AS fips_place",
  ...Object.fromEntries(
    ESSENTIAL_CATEGORIES.map((c) => [
      `essential_${c}`,
      `(SELECT el.url FROM government_essentials ge JOIN essential_locations el ON el.id = ge.location_id
        WHERE ge.government_id = g.id AND ge.category = '${c}' AND ge.status = 'found') AS essential_${c}`,
    ]),
  ),
};

export async function countMatches(
  db: D1Database,
  f: ExploreFilters,
  now: Date = new Date(),
): Promise<number> {
  const { where, params } = buildWhere(f, now);
  const row = await db
    .prepare(`SELECT COUNT(*) AS n ${FROM} WHERE ${where}`)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** One page of rows ordered by government id, after `afterId` (keyset), at most `limit`. */
export async function fetchRows(
  db: D1Database,
  f: ExploreFilters,
  opts: { afterId?: string; limit: number; now?: Date },
): Promise<Row[]> {
  const { where, params } = buildWhere(f, opts.now ?? new Date());
  const cols = outputColumns(f.sections).map((c) => SELECT_SQL[c]!);
  const after = opts.afterId === undefined ? "" : ` AND g.id > ?${params.length + 1}`;
  const bound = opts.afterId === undefined ? params : [...params, opts.afterId];
  const { results } = await db
    .prepare(
      `SELECT ${cols.join(", ")} ${FROM} WHERE ${where}${after}
       ORDER BY g.id LIMIT ${Math.max(1, Math.floor(opts.limit))}`,
    )
    .bind(...bound)
    .all<Row>();
  return results;
}

// ── Rendering ─────────────────────────────────────────────────────────────────────────────────

export function renderRows(rows: readonly Row[], f: ExploreFilters): string {
  if (f.format === "json") return JSON.stringify(rows);
  return rowsToCsv(rows, outputColumns(f.sections));
}

export function contentType(format: Format): string {
  return format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8";
}

/** A short, safe file name for a download. */
export function exportFilename(f: ExploreFilters, day: string): string {
  const where = f.states.length === 1 ? f.states[0]!.toLowerCase() : "us";
  return `open-data-works-${where}-${day}.${f.format}`;
}

/** Everything the page needs to build its form, generated from the registries above. */
export function exploreOptions() {
  return {
    instant_max: EXPLORE_INSTANT_MAX,
    states: Object.keys(STATE_NAMES).map((code) => ({ code, name: stateName(code) })),
    types: EXPLORE_GOV_TYPES,
    website: Object.entries(EXPLORE_WEBSITE_STATUSES).map(([key, v]) => ({ key, label: v.label })),
    essentials: ESSENTIAL_CATEGORIES.map((key) => ({ key, label: CATEGORY_LABELS[key] })),
    platforms: PLATFORMS,
    checked: Object.entries(CHECKED_BANDS).map(([key, v]) => ({ key, label: v.label })),
    sections: Object.entries(SECTIONS).map(([key, v]) => ({
      key,
      label: v.label,
      columns: v.columns,
    })),
    default_sections: DEFAULT_SECTIONS,
    formats: FORMATS,
    identity_columns: IDENTITY_COLUMNS,
  };
}
