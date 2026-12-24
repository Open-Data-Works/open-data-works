#!/usr/bin/env node
// Privacy check over ALL of docs/research (docs/pr-gate.md). pr-gate.mjs reads only the lines a PR
// adds; the research folders are published whole, so this reads every file, every run. It fails on:
//   email     an address outside the pr-gate allowlist
//   phone     a phone number
//   name      a person-like name (core's screenTitle) that nobody has reviewed
//   comment   a quote that records what a resident said or wrote. One exception: a tracker row that
//             says so itself (`resident_words: true`) and leaves no name in the quote
//   excerpt   a stored excerpt holding more than the row's own quote (the text around a quote can
//             name speakers), or one no row uses
//
//   node scripts/research-privacy.mjs [--root docs/research] [--core <core dist>] [--review]
//
// Output lists rule, file and row or line only, never the matched text. Reviewed names (officials
// in office, staff, companies, places) are kept as hashes in research-privacy-reviewed.json, per
// folder. After READING each new hit, `--review` adds them; a private person's name is redacted
// with "[name removed]", never reviewed. The screen is a floor: it misses some names, so a hand
// check still reads the quotes.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EMAIL_RE, isAllowedEmail } from "./pr-gate.mjs";

const REVIEWED = fileURLToPath(new URL("./research-privacy-reviewed.json", import.meta.url));

/** The officials roster's own tables: every name in them is a seat holder from a public roster. */
const OFFICIALS_FILE = /^officials-roster\/[^/]+\.(csv|json)$/;

/** Separators are required, so account numbers do not read as phones; nor do longer id runs. */
export const PHONE_RE =
  /(?<!\d)(?<!\d[.\-/])(?<!\$)(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\) ?[.-]? ?|[2-9]\d{2}(?: ?[.-] ?|[ /]))[2-9]\d{2}(?: ?[.-] ?| )\d{4}(?!\d)(?!-\d)/;
/** Text as the phone pattern reads it: one kind of space and hyphen, and no links. */
const phoneText = (s) =>
  s
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s/g, " ");

const WHO = "(?:residents?|citizens?|members? of the public|speakers?|commenters?)";
/** Wording that only a resident's comment, letter or its minutes summary carries. A floor. */
export const COMMENT_RE = [
  /\bmy name is\b|\bI(?: am|'m|’m) writing\b|\bdear (?:mayor|council|commission|supervisor|board)/i,
  new RegExp(`\\b${WHO}(?: #?\\d+)?\\b\\W+(?:\\w+\\W+){0,3}?(?:spoke|voiced|expressed|commented|urged|advocated|complained|opposed|asked about)\\b`, "i"), // prettier-ignore
  new RegExp(`\\b(?:letters?|e-?mails?|correspondence|requests?|comments?) (?:from|by) (?:an? |the |several |\\d+ )?(?:area |local )?${WHO}\\b`, "i"), // prettier-ignore
  /\b(?:several|many|\d+) (?:persons?|people|individuals|neighbors) (?:spoke|commented|voiced)\b/i,
  // Members of the body, staff and applicants speak at meetings too; that is the record's business.
  /(?<!\b(?:council ?(?:member|man|woman)|commissioner|mayor|supervisor|alder\w*|trustee|director|chief|sheriff|attorney)\b.{0,40})\bspoke (?:in (?:favor|support|opposition)|against)\b/i,
  /(?<!\b(?:applicants?|petitioners?|representatives?|staff)\b.{0,20})\bappeared before (?:the )?(?:council|board|commission)\b/i,
  /\bhear from (?:a|an|the) (?:citizen|resident|group representative|member of the public)\b/i,
  /\bpublic presentation from\b|^\W*(?:scheduled )?public comments?(?: on\b[^;]*|\s*[-–—:].*|\W*)$/i,
];
/** Columns that hold the record's words. Our own descriptions (`item`, `claim`) are not quotes. */
const RECORD_COL = /quote|excerpt|passage|title|matter_type|section/i;
/** An official act that cites residents ("WHEREAS, residents have expressed ...;") is no comment. */
const isComment = (text) =>
  COMMENT_RE.some((re) => re.test(text.replace(/\bwhereas\b[^;]*/gi, " ")));

/** Rows of a CSV: arrays of cells. Quoted cells may hold commas, quotes and line breaks. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

/** Tracker rows may carry a resident's words when the row says so: the page then prints a note. */
const TRACKER_ROWS = /^trackers\/[^/]+\/rows\.json$/;
const NAME = "\\p{Lu}[\\p{L}.'’-]*(?: \\p{Lu}[\\p{L}.'’-]*){1,3}";
/** Where a speaker's name stands in minutes and speaker lists: the name screen misses many there. */
const NAMED_SPEAKER = new RegExp(
  `${NAME},? (?:did not appear|appeared|spoke|expressed|voiced|commented|urged|asked|to appear|to address|regarding|letter)\\b|\\bfrom ${NAME}|\\((?!In Person\\))${NAME}\\)|(?:^\\W*|\\d ?[ap]m\\W+)${NAME} ?(?:-|–|:|and \\p{Lu})`,
  "u",
);
/** A resident's words that name nobody: the row is marked, and neither rule finds a name. */
export const isMarkedAndNameless = (file, row, text, screen) =>
  TRACKER_ROWS.test(file) &&
  row?.resident_words === true &&
  !screen(text).flagged &&
  !NAMED_SPEAKER.test(text);

/** Every text of a file as {at, col, text}; `at` is a row id or a line number. */
export function textsOf(file, content) {
  if (file.endsWith(".csv")) {
    const [head = [], ...rows] = parseCsv(content);
    return rows.flatMap((r, n) =>
      r.map((text, k) => ({
        at: /^[\w-]*\d[\w-]*$/.test(r[0]) ? r[0] : `row ${n + 2}`,
        col: head[k] ?? "",
        text,
      })),
    );
  }
  if (/\.jsonl?$/.test(file)) {
    const out = [];
    const walk = (v, col, at, row) => {
      if (typeof v === "string") out.push({ at, col, text: v, row });
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, col, at || String(i), row));
      else if (v && typeof v === "object") {
        const id = String(v.row_id ?? v.id ?? v.item_id ?? at);
        for (const [k, x] of Object.entries(v)) {
          out.push({ at: id, col: "key", text: k });
          walk(x, k, id, v);
        }
      }
    };
    const parts = file.endsWith("l") ? content.split("\n") : [content];
    parts.forEach((p, n) => {
      if (p.trim()) walk(JSON.parse(p), "", file.endsWith("l") ? `line ${n + 1}` : "");
    });
    return out;
  }
  return content.split("\n").map((text, n) => ({ at: `line ${n + 1}`, col: "", text }));
}

const MASK = "[name withheld]";
/** The spans screenTitle masked, read back by aligning the masked text with the original. */
export function maskedSpans(text, masked) {
  const parts = masked.split(MASK);
  const out = [];
  let at = (parts[0] ?? "").length;
  for (const part of parts.slice(1)) {
    const next = part ? text.indexOf(part, at) : text.length;
    out.push(text.slice(at, next < 0 ? text.length : next).trim());
    at = (next < 0 ? text.length : next) + part.length;
  }
  return out;
}

/** What the reviewed list stores: folder + name, hashed, so the list republishes no name. */
export function reviewKey(file, span) {
  const folder = file.includes("/") ? file.slice(0, file.indexOf("/")) : "";
  const name = span.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha256").update(`${folder}|${name}`).digest("hex").slice(0, 16);
}

/** One file's findings: [{rule, file, at, key?}]. Never carries the matched text. */
export function scanFile(file, content, screen, reviewed) {
  const found = [];
  for (const { at, col, text, row } of textsOf(file, content)) {
    if (text.length < 6) continue;
    const hit = (rule, key) => found.push({ rule, file, at, ...(key ? { key } : {}) });
    if ((text.match(EMAIL_RE) ?? []).some((a) => !isAllowedEmail(a))) hit("email");
    if (/^https?:\S+$/.test(text)) continue;
    if (PHONE_RE.test(phoneText(text))) hit("phone");
    if (RECORD_COL.test(col) && isComment(text) && !isMarkedAndNameless(file, row, text, screen))
      hit("comment");
    const r = OFFICIALS_FILE.test(file) ? { flagged: false } : screen(text);
    if (!r.flagged) continue;
    for (const span of maskedSpans(text, r.masked)) {
      const key = reviewKey(file, span);
      if (!reviewed.has(key)) hit("name", key);
    }
  }
  return found;
}

const words = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const EXCERPT_HEAD =
  /^(?:(?:source_file|sha256|bytes|fetched_at|text_method|source_snapshots id): \S+|\(normalized text: lower case, punctuation removed; the quoted passage only\)|)$/;
/**
 * Data-center excerpt files: known header lines, then only runs of the words their rows quote.
 * Strict, because the name screen cannot read lower-case text. `rows` cite the file.
 */
export function excerptProblem(content, rows) {
  if (rows.length === 0) return true;
  const quotes = rows.map((r) => ` ${words(r.quote)} `);
  const [head, ...excerpts] = content.split("\n---\n");
  if (/[^\x00-\x7f]/.test(excerpts.join(""))) return true; // `words` would drop it unseen
  if (!head.split("\n").every((l) => EXCERPT_HEAD.test(l))) return true;
  return excerpts.some((e) =>
    e.split(" ... ").some((part) => !quotes.some((q) => q.includes(` ${words(part)} `))),
  );
}

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((d) => d.isFile() && !/\.(png|jpe?g|gif|pdf|zip|pyc)$/i.test(d.name))
    .map((d) => join(d.parentPath, d.name))
    .sort();
}

/** Scans a research tree on disk. */
export function scanTree(root, screen, reviewed) {
  const found = [];
  const evidence = join(root, "datacenter-pilot", "datacenter_evidence.csv");
  const byExcerpt = new Map();
  if (existsSync(evidence)) {
    const [head, ...rows] = parseCsv(readFileSync(evidence, "utf8"));
    for (const r of rows) {
      const o = Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]));
      byExcerpt.set(o.snapshot_excerpt, [...(byExcerpt.get(o.snapshot_excerpt) ?? []), o]);
    }
  }
  for (const path of filesUnder(root)) {
    const file = relative(root, path).split(sep).join("/");
    const content = readFileSync(path, "utf8");
    found.push(...scanFile(file, content, screen, reviewed));
    const m = /^datacenter-pilot\/(snapshots\/.+\.txt)$/.exec(file);
    if (m && excerptProblem(content, byExcerpt.get(m[1]) ?? []))
      found.push({ rule: "excerpt", file, at: "file" });
  }
  return found;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : dflt;
  };
  const core = resolve(opt("core", "projects/gap-map/core/dist/index.js"));
  if (!existsSync(core)) {
    process.stderr.write(
      `core is not built (${core}): run pnpm turbo build --filter=@gap-map/core first\n`,
    );
    process.exit(2); // fail closed
  }
  const { screenTitle } = await import(pathToFileURL(core).href);
  const list = JSON.parse(readFileSync(REVIEWED, "utf8"));
  const reviewed = new Set(list.names);
  const found = scanTree(resolve(opt("root", "docs/research")), screenTitle, reviewed);
  for (const f of found) process.stdout.write(`${f.rule}\t${f.file}\t${f.at}\n`);
  let left = found;
  if (args.includes("--review")) {
    if (args.includes("--root")) throw new Error("--review works on docs/research only: keys are per folder"); // prettier-ignore
    for (const f of found) if (f.key) reviewed.add(f.key);
    writeFileSync(
      REVIEWED,
      `${JSON.stringify({ ...list, names: [...reviewed].sort() }, null, 2)}\n`,
    );
    left = found.filter((f) => !f.key);
  }
  process.stdout.write(
    `research-privacy: ${left.length} finding(s). Meaning and fixes: docs/pr-gate.md\n`,
  );
  process.exitCode = left.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
