// Finds every place in the source whose SQL reads text a platform wrote (agenda titles, sections,
// actions, motions, meeting names), for public-text-guard.test.ts. It parses the TypeScript, so a
// template literal is read with its ${...} holes left out: `${publicTitleSql("a")} AS title` is not
// a raw read, `a.title` is.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const PROJECT = fileURLToPath(new URL("../../../", import.meta.url).href);
/** Source folders of code that can reach D1 or a public page. */
export const SCANNED = ["core/src", "workers/api/src", "workers/mcp/src", "workers/site/src"];

/** Tables holding platform text, and the columns of theirs that can name a person. */
const TABLES =
  /\b(?:agenda_items|agenda_item_votes|agenda_item_attachments|meetings|meeting_documents|page_meeting_extractions)\b/;
export const TEXT_COLUMNS = [
  "title",
  "section",
  "action",
  "motion",
  "outcome_raw",
  "matter_file",
  "body",
  "label",
] as const;
/** A column used, not a name given to a result ("... AS title"). */
const COLUMN = new RegExp(
  `(?<!\\bAS\\s+)(?:\\b(\\w+)\\.)?\\b(${TEXT_COLUMNS.join("|")})\\b(?!\\s*\\()`,
  "gi",
);
/** A piece of a select list kept in its own constant ("m.body m_body, m.title m_title"). */
const FRAGMENT = new RegExp(`(?:^|[\\s,(])[a-z]\\w{0,9}\\.(?:${TEXT_COLUMNS.join("|")})\\b`);
const LABELLED = /\b(?:agenda_item_attachments|meeting_documents)\b/;
const SQL_WORD = /\b(?:SELECT|FROM|JOIN|WHERE|UPDATE|INSERT|WITH)\b/;

/** How often each raw platform column is used; `*` = every column. */
export type RawUses = Record<string, number>;

/**
 * The raw platform columns one SQL text uses, with how often: a count, so a second raw use of a
 * column that is already searched (`a.title LIKE ...`) still shows as a change.
 */
export function rawColumns(sql: string): RawUses {
  const plain = sql.replace(/--[^\n]*/g, " ").replace(/'(?:[^']|'')*'/g, "''");
  const isSql = SQL_WORD.test(plain) && TABLES.test(plain);
  if (!isSql && (/[<>]\/?[a-z]/i.test(plain) || !FRAGMENT.test(plain))) return {};
  const found: RawUses = {};
  const add = (c: string) => (found[c] = (found[c] ?? 0) + 1);
  for (const m of plain.matchAll(COLUMN)) {
    if (m[1]?.toLowerCase() === "excluded") continue;
    // Other tables have a `label` of our own making (essential_locations, meeting sources).
    if (/^label$/i.test(m[2]!) && !LABELLED.test(plain)) continue;
    add(m[2]!.toLowerCase());
  }
  if (/\bSELECT\s+(?:\w+\.)?\*|,\s*\w+\.\*/.test(plain)) add("*");
  return found;
}

/** Raw platform columns per site ("core/src/trust.ts#ITEM_COLUMNS"). */
export function textSites(file: string, source: string): Map<string, RawUses> {
  const src = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const sites = new Map<string, RawUses>();
  const visit = (node: ts.Node, owner: string): void => {
    let site = owner;
    // The outermost named declaration names the site; an unnamed route handler takes its path.
    if (!site) {
      if (
        (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name)
      )
        site = node.name.text;
      else if (
        ts.isCallExpression(node) &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      )
        site = node.arguments[0].text;
    }
    let sql: string | null = null;
    if (ts.isStringLiteralLike(node)) sql = node.text;
    else if (ts.isTemplateExpression(node))
      sql = node.head.text + node.templateSpans.map((s) => ` ? ${s.literal.text}`).join("");
    if (sql !== null) {
      const uses = Object.entries(rawColumns(sql));
      if (uses.length > 0) {
        const key = `${file}#${site || "(top level)"}`;
        const all = sites.get(key) ?? {};
        for (const [c, n] of uses) all[c] = (all[c] ?? 0) + n;
        sites.set(key, all);
      }
    }
    ts.forEachChild(node, (child) => visit(child, site));
  };
  visit(src, "");
  return sites;
}

/** Every site of the scanned folders, tests left out. */
export function allTextSites(): Map<string, RawUses> {
  const out = new Map<string, RawUses>();
  for (const dir of SCANNED) {
    const names = readdirSync(join(PROJECT, dir), { recursive: true }) as string[];
    for (const name of names.sort()) {
      if (!name.endsWith(".ts") || name.includes("__tests__")) continue;
      const file = `${dir}/${name}`;
      for (const [k, v] of textSites(file, readFileSync(join(PROJECT, file), "utf8")))
        out.set(k, v);
    }
  }
  return out;
}
