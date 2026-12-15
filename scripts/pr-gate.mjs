#!/usr/bin/env node
// PR privacy and safety gate (Desk task odw-build-ci-privacy-safety). Scans the lines a pull
// request ADDS (never the whole tree) and exits 1 when any of them holds:
//   secret      a token, private key or assigned secret value
//   cf_id       a 32-hex value (a real Cloudflare D1/KV/account id; placeholders are not hex)
//   email       an address outside the allowlist (see ALLOWED_EMAIL below)
//   name        a likely private individual's name in a test, fixture or data file
// What it checks and how to answer a finding: docs/pr-gate.md.
//
//   node scripts/pr-gate.mjs [--base origin/main] [--core projects/gap-map/core/dist/index.js]
//
// Output lists rule, file and line only, never the matched text (a leaked value must not be
// copied into a CI log). A line carrying `pr-gate: allow` is skipped: a deliberate, reviewable
// exception (for example a synthetic name in the name screen's own tests).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
  /\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|APIKEY)[A-Z0-9_]*\s*[=:]\s*["']?(?![A-Z0-9_]*PLACEHOLDER)(?!your[-_])(?!<)(?!\$\{)(?!process\.env)(?!env\.)(?!secrets\.)[A-Za-z0-9+/_-]{24,}/,
];

// ── Cloudflare resource ids ─────────────────────────────────────────────────────────────────
// D1, KV and account ids are 32 hex characters. The placeholders the rules allow
// (D1_ID_RESOLVED_IN_CI, *_PLACEHOLDER) are not hex, so any 32-hex run is a finding. A run needs
// a letter and a digit, so a plain number does not trip it; 64-hex hashes are longer and skip.
const HEX32 = /(?<![0-9A-Za-z/.=#-])[0-9a-f]{32}(?![0-9A-Za-z-])/g;
// Content hashes and blob names also come as 32 hex: a URL path segment (after "/") or a line that
// says it is a hash. An id never sits in either place.
const HASH_CONTEXT = /\b(?:md5|sha-?\d*|hash|etag|checksum|digest|blob)\b/i;
export function hasCloudflareId(line) {
  if (HASH_CONTEXT.test(line)) return false;
  return (line.match(HEX32) ?? []).some((h) => /[a-f]/.test(h) && /[0-9]/.test(h));
}

// ── email addresses ─────────────────────────────────────────────────────────────────────────
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Reserved test domains: example.*, .test, .invalid, .localhost, the GitHub noreply domain. */
const TEST_DOMAIN =
  /(^|\.)(example\.[a-z]+|example|test|invalid|localhost|users\.noreply\.github\.com)$/i;
/** The project's own aliases (docs/pr-gate.md). */
const PROJECT_ALIASES = new Set(["contact@opendataworks.org", "exports@mail.opendataworks.org"]);
/** Redaction placeholders the public-snapshot scrubber writes. */
const PLACEHOLDER_LOCAL = new Set(["name.removed", "someone"]);

export function isAllowedEmail(addr) {
  const at = addr.lastIndexOf("@");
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
/** Test names, code and prose are not names; only quoted strings and delimited cells are read. */
export function nameCandidates(line) {
  const out = [];
  for (const m of line.matchAll(/"((?:[^"\\]|\\.){6,})"|'((?:[^'\\]|\\.){6,})'|`([^`$]{6,})`/g)) {
    out.push(m[1] ?? m[2] ?? m[3]);
  }
  if (out.length === 0 && /,|\t/.test(line) && !/[{};=]/.test(line)) {
    for (const cell of line.split(/[,\t]/)) if (cell.trim().length >= 6) out.push(cell.trim());
  }
  return out.filter((s) => /\s/.test(s.trim()));
}

// ── diff reading ────────────────────────────────────────────────────────────────────────────
/** Added lines of a `git diff -U0` text: [{file, line, text}]. Deleted files add nothing. */
export function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("+++ ")) {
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
 * it returns {flagged}. Returns findings [{rule, file, line}], never the matched text.
 */
export function scanAdded(added, screen) {
  const findings = [];
  for (const { file, line, text } of added) {
    if (SKIP_FILE.test(file) || text.includes(ALLOW_MARKER)) continue;
    const hit = (rule) => findings.push({ rule, file, line });
    if (SECRET_PATTERNS.some((re) => re.test(text))) hit("secret");
    if (hasCloudflareId(text)) hit("cf_id");
    if ((text.match(EMAIL_RE) ?? []).some((a) => !isAllowedEmail(a))) hit("email");
    if (NAME_FILE.test(file) && nameCandidates(text).some((s) => screen(s).flagged)) hit("name");
  }
  return findings;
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
  return import(pathToFileURL(corePath).href).then(({ screenTitle }) => {
    const diff = execFileSync(
      "git",
      ["diff", "-U0", "--no-color", "--no-ext-diff", base.includes("..") ? base : `${base}...HEAD`],
      {
        encoding: "utf8",
        maxBuffer: 1 << 30,
      },
    );
    const findings = scanAdded(addedLines(diff), (s) => screenTitle(s));
    for (const f of findings) process.stdout.write(`${f.rule}\t${f.file}:${f.line}\n`);
    process.stdout.write(
      `pr-gate: ${findings.length} finding(s). Meaning and fixes: docs/pr-gate.md\n`,
    );
    process.exit(findings.length ? 1 : 0);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
