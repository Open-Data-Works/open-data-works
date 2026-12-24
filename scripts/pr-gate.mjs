#!/usr/bin/env node
// PR privacy and safety gate (Desk task odw-build-ci-privacy-safety). Scans the lines a pull
// request ADDS (never the whole tree) and exits 1 when any of them holds:
//   secret      a token, private key or assigned secret value
//   cf_id       a 32-hex value (a real Cloudflare D1/KV/account id; placeholders are not hex)
//   email       an address outside the allowlist (see ALLOWED_EMAIL below)
//   name        a likely private individual's name in a test, fixture or data file
//   contact     an email, phone number or street address in the generated topic file
// What it checks and how to answer a finding: docs/pr-gate.md.
//
//   node scripts/pr-gate.mjs [--base origin/main] [--core projects/gap-map/core/dist/index.js]
//
// Output lists rule, file and line only, never the matched text (a leaked value must not be
// copied into a CI log). A line carrying `pr-gate: allow` is skipped: a deliberate, reviewable
// exception (for example a synthetic name in the name screen's own tests).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { reviewedKeys, topicWaiver, TOPICS_FILE } from "./pr-gate-topics.mjs";
import { essentialsWaiver, reviewedTexts } from "./pr-gate-essentials.mjs";
import { reviewedPlaces, turnoutWaiver } from "./pr-gate-turnout.mjs";

export const ALLOW_MARKER = "pr-gate: allow";

/** Files the gate does not read: lockfiles carry integrity hashes, not content we authored. */
const SKIP_FILE =
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$|\.(png|jpe?g|gif|ico|pdf|woff2?|zip)$/i;

// ── secrets ─────────────────────────────────────────────────────────────────────────────────
export const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/,
  // Cloudflare API tokens are 40 chars of [A-Za-z0-9_-] assigned to a *_TOKEN / *_KEY name.
  // Any case (password, apiToken, API_TOKEN); the value must be 24+ chars with a digit, so a
  // constant naming a cookie or a placeholder word is not a secret.
  /\b\w*(?:secret|token|password|passwd|api_?key)\w*["']?\s*[=:]\s*["']?(?!\w*PLACEHOLDER)(?!your[-_])(?!<)(?!\$\{)(?!process\.env)(?!env\.)(?!secrets\.)(?=[A-Za-z_+/-]*[0-9])[A-Za-z0-9+/_-]{24,}/i,
];

// ── Cloudflare resource ids ─────────────────────────────────────────────────────────────────
// D1, KV and account ids are 32 hex characters. The placeholders the rules allow
// (D1_ID_RESOLVED_IN_CI, *_PLACEHOLDER) are not hex, so any 32-hex run is a finding. A run needs
// a letter and a digit, so a plain number does not trip it; 64-hex hashes are longer and skip.
const HEX32 = /(?<![0-9A-Za-z_-])[0-9a-f]{32}(?![0-9A-Za-z-])/g;
// Content hashes and blob names also come as 32 hex. Skipped: a hex right after a hash word
// (md5: ..., "sha256": ...) and a hex inside a URL that is not a Cloudflare one (a file name in
// a document link). Account ids in Cloudflare URLs and unquoted KEY=<hex> lines stay flagged.
const HASH_BEFORE = /(?:md5|sha-?\d*|hash|etag|checksum|digest)["']?\s*[:=]?\s*["']?$/i;
export function hasCloudflareId(line) {
  const text = line.replace(/https?:\/\/[^\s"'`)>]+/gi, (u) => (/cloudflare/i.test(u) ? u : " "));
  for (const m of text.matchAll(HEX32)) {
    if (!/[a-f]/.test(m[0]) || !/[0-9]/.test(m[0])) continue;
    if (HASH_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index))) continue;
    return true;
  }
  return false;
}

// ── email addresses ─────────────────────────────────────────────────────────────────────────
export const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Reserved test domains: example.*, .test, .invalid, .localhost, the GitHub noreply domain. */
const TEST_DOMAIN =
  /(^|\.)(example\.[a-z]+|example|test|invalid|localhost|users\.noreply\.github\.com)$/i;
/** The project's own aliases (docs/pr-gate.md). */
const PROJECT_ALIASES = new Set(["contact@opendataworks.org", "exports@mail.opendataworks.org"]);
/** Redaction placeholders the public-snapshot scrubber writes. */
const PLACEHOLDER_LOCAL = new Set(["name.removed", "someone"]);

export function isAllowedEmail(addr) {
  const at = addr.lastIndexOf("@");
  if (/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(addr)) return true; // logo@2x.png
  if (addr.slice(0, at) === "git") return true; // git@github.com:org/repo
  const local = addr.slice(0, at).toLowerCase();
  const domain = addr.slice(at + 1).toLowerCase();
  if (TEST_DOMAIN.test(domain)) return true;
  if (PLACEHOLDER_LOCAL.has(local)) return true;
  return PROJECT_ALIASES.has(`${local}@${domain}`);
}

// ── private names (fixtures and data) ───────────────────────────────────────────────────────
/** Files where an added person-like name is fixture or data: tests, fixtures, data tables. */
const NAME_FILE =
  /(^|\/)(__tests__|fixtures?|data)\/|\.test\.[cm]?[jt]sx?$|\.(csv|tsv|jsonl|sql)$/i;
/** Read whole on every PR, cell by cell and against a reviewed list, by research-privacy.mjs. */
const READ_WHOLE = /^docs\/research\//;

/** Every stretch between two quotes of one kind: no guess at pairs, so none can be skipped. */
const between = (line, quote) =>
  line
    .replace(/\\./g, (m) => (m === `\\${quote}` ? "\0" : m))
    .split(quote)
    .slice(1, -1)
    .map((s) => s.replaceAll("\0", `\\${quote}`));

/** A CSV or TSV row's cells, quoted or not; a doubled quote is one quote. */
const cellsOf = (line, sep) =>
  [
    ...line.matchAll(
      new RegExp(`(?:^|${sep})(?:"((?:[^"]|"")*)"(?=${sep}|\\r?$)|([^${sep}]*))`, "g"),
    ),
  ].map((m) => m[1]?.replaceAll('""', '"') ?? m[2]);

/**
 * The texts of a line the name screen reads. Test names, code and prose are not names: only quoted
 * strings and delimited cells are read. A string that spans lines is read only where a line holds
 * both its quotes.
 */
export function nameCandidates(line, file = "") {
  const out = [`"`, `'`].flatMap((quote) => between(line, quote));
  out.push(...between(line, "`").filter((s) => !s.includes("$")));
  if (file.endsWith(".sql")) out.push(...between(line.replaceAll("''", "\u2019"), `'`));
  if (/\.[ct]sv$/i.test(file) && !READ_WHOLE.test(file)) {
    out.push(...cellsOf(line, /\.tsv$/i.test(file) ? "\t" : ","));
  } else if (/,|\t/.test(line) && !/[{};=]/.test(line)) {
    // Also unquoted cells of a delimited row, even when another cell is quoted.
    out.push(...line.replace(/"(?:[^"\\]|\\.)*"/g, "").split(/[,\t]/));
  }
  return [...new Set(out.map((s) => s.trim()))].filter((s) => s.length >= 6 && /\s/.test(s));
}

// ── diff reading ────────────────────────────────────────────────────────────────────────────
/** Added lines of a `git diff -U0` text: [{file, line, text}]. Deleted files add nothing. */
export function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  let prev = "";
  for (const raw of diff.split("\n")) {
    const header = raw.startsWith("+++ ") && prev.startsWith("--- ");
    prev = raw;
    if (header) {
      file = raw === "+++ /dev/null" ? null : raw.replace(/^\+\+\+ (?:b\/)?/, "");
    } else if (raw.startsWith("@@")) {
      const m = /\+(\d+)/.exec(raw);
      line = m ? Number(m[1]) : 0;
    } else if (raw.startsWith("+") && file !== null) {
      out.push({ file, line, text: raw.slice(1) });
      line += 1;
    }
  }
  return out;
}

/**
 * Scans added lines. `screen(text)` is core's screenTitle (injected so tests need no build);
 * it returns {flagged, masked}. `topics` (pr-gate-topics.mjs) adds the generated topic file's two
 * rules: `waives` excuses a reviewed name there, `contact` finds a contact detail, never excused.
 * `isReviewed` excuses a reviewed text in the turnout file (pr-gate-turnout.mjs) or in the saved
 * essentials pages (pr-gate-essentials.mjs).
 * Returns findings [{rule, file, line}], never the matched text.
 */
export function scanAdded(added, screen, topics = null, isReviewed = () => false) {
  const findings = [];
  for (const { file, line, text } of added) {
    if (SKIP_FILE.test(file)) continue;
    // The marker excuses a name or an email only, never a secret or a Cloudflare id.
    const allowed = text.includes(ALLOW_MARKER);
    const hit = (rule) => findings.push({ rule, file, line });
    if (SECRET_PATTERNS.some((re) => re.test(text))) hit("secret");
    if (hasCloudflareId(text)) hit("cf_id");
    if (!allowed && (text.match(EMAIL_RE) ?? []).some((a) => !isAllowedEmail(a))) hit("email");
    if (topics && file === TOPICS_FILE && nameCandidates(text, file).some((s) => topics.contact(s)))
      hit("contact");
    if (!allowed && NAME_FILE.test(file)) {
      const unexcused = nameCandidates(text, file).some((string) => {
        const { flagged, masked } = screen(string);
        return flagged && !topics?.waives({ file, line, string, masked }) && !isReviewed({ file, string }); // prettier-ignore
      });
      if (unexcused) hit("name");
    }
  }
  return findings;
}

/** The topic file's rules, when the diff touches it: read once, against the generator's own output. */
function topicRules(added, contact, rescreen) {
  if (!added.some((l) => l.file === TOPICS_FILE)) return null;
  const root = fileURLToPath(new URL("../", import.meta.url));
  let identical = true;
  try {
    execFileSync(process.execPath, [resolve(root, "projects/gap-map/scripts/topic-pages.mjs"), "--check"], { stdio: "ignore" }); // prettier-ignore
    // What was compared is the working tree; the diff is of HEAD.
    execFileSync("git", ["diff", "--quiet", "HEAD", "--", TOPICS_FILE, "docs/research/trackers"], { cwd: root }); // prettier-ignore
  } catch {
    identical = false;
  }
  const list = JSON.parse(readFileSync(resolve(root, "scripts/topic-names-reviewed.json"), "utf8"));
  const content = readFileSync(resolve(root, TOPICS_FILE), "utf8");
  return { contact, waives: topicWaiver({ content, identical, reviewed: reviewedKeys(list), contact, rescreen }) }; // prettier-ignore
}

function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : dflt;
  };
  const base = opt("base", "origin/main");
  const corePath = resolve(opt("core", "projects/gap-map/core/dist/index.js"));
  if (!existsSync(corePath)) {
    process.stderr.write(
      `core is not built (${corePath}): run pnpm turbo build --filter=@gap-map/core first\n`,
    );
    process.exit(2); // fail closed: an unrun name screen must not read as a pass
  }
  return import(pathToFileURL(corePath).href).then(
    ({ screenTitle, officeHolders, contactDetail }) => {
      const diff = execFileSync(
        "git",
        [
          "diff",
          "-U0",
          "--no-color",
          "--no-ext-diff",
          base.includes("..") ? base : `${base}...HEAD`,
        ],
        {
          encoding: "utf8",
          maxBuffer: 1 << 30,
        },
      );
      const added = addedLines(diff);
      const list = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
      const waivers = [
        turnoutWaiver(reviewedPlaces(list("turnout-places-reviewed.json"))),
        essentialsWaiver(reviewedTexts(list("essentials-names-reviewed.json")), screenTitle),
      ];
      const contact = (s) => (/^https?:\S+$/.test(s) ? null : contactDetail(s));
      const findings = scanAdded(
        added,
        (s) => screenTitle(s),
        topicRules(added, contact, (s) => screenTitle(s, officeHolders(s)).masked),
        (at) => waivers.some((waives) => waives(at)),
      );
      for (const f of findings) process.stdout.write(`${f.rule}\t${f.file}:${f.line}\n`);
      process.stdout.write(
        `pr-gate: ${findings.length} finding(s). Meaning and fixes: docs/pr-gate.md\n`,
      );
      process.exit(findings.length ? 1 : 0);
    },
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
