#!/usr/bin/env node
// Builds the clean one-commit public snapshot of this repository (needs/odw-public-repo-plan,
// option a: a fresh public repo from a cleaned snapshot of main; this private repo keeps the
// history). It never pushes. Pushing is a separate step, taken only when the principal says go.
//
//   node scripts/public-snapshot.mjs --out <empty dir outside the repo> \
//     [--ref origin/main] [--names <file>] [--ids <file>] [--report <file.md>] [--commit]
//
// --names  private names list, kept OUTSIDE the repo (same convention as the pilots' REDACT_FILE).
//          One name per line; `#` starts a comment. A line `!<name>\t<path>` exempts one file
//          (a different person with the same name, e.g. an official). Without it the private
//          names scan is skipped and the report says so (that blocks a release).
// --ids    real Cloudflare resource ids, one per line, kept outside the repo; any hit blocks.
// --commit git init + one commit in --out with a noreply author (--author "Name <email>").
//
// Exit 0: snapshot built and every blocking scan is clean. Exit 1: a blocking scan has hits.
// The report lists counts and file paths only, never the matched names or addresses.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_AUTHOR = "Open Data Works <open-data-works@users.noreply.github.com>";

/** Workflows that deploy or need Cloudflare secrets; the public mirror must not carry them. */
export const DEPLOY_WORKFLOWS = ["deploy.yml", "gap-map-backup.yml"];

// Paths never published, even if tracked. Local secrets files are also caught by the scan.
export const EXCLUDE = [
  /(^|\/)\.dev\.vars$/,
  /(^|\/)\.env(\.(?!example$).*)?$/,
  /(^|\/)\.claude\/settings\.local\.json$/,
  // The principal's choice for v1 (2026-12-06): .claude/ rules and skills are published; the
  // harness settings and the private decisions log are not.
  /^\.claude\/settings\.json$/,
  /^docs\/decisions\.md$/,
  // The mirror never deploys or backs up: those workflows need Cloudflare secrets and would
  // fail red there. Every workflow in DEPLOY_WORKFLOWS is left out; CI and Docs stay.
  ...DEPLOY_WORKFLOWS.map((f) => new RegExp(`^\\.github/workflows/${f.replace(/\./g, "\\.")}$`)),
];

// Scraped page text that carries officials' contact details (street addresses, phones, staff
// mailboxes). The finding (name, page, verdict) stays; the copied page text goes.
export const SANITIZE = {
  "docs/research/officials-roster/handcheck-roster-pages.json": (text) => {
    const doc = JSON.parse(text);
    for (const row of doc.rows ?? [])
      if (typeof row.context === "string") row.context = "[page text removed: contact details]";
    return JSON.stringify(doc, null, 2) + "\n";
  },
};

// ── claude.ai links ─────────────────────────────────────────────────────────────────────────
const SESSION_RE = /claude\.ai\/code\/(?!session_redacted\d+\b)(session_[A-Za-z0-9]+)/g;
const OTHER_CLAUDE_RE =
  /claude\.ai\/(artifact|chat|project|share|code)\/(?!session_redacted\d)(?!redacted\b)[A-Za-z0-9_-]+/g;

/** Replace private session ids with stable placeholders (distinct ids stay distinct for tests). */
export function redactClaudeLinks(text, sessionMap) {
  let out = text.replace(SESSION_RE, (_m, id) => {
    if (!sessionMap.has(id))
      sessionMap.set(id, `session_redacted${String(sessionMap.size + 1).padStart(2, "0")}`);
    return `claude.ai/code/${sessionMap.get(id)}`;
  });
  out = out.replace(OTHER_CLAUDE_RE, (_m, kind) => `claude.ai/${kind}/redacted`);
  return out;
}

// ── email addresses ─────────────────────────────────────────────────────────────────────────
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Reserved or synthetic domains: test data and tooling, never a real person. */
const KEEP_DOMAIN =
  /(^|\.)(example\.(com|net|org|gov|edu)|example|test|invalid|localhost|x\.gov|users\.noreply\.github\.com|anthropic\.com)$/i;
/** Personal mail providers: any address there is a person's, so the local part is masked. */
const FREE_MAIL =
  /^(?:(?:gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|protonmail|comcast|verizon|att|sbcglobal|bellsouth|charter|cox|earthlink|roadrunner|frontier|windstream|juno|netzero|mail|gmx|zoho)\.(?:com|net)|proton\.me|rr\.com)$/i;
/** Office mailboxes: organizational, not a person. */
const ROLE_LOCAL =
  /^(clerk|info|admin|mayor|contact|office|city|town|webmaster|records|finance|planning|elections?|support|help|no-?reply|council|manager|treasurer|assessor|permits?|building|zoning|hr|jobs|press|media|news|board|selectboard|supervisors?|auditor|recorder|court|police|fire|library|parks|water|publicworks|web|general|reception|secretary|township|village|county|tax|taxes|collector|codes?|townclerk|cityclerk|villageclerk|deputyclerk|townhall|cityhall|commissioners?|utilities|billing|voter|registrar|accounting|payroll|purchasing|engineering|sheriff|dispatch|communications|feedback|questions|inquiries|service|services|customerservice|cityhall|clerks|recreation|events|marketing|editor|subscriptions?|newsletter|postmaster|abuse|privacy|security|legal|it)([0-9._-].*)?$/i;

export function classifyEmail(addr) {
  const [local, domain] = [
    addr.slice(0, addr.lastIndexOf("@")),
    addr.slice(addr.lastIndexOf("@") + 1),
  ];
  if (KEEP_DOMAIN.test(domain)) return "keep";
  if (local === "name.removed" || local === "someone") return "keep";
  if (FREE_MAIL.test(domain)) return "personal";
  if (ROLE_LOCAL.test(local)) return "role";
  return "person";
}

/** Mask the local part of person addresses; office mailboxes and reserved domains stay. */
export function redactEmails(text, counts) {
  return text.replace(EMAIL_RE, (addr) => {
    const kind = classifyEmail(addr);
    if (kind === "keep" || kind === "role") return addr;
    counts[kind] = (counts[kind] ?? 0) + 1;
    const domain = addr.slice(addr.lastIndexOf("@") + 1);
    return `${kind === "personal" ? "someone" : "name.removed"}@${domain}`;
  });
}

// ── private names ───────────────────────────────────────────────────────────────────────────
export function loadNames(file) {
  const names = [];
  const exempt = new Map(); // lowercased name -> Set(paths)
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (line.startsWith("!")) {
      const [name, path] = line.slice(1).split("\t");
      if (!exempt.has(name.toLowerCase())) exempt.set(name.toLowerCase(), new Set());
      exempt.get(name.toLowerCase()).add(path);
    } else names.push(line.trim());
  }
  return { names, exempt };
}

export function namesPattern(names) {
  if (names.length === 0) return null;
  const alts = [...names]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s_]+"));
  return new RegExp(`(?<![A-Za-z])(?:${alts.join("|")})(?![A-Za-z])`, "gi");
}

export function redactNames(text, path, pattern, exempt, counter) {
  if (!pattern) return text;
  return text.replace(pattern, (m) => {
    const key = m.replace(/[\s_]+/g, " ").toLowerCase();
    if (exempt.get(key)?.has(path)) return m;
    counter.n += 1;
    return "[name removed]";
  });
}

// ── scans (run on the finished snapshot) ────────────────────────────────────────────────────
const SECRET_PATTERNS = [
  ["private key block", /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ["GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Anthropic/OpenAI key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/],
  ["Slack token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Stripe key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/],
  [
    "assigned secret",
    /\b[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|APIKEY)[A-Z0-9_]*\s*[=:]\s*["']?(?![A-Z0-9_]*PLACEHOLDER)(?!your[-_])(?!<)(?!\$\{)(?!process\.env)(?!env\.)[A-Za-z0-9+/_\-]{24,}/,
  ],
];
const CF_ID_PATTERNS = [
  ["wrangler database_id", /database_id\s*=\s*"(?!D1_ID_RESOLVED_IN_CI)[0-9a-f-]{32,36}"/i],
  ["wrangler kv/r2 id", /^\s*(?:id|preview_id)\s*=\s*"[0-9a-f]{32}"/im],
  ["account_id", /account_?id["']?\s*[=:]\s*["'][0-9a-f]{32}["']/i],
];
const PHONE_RE = /\(?\b[2-9][0-9]{2}\)?[-. ][2-9][0-9]{2}[-. ][0-9]{4}\b/g;

/** This script and its test hold synthetic samples of everything they look for. */
export const SELF = /^scripts\/public-snapshot(\.test)?\.mjs$/;

export function scanText(text, path, ctx) {
  const hits = [];
  if (SELF.test(path)) {
    // Only the checks that use out-of-repo values can hit a real leak here.
    for (const id of ctx.knownIds) if (text.includes(id)) hits.push(["cloudflare_ids", 1]);
    if (ctx.principalEmail && text.toLowerCase().includes(ctx.principalEmail))
      hits.push(["principal_email", 1]);
    if (ctx.namesPattern && ctx.namesPattern.test(text)) hits.push(["private_names", 1]);
    if (ctx.namesPattern) ctx.namesPattern.lastIndex = 0;
    return hits;
  }
  const claude = text.match(OTHER_CLAUDE_RE) ?? [];
  const sessions = (text.match(/claude\.ai\/code\/session_[A-Za-z0-9]+/g) ?? []).filter(
    (s) => !/session_redacted\d+$/.test(s),
  );
  if (claude.length + sessions.length) hits.push(["claude_links", claude.length + sessions.length]);
  const emails = (text.match(EMAIL_RE) ?? []).filter(
    (a) => !["keep", "role"].includes(classifyEmail(a)),
  );
  if (emails.length) hits.push(["emails", emails.length]);
  if (ctx.principalEmail && text.toLowerCase().includes(ctx.principalEmail))
    hits.push(["principal_email", 1]);
  if (ctx.namesPattern) {
    let n = 0;
    for (const m of text.matchAll(ctx.namesPattern)) {
      const key = m[0].replace(/[\s_]+/g, " ").toLowerCase();
      if (!ctx.exempt.get(key)?.has(path)) n += 1;
    }
    if (n) hits.push(["private_names", n]);
  }
  for (const id of ctx.knownIds) if (text.includes(id)) hits.push(["cloudflare_ids", 1]);
  for (const [, re] of CF_ID_PATTERNS) if (re.test(text)) hits.push(["cloudflare_ids", 1]);
  for (const [, re] of SECRET_PATTERNS) if (re.test(text)) hits.push(["secrets", 1]);
  const phones = (text.match(PHONE_RE) ?? []).length;
  const masked = (text.match(/name\.removed@/g) ?? []).length;
  if (phones >= 5 || masked >= 5) hits.push(["contact_heavy", phones + masked]);
  return hits;
}

export const BLOCKING = [
  "claude_links",
  "emails",
  "principal_email",
  "private_names",
  "cloudflare_ids",
  "secrets",
  "secret_files",
];

// ── filesystem helpers ──────────────────────────────────────────────────────────────────────
function walk(dir, root = dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === ".git") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, root, out);
    else out.push(relative(root, p).split(sep).join("/"));
  }
  return out;
}
const isText = (buf) => !buf.subarray(0, 8000).includes(0);
const git = (args, opts = {}) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30, ...opts });

function parseArgs(argv) {
  const a = { ref: "origin/main", author: DEFAULT_AUTHOR, commit: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--commit") a.commit = true;
    else if (k.startsWith("--")) a[k.slice(2)] = argv[++i];
  }
  return a;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const repo = git(["rev-parse", "--show-toplevel"]).trim();
  if (!args.out) throw new Error("--out <dir> is required (an empty directory outside the repo)");
  const out = resolve(args.out);
  if (out === repo || out.startsWith(repo + sep))
    throw new Error("--out must be outside the repository");
  if (existsSync(out) && readdirSync(out).length) throw new Error(`--out ${out} is not empty`);
  mkdirSync(out, { recursive: true });

  const commit = git(["rev-parse", args.ref], { cwd: repo }).trim();
  const tar = execFileSync("git", ["archive", "--format=tar", commit], {
    cwd: repo,
    maxBuffer: 2 ** 31,
  });
  execFileSync("tar", ["-x", "-C", out], { input: tar });

  const names = args.names ? loadNames(args.names) : { names: [], exempt: new Map() };
  const pattern = namesPattern(names.names);
  const knownIds = args.ids
    ? readFileSync(args.ids, "utf8")
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const principalEmail = (process.env.PRINCIPAL_EMAIL ?? "").trim().toLowerCase() || null;

  const sessionMap = new Map();
  const rewrite = { files: new Set(), emails: {}, names: { n: 0 }, excluded: [], sanitized: [] };
  const files = walk(out);
  for (const f of files) {
    if (EXCLUDE.some((re) => re.test(f))) {
      execFileSync("rm", ["-f", join(out, f)]);
      rewrite.excluded.push(f);
      continue;
    }
    const buf = readFileSync(join(out, f));
    if (!isText(buf) || SELF.test(f)) continue;
    const before = buf.toString("utf8");
    let text = SANITIZE[f] ? SANITIZE[f](before) : before;
    if (SANITIZE[f]) rewrite.sanitized.push(f);
    text = redactClaudeLinks(text, sessionMap);
    text = redactEmails(text, rewrite.emails);
    text = redactNames(text, f, pattern, names.exempt, rewrite.names);
    if (text !== before) {
      writeFileSync(join(out, f), text);
      rewrite.files.add(f);
    }
  }

  // Rewrites change line lengths; re-run the repo's Prettier on the changed files so the
  // snapshot passes `pnpm format:check` like main does.
  const prettier = join(repo, "node_modules", ".bin", "prettier");
  const toFormat = [...rewrite.files].filter((f) => /\.(ts|tsx|js|json|md)$/.test(f));
  let formatted = "skipped (no node_modules/.bin/prettier in the repo; run pnpm install)";
  if (existsSync(prettier) && toFormat.length) {
    execFileSync(prettier, ["--write", "--log-level", "warn", ...toFormat], { cwd: out });
    formatted = `${toFormat.length} file(s) re-formatted`;
  }

  // Scan the finished tree.
  const ctx = { namesPattern: pattern, exempt: names.exempt, knownIds, principalEmail };
  const findings = {}; // category -> [{path, count}]
  const add = (cat, path, count) => (findings[cat] ??= []).push({ path, count });
  const final = walk(out);
  for (const f of final) {
    if (
      /(^|\/)(\.env(\..*)?|\.dev\.vars|id_rsa|id_ed25519|[^/]*\.pem|[^/]*\.p12|credentials\.json)$/.test(
        f,
      )
    )
      add("secret_files", f, 1);
    const buf = readFileSync(join(out, f));
    if (!isText(buf)) continue;
    const agg = {};
    for (const [cat, n] of scanText(buf.toString("utf8"), f, ctx)) agg[cat] = (agg[cat] ?? 0) + n;
    for (const [cat, n] of Object.entries(agg)) add(cat, f, n);
  }
  const contactCount = final.filter(
    (f) => f.endsWith(".md") && /`CONTACT`/.test(readFileSync(join(out, f), "utf8")),
  ).length;

  let committed = null;
  if (args.commit) {
    const m = /^(.*) <(.*)>$/.exec(args.author);
    if (!m || !/noreply/i.test(m[2])) throw new Error("--author must be 'Name <noreply address>'");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: m[1],
      GIT_AUTHOR_EMAIL: m[2],
      GIT_COMMITTER_NAME: m[1],
      GIT_COMMITTER_EMAIL: m[2],
    };
    git(["init", "-q", "-b", "main"], { cwd: out });
    git(["add", "-A"], { cwd: out });
    git(
      [
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-q",
        "-m",
        "Open Data Works: initial public release",
      ],
      { cwd: out, env },
    );
    committed = git(["log", "-1", "--format=%H %an <%ae>"], { cwd: out }).trim();
  }

  const blocking = BLOCKING.filter((c) => findings[c]?.length);
  const lines = [
    `# Public snapshot scan`,
    ``,
    `- Source: \`${args.ref}\` at \`${commit.slice(0, 12)}\``,
    `- Files in snapshot: ${final.length}`,
    `- Commit: ${committed ? `one commit, author \`${committed.split(" ").slice(1).join(" ")}\`` : "not created (run with --commit)"}`,
    `- Contact: ${contactCount ? `\`CONTACT\` placeholder in ${contactCount} file(s), to be replaced with the project address` : "no CONTACT placeholder found"}`,
    `- Private names scan: ${pattern ? `${names.names.length} names from an out-of-repo list` : "SKIPPED (no --names list): not releasable"}`,
    `- Known Cloudflare ids checked: ${knownIds.length}`,
    `- Prettier: ${formatted}`,
    ``,
    `## Rewrites applied`,
    ``,
    `| What | Count |`,
    `| --- | --- |`,
    `| Files changed | ${rewrite.files.size} |`,
    `| claude.ai session ids replaced (distinct) | ${sessionMap.size} |`,
    `| Personal-provider addresses masked | ${rewrite.emails.personal ?? 0} |`,
    `| Staff (person-like) addresses masked | ${rewrite.emails.person ?? 0} |`,
    `| Private names replaced with [name removed] | ${rewrite.names.n} |`,
    `| Files excluded | ${rewrite.excluded.length} |`,
    `| Scraped page text stripped (files) | ${rewrite.sanitized.length} |`,
    ``,
    `## Changed files`,
    ``,
    ...[...rewrite.files].sort().map((f) => `- \`${f}\``),
    ``,
    `## Scan of the finished snapshot`,
    ``,
    `Blocking: ${blocking.length ? blocking.join(", ") : "none"}`,
    ``,
    `| Category | Blocking | Files | Hits |`,
    `| --- | --- | --- | --- |`,
    ...[...BLOCKING, "contact_heavy"].map((c) => {
      const rows = findings[c] ?? [];
      return `| ${c} | ${BLOCKING.includes(c) ? "yes" : "review"} | ${rows.length} | ${rows.reduce((s, r) => s + r.count, 0)} |`;
    }),
    ``,
    ...Object.entries(findings).flatMap(([c, rows]) => [
      `### ${c}`,
      ``,
      ...rows.map((r) => `- \`${r.path}\` (${r.count})`),
      ``,
    ]),
  ];
  const report = lines.join("\n");
  if (args.report) writeFileSync(args.report, report + "\n");
  process.stdout.write(report + "\n");
  process.exitCode = blocking.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
