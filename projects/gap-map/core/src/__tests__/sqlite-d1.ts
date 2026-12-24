// A real SQLite database with the D1 migrations applied, behind the slice of the D1 API the
// core uses (prepare/bind/first/all/run, batch). For tests whose subject is the SQL itself.
// Node's built-in node:sqlite has no types in this package (it targets Workers), so the part
// used here is declared locally and the modules are imported by computed name.

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
}
export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  function(
    name: string,
    opts: { deterministic?: boolean; varargs?: boolean },
    fn: (...args: SqlValue[]) => SqlValue,
  ): void;
}

/**
 * D1 caps a LIKE/GLOB pattern at 50 bytes (SQLITE_LIMIT_LIKE_PATTERN_LENGTH) and fails the
 * statement over it; stock SQLite allows 50,000, so a test passes where production throws.
 * node:sqlite (Node 22) cannot set that limit, so like() is replaced with SQLite's own LIKE
 * rules (ASCII-only case folding, % and _, optional ESCAPE) plus D1's cap. GLOB is not capped
 * here. One known gap: node:sqlite hands a REAL to JS as a number, so 1.0 reads as "1", not
 * "1.0" (no query here LIKEs a REAL).
 */
export const D1_LIKE_PATTERN_MAX_BYTES = 50;

type SqlValue = string | number | bigint | Uint8Array | null;
const sqlText = (v: Exclude<SqlValue, null>) =>
  v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v);

function d1Like(...args: SqlValue[]): number | null {
  const [pattern, value, escape] = args;
  // SQLite checks the pattern's length before looking at NULLs.
  if (
    pattern != null &&
    new TextEncoder().encode(sqlText(pattern)).length > D1_LIKE_PATTERN_MAX_BYTES
  ) {
    throw new Error("LIKE or GLOB pattern too complex");
  }
  if (pattern == null || value == null || escape === null) return null;
  const re = likeRegExp(sqlText(pattern), escape === undefined ? undefined : sqlText(escape));
  return re?.test(sqlText(value).replace(/[A-Z]+/g, (c) => c.toLowerCase())) ? 1 : 0;
}

/** One compiled pattern per LIKE pattern: a statement asks for the same few on every row. */
const likePatterns = new Map<string, RegExp | null>();
/** The pattern, for text with A-Z folded; null when it matches nothing. */
function likeRegExp(pat: string, esc: string | undefined): RegExp | null {
  const key = `${esc ?? ""}\u0000${pat}`;
  const known = likePatterns.get(key);
  if (known !== undefined) return known;
  if (esc !== undefined && [...esc].length !== 1) {
    throw new Error("ESCAPE expression must be a single character");
  }
  const fold = (c: string) => (c >= "A" && c <= "Z" ? c.toLowerCase() : c);
  let re = "";
  const chars = [...pat];
  let trailingEscape = false; // matches nothing, as in SQLite
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (esc !== undefined && c === esc) {
      if (i + 1 === chars.length) trailingEscape = true;
      else re += literal(fold(chars[++i]!));
    } else if (c === "%") re += "[\\s\\S]*";
    else if (c === "_") re += "[\\s\\S]";
    else re += literal(fold(c));
  }
  const made = trailingEscape ? null : new RegExp(`^${re}$`, "u");
  likePatterns.set(key, made);
  return made;
}
const literal = (c: string) => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** D1 refuses a SELECT joined from more than 5 (SQLITE_LIMIT_COMPOUND_SELECT); node:sqlite takes 500. */
export const D1_COMPOUND_SELECT_MAX = 5;
export function checkCompoundSelects(sql: string): void {
  // One counter per open parenthesis; text in quotes and comments does not count.
  const terms = [1];
  const tokens = /'(?:[^']|'')*'|"[^"]*"|--[^\n]*|[()]|\b(?:UNION|INTERSECT|EXCEPT)\b/gi;
  for (const [t] of sql.matchAll(tokens)) {
    if (t === "(") terms.push(1);
    else if (t === ")") terms.pop();
    else if (/^[uie]/i.test(t) && ++terms[terms.length - 1]! > D1_COMPOUND_SELECT_MAX)
      throw new Error("too many terms in compound SELECT");
  }
}

const MIGRATIONS = [
  "0001_directory.sql",
  "0002_government_census_fields.sql",
  "0003_website_absences.sql",
  "0004_government_dissolutions.sql",
  "0005_government_websites.sql",
  "0006_civic_essentials.sql",
  "0010_drop_governments_website_columns.sql",
  "0020_meetings.sql",
  "0021_meetings_depth.sql",
  "0022_meetings_keys.sql",
  "0023_census_finance.sql",
  "0024_agenda_items.sql",
  "0025_agenda_items_superseded.sql",
  "0026_agenda_item_votes_source.sql",
  "0027_officials.sql",
  "0028_epa_water_systems.sql",
  "0029_census_employment.sql",
  "0030_census_bps.sql",
  "0031_opioid_payments.sql",
  "0032_government_name_tokens.sql",
  "0033_site_events.sql",
  "0034_export_requests.sql",
  "0035_agenda_title_name_screen.sql",
  "0036_reports.sql",
  "0037_essentials_recheck_index.sql",
];

const builtin = (name: string) => import(/* @vite-ignore */ `node:${name}`);

/**
 * `through`: stop after this migration file, to test a migration against the schema it ran on
 * (the 0005 backfill needs the columns 0010 drops).
 */
export async function migratedD1(
  opts: { through?: string } = {},
): Promise<{ db: D1Database; sqlite: SqliteDatabase }> {
  const { DatabaseSync } = (await builtin("sqlite")) as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  const { readFileSync } = (await builtin("fs")) as {
    readFileSync: (path: URL, enc: "utf8") => string;
  };
  const sqlite = new DatabaseSync(":memory:");
  sqlite.function("like", { deterministic: true, varargs: true }, d1Like);
  const last = opts.through ? MIGRATIONS.indexOf(opts.through) : MIGRATIONS.length - 1;
  for (const file of MIGRATIONS.slice(0, last + 1)) {
    sqlite.exec(readFileSync(new URL(`../../../migrations/${file}`, import.meta.url), "utf8"));
  }

  const execute = (sql: string, params: unknown[]) => {
    checkCompoundSelects(sql);
    const results = sqlite.prepare(sql).all(...params);
    const changes = Number(sqlite.prepare("SELECT changes() c").get()?.c ?? 0);
    return { results, success: true, meta: { changes } };
  };
  const statement = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: (column?: string) => {
      const row = execute(sql, params).results[0] ?? null;
      return Promise.resolve(row && column ? row[column] : row);
    },
    all: () => Promise.resolve(execute(sql, params)),
    run: () => Promise.resolve(execute(sql, params)),
  });
  const db = {
    prepare: (sql: string) => statement(sql),
    batch: (list: { all: () => Promise<unknown> }[]) => {
      const out: unknown[] = [];
      return list
        .reduce(
          (p, s) =>
            p
              .then(() => s.all())
              .then((r) => {
                out.push(r);
              }),
          Promise.resolve(),
        )
        .then(() => out);
    },
  } as unknown as D1Database;
  return { db, sqlite };
}

/** Inserts a snapshot and governments; returns nothing (ids are the caller's). */
export function seedGovernments(
  sqlite: SqliteDatabase,
  govs: {
    id: string;
    name: string;
    state?: string;
    county?: string;
    status?: string;
    population?: number;
  }[],
  opts: { snapshot?: boolean } = {},
): void {
  if (opts.snapshot !== false) {
    sqlite
      .prepare(
        `INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
         VALUES (1, 'census_gus', 'x', 'k', 's', 1, '2026-10-01')`,
      )
      .all();
  }
  for (const g of govs) {
    sqlite
      .prepare(
        `INSERT INTO governments (id, name, gov_type, state, county_name, snapshot_id,
                                  population, updated_at)
         VALUES (?, ?, 'township', ?, ?, 1, ?, '2026-10-01')`,
      )
      .all(g.id, g.name, g.state ?? "IN", g.county ?? "ADAMS", g.population ?? 100);
    // Layer 1's row, as the 0005 backfill would leave it.
    if (g.status && g.status !== "unresolved") {
      sqlite
        .prepare(
          `INSERT INTO government_websites (government_id, status, updated_at)
           VALUES (?, ?, '2026-10-01')`,
        )
        .all(g.id, g.status);
    }
  }
}
