#!/usr/bin/env node
// Website rules replay: what a change to the website rules (core/src/website-assess.ts,
// website-verify.ts) does to the websites we already list, before it ships. Reads the pages stored
// at each website's last check, judges them with two builds of core, and prints one line:
//
//   replay: 4,620 websites, 167 audited pages; gained 11, lost 0; audited pages newly accepted 0
//
// gained = websites the old rules would withdraw and the new ones keep; lost = the reverse, with
// their candidate ids. Writes nothing to the directory: it only reads the api, and each build's
// own recordExternalPages runs against an in-memory database (lib/local-d1.mjs), so the rules, the
// source rules and the county, namesake, peer-site and parked-site guards are the live ones.
//
//   D=/tmp/.../rules-replay             # outside the repo: page text stays out of git
//   git worktree add $D/old origin/main && (cd $D/old && pnpm install --offline --frozen-lockfile \
//     && pnpm turbo build --filter=@gap-map/core)
//   pnpm turbo build --filter=@gap-map/core
//   node projects/gap-map/scripts/website-rules-replay.mjs --dir $D \
//     --old $D/old/projects/gap-map/core/dist/index.js [--limit 5000] [--pause-ms 100]
//
// --limit N: a fixed sample of N websites (the same ones each run); the audited pages always all.
// Pages are fetched one at a time and kept in --dir, so a rerun is offline; delete the folder to
// start from today's directory. $D/replay.json holds every changed page with both sets of reasons.
//
// Not replayed: a site accepted on a linked page (a directory's civic link, an error homepage), and
// one judged on a page we could not read. Those read the same with both builds.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { adminClient, option } from "./lib/admin.mjs";
import { localD1 } from "./lib/local-d1.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";

logUncaught();
const args = process.argv.slice(2);
const NEW = fileURLToPath(new URL("../core/dist/index.js", import.meta.url));
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
const count = (name, fallback) => {
  const raw = option(args, name, fallback);
  if (raw !== undefined && !/^\d+$/.test(raw)) fail(`--${name} must be a whole number`);
  return raw === undefined ? Infinity : Number(raw);
};

const dirArg = option(args, "dir", undefined);
const oldArg = option(args, "old", undefined);
if (!dirArg || !oldArg) fail("--dir DIR (outside any git checkout) and --old MODULE are required");
const limit = count("limit", undefined);
const pauseMs = count("pause-ms", "100");
const dir = resolve(dirArg);
// Through any symlink too: the nearest folder that exists decides where pages land.
let real = dir;
while (!existsSync(real) && dirname(real) !== real) real = dirname(real);
for (const start of [dir, realpathSync(real)])
  for (let at = start, up = ""; at !== up; up = at, at = dirname(at))
    if (existsSync(join(at, ".git")))
      fail(`--dir ${dirArg} is inside a git checkout (${at}); page text stays out of git`);
if (!existsSync(NEW)) fail("build core first: pnpm turbo build --filter=@gap-map/core");

const builds = {};
for (const [name, path] of [
  ["old", resolve(oldArg)],
  ["new", NEW],
]) {
  if (!existsSync(path)) fail(`--${name}: no such module ${path}`);
  builds[name] = (await import(pathToFileURL(path).href)).recordExternalPages;
  if (typeof builds[name] !== "function") fail(`${path} exports no recordExternalPages`);
}
mkdirSync(join(dir, "pages"), { recursive: true });

let client;
const get = (path) => {
  client ??= adminClient(args, { timeoutMs: 60_000 });
  return withRetry(path, () => client("GET", path));
};
/** Whole files only: one cut short by a stopped run would be read as a page. */
const save = (file, data) => {
  writeFileSync(`${file}.part`, data);
  renameSync(`${file}.part`, file);
};
async function listed(file, path, rowsOf) {
  const at = join(dir, file);
  if (existsSync(at)) return JSON.parse(readFileSync(at, "utf8"));
  const rows = [];
  for (let after = ""; after !== null; ) {
    const page = await get(`${path}?limit=1000${after === "" ? "" : `&after=${after}`}`);
    rows.push(...rowsOf(page));
    after = page.next_after;
  }
  save(at, JSON.stringify(rows));
  return rows;
}

const governments = await listed("governments.json", "/admin/export/page", (p) =>
  p.rows.map((g) => ({
    id: g.government_id,
    name: g.name,
    gov_type: g.gov_type,
    state: g.state,
    county_name: g.county_name,
    is_active: g.is_active,
    website_url: g.website_status === "found" ? g.website_url : null,
  })),
);
const stored = await listed("stored-pages.json", "/admin/websites/stored-pages", (p) => p.items);
const known = new Set(governments.map((g) => g.id));
const order = (c) => createHash("sha256").update(`${c.id}`).digest("hex");
const websites = stored
  .filter((c) => !c.audited)
  .map((c) => [order(c), c])
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .slice(0, limit)
  .map(([, c]) => c);
const chosen = [...websites, ...stored.filter((c) => c.audited)].filter((c) =>
  known.has(c.government_id),
);

const pageFile = (c) => join(dir, "pages", `${c.id}.gz`);
const have = [];
let missing = 0;
for (const [n, c] of chosen.entries()) {
  if (!existsSync(pageFile(c))) {
    try {
      const { body } = await get(`/admin/websites/stored-pages/${c.id}`);
      save(pageFile(c), gzipSync(body));
      await new Promise((r) => setTimeout(r, pauseMs));
    } catch (err) {
      missing++;
      process.stderr.write(`page ${c.id}: ${String(err?.message ?? err).slice(0, 200)}\n`);
      continue;
    }
  }
  have.push(c);
  if ((n + 1) % 1000 === 0) process.stderr.write(`${n + 1}/${chosen.length} pages\n`);
}
if (!have.some((c) => !c.audited)) fail("no stored website page to replay");

/** Every page judged by one build: candidate id → {verdict, reasons}. */
async function judge(recordExternalPages) {
  const { db, sqlite } = localD1();
  sqlite.exec(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at)
               VALUES (1, 'census_gus', 'replay', 'replay', 'replay', 0, '2026-01-01')`);
  const gov = sqlite.prepare(
    `INSERT INTO governments (id, name, gov_type, state, county_name, is_active, snapshot_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, '2026-01-01')`,
  );
  // No candidate_id: a page is then judged for its verdict alone, never kept or held back as the
  // current website (the withdrawal cap would hide every loss past the day's limit).
  const site = sqlite.prepare(
    `INSERT INTO government_websites (government_id, website_url, status, updated_at)
     VALUES (?, ?, 'found', '2026-01-01')`,
  );
  const candidate = sqlite.prepare(
    `INSERT INTO website_candidates (id, government_id, url, source, source_ref, reasons, final_url, found_at, verdict)
     VALUES (?, ?, ?, ?, ?, ?, ?, '2026-01-01', 'checking')`,
  );
  sqlite.exec("BEGIN");
  for (const g of governments) {
    gov.run(g.id, g.name, g.gov_type, g.state, g.county_name, Number(g.is_active));
    if (g.website_url) site.run(g.id, g.website_url);
  }
  for (const c of have)
    // An audited page's own reasons would skip it: a check never touches an audit's verdict.
    candidate.run(
      c.id,
      c.government_id,
      c.url,
      c.source,
      c.source_ref,
      c.audited ? null : c.reasons,
      c.final_url,
    );
  // Each page is judged against the directory as it stands, not as this replay would leave it.
  for (const [table, event] of [
    ["government_websites", "INSERT"],
    ["government_websites", "UPDATE"],
    ["flow_runs", "INSERT"],
  ])
    sqlite.exec(`CREATE TRIGGER replay_${table}_${event} BEFORE ${event} ON ${table}
                 BEGIN SELECT RAISE(IGNORE); END`);
  sqlite.exec("COMMIT");
  const bucket = { put: async () => null };
  for (let i = 0; i < have.length; i += 50) {
    const pages = have.slice(i, i + 50).map((c) => ({
      candidateId: c.id,
      page: {
        status: c.http_status,
        finalUrl: c.final_url,
        contentType: "text/html; charset=utf-8",
        body: gunzipSync(readFileSync(pageFile(c))).toString("utf8"),
      },
    }));
    await recordExternalPages(db, bucket, pages, "worker");
  }
  return new Map(
    sqlite
      .prepare("SELECT id, verdict, reasons FROM website_candidates")
      .all()
      .map((r) => [r.id, { verdict: r.verdict, reasons: JSON.parse(r.reasons ?? "[]") }]),
  );
}

const before = await judge(builds.old);
const after = await judge(builds.new);
const unjudged = have.filter((c) =>
  [before, after].some((m) => m.get(c.id).verdict === "checking"),
).length;
const nameOf = new Map(governments.map((g) => [g.id, `${g.name}, ${g.state}`]));
const changed = have
  .filter((c) => before.get(c.id).verdict !== after.get(c.id).verdict)
  .map((c) => ({
    id: c.id,
    government: nameOf.get(c.government_id),
    url: c.final_url,
    audited: Boolean(c.audited),
    old: before.get(c.id),
    new: after.get(c.id),
  }));
const accepted = (side, audited) =>
  changed.filter((x) => x.audited === audited && x[side].verdict === "accepted");
const gained = accepted("new", false);
const lost = accepted("old", false);
const back = accepted("new", true);
const audited = have.filter((c) => c.audited).length;
save(
  join(dir, "replay.json"),
  `${JSON.stringify({ websites: have.length - audited, audited, missing, unjudged, changed }, null, 1)}\n`,
);
const n = (x) => x.toLocaleString("en-US");
const ids = (list) => (list.length ? ` (${list.map((x) => x.id).join(", ")})` : "");
process.stdout.write(
  `replay: ${n(have.length - audited)} websites, ${n(audited)} audited pages; gained ${n(gained.length)}, ` +
    `lost ${n(lost.length)}${ids(lost)}; audited pages newly accepted ${n(back.length)}${ids(back)}` +
    `${missing ? `; ${n(missing)} pages missing` : ""}${unjudged ? `; ${n(unjudged)} not judged` : ""}\n`,
);
