/**
 * Quorum notices (principal's request via the chief, 2026-12-20): many platforms list "Notice of
 * Quorum" or "Possible Quorum" entries, which say that enough members of a body may attend an
 * event (a ribbon cutting, a conference) for a quorum. They are not meetings of that body. In
 * production on 2026-12-20: 849 rows in 118 governments (AgendaCenter 419, CivicClerk 294,
 * Legistar 136), plus Rockport TX's "Notice of Potential Quorum".
 *
 * The raw rows stay in `meetings` (the loaders store what the platform lists). They are left out
 * at publish time: the town page and its counts, the meetings page, the single-government export,
 * the v1 release files, and the governing-body stale check. One pattern list, two readers that
 * agree by construction: `isQuorumNotice` (TypeScript) and `quorumNoticeSql` (SQLite LIKE, ASCII
 * case-insensitive, `%` any run), both matching the phrase anywhere in the body or the title.
 *
 * A near miss must stay: "Quorum Court" is the governing body of an Arkansas county.
 * @module
 */

/** The phrases, as SQLite LIKE patterns (lower case; each well under D1's 50-byte LIKE cap). */
export const QUORUM_NOTICE_PATTERNS = [
  "%notice of quorum%",
  "%quorum notice%",
  "%possible quorum%",
  "%potential quorum%",
] as const;

const PHRASES = QUORUM_NOTICE_PATTERNS.map((p) => p.replace(/^%|%$/g, ""));

/** ASCII-only lower case, as SQLite's LIKE folds case. */
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** True when the body or the title names a quorum notice rather than a meeting. */
export function isQuorumNotice(
  body: string | null | undefined,
  title: string | null | undefined,
): boolean {
  return [body, title].some(
    (v) => typeof v === "string" && PHRASES.some((p) => asciiLower(v).includes(p)),
  );
}

/**
 * One text column's half of the test as SQL (NULL is no notice): true when it holds a phrase. A
 * query that groups by body applies it to `body` once per group and to `title` per row.
 */
export function quorumPhraseSql(column: string): string {
  return `(${QUORUM_NOTICE_PATTERNS.map((p) => `COALESCE(${column}, '') LIKE '${p}'`).join(" OR ")})`;
}

/**
 * The same test as SQL for a `meetings` alias: true for a quorum notice. Publish gates add
 * `AND NOT ${quorumNoticeSql("m")}`. The patterns are constants, so they are inlined.
 */
export function quorumNoticeSql(alias: string): string {
  const cols = [`COALESCE(${alias}.body, '')`, `COALESCE(${alias}.title, '')`];
  return `(${cols
    .flatMap((c) => QUORUM_NOTICE_PATTERNS.map((p) => `${c} LIKE '${p}'`))
    .join(" OR ")})`;
}
