#!/usr/bin/env node
// Website rules replay: what a change to the website rules (core/src/website-assess.ts,
// website-verify.ts) does to the websites we already list, before it ships. Reads the pages stored
// at each website's last check, judges them with two builds of core, and prints one line:
//
//   replay: 24,900 of 25,197 websites and 167 audited pages; gained 11, lost 0; audited pages
//   newly accepted 0; 61 websites turned down by both; 297 with no stored page
//
// lost = websites the old rules keep and the new ones would withdraw at the next re-check, with
// their candidate ids; gained = the reverse. "Keep" is each build's own withdrawsWebsite, so a page
// that turns into a wall is not lost, as live; the line counts those apart ("accepted pages the new
// rules cannot read"), since a rule that takes good pages for walls is as wrong. Writes nothing to the directory: it only reads the
// api, and each build's own recordExternalPages runs against an in-memory database
// (lib/local-d1.mjs), so the rules, the source rules and the county, namesake, peer-site and
// parked-site guards are the live ones.
//
//   D=/tmp/.../rules-replay             # outside the repo: page text stays out of git
//   git worktree add $D/old origin/main && (cd $D/old && pnpm install --offline --frozen-lockfile \
//     && pnpm turbo build --filter=@gap-map/core)
//   pnpm --filter @gap-map/core build     # after every rule edit; a stale build is refused
//   node projects/gap-map/scripts/website-rules-replay.mjs --dir $D \
//     --old $D/old/projects/gap-map/core/dist/index.js [--limit 5000] [--hosted] [--pause-ms 100]
//
// Build OLD from today's origin/main each time: an older one can hide a loss.
// --limit N: a fixed sample of N websites (the same ones each run); the audited pages always all.
// --hosted: every page that may sit on another body's site (core's maybeHosted) as well, so
//   "--hosted --limit 3000" is all of those and N of the others. For a change to the hosted-page rules.
// Pages are fetched one at a time and kept in --dir, so a rerun is offline; delete the folder to
// start from today's directory. $D/replay.json holds every changed page with both sets of reasons.
//
// "Turned down by both" cannot count as lost: those websites stand on something the stored page
// alone does not show, such as a linked page (a directory's civic link, an error homepage). Their ids,
// and any change in their reasons, are in replay.json.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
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
const hostedToo = args.includes("--hosted");
const pauseMs = count("pause-ms", "100");
const dir = resolve(dirArg);
// Through any symlink too: the nearest folder that exists decides where pages land.
let real = dir;
while (!existsSync(real) && dirname(real) !== real) real = dirname(real);
for (const start of [dir, realpathSync(real)])
  for (let at = start, up = ""; at !== up; up = at, at = dirname(at))
    if (existsSync(join(at, ".git")))
      fail(`--dir ${dirArg} is inside a git checkout (${at}); page text stays out of git`);
if (!existsSync(NEW)) fail("build core first: pnpm --filter @gap-map/core build");

const under = (folder, ext) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true })
        .map(String)
        .filter((f) => f.endsWith(ext) && !f.includes("__tests__"))
        .sort()
        .map((f) => join(folder, f))
    : [];
const newest = (files) => Math.max(0, ...files.map((f) => statSync(f).mtimeMs));
if (newest(under(resolve(dirname(NEW), "../src"), ".ts")) > newest(under(dirname(NEW), ".js")))
  fail("core/src is newer than its build: pnpm --filter @gap-map/core build");
const digest = (module) =>
  under(dirname(module), ".js")
    .reduce((h, f) => h.update(readFileSync(f)), createHash("sha256"))
    .digest("hex");

const builds = {};
for (const [name, path] of [
  ["old", resolve(oldArg)],
  ["new", NEW],
]) {
  const rules = join(dirname(path), "website-verify.js");
  if (!existsSync(path) || !existsSync(rules)) fail(`--${name}: no core build at ${path}`);
  const { recordExternalPages, withdrawsWebsite } = await import(pathToFileURL(rules).href);
  if (!recordExternalPages || !withdrawsWebsite) fail(`${rules} is not a core build`);
  builds[name] = { recordExternalPages, withdrawsWebsite };
}
if (digest(resolve(oldArg)) === digest(NEW))
  fail("--old and this checkout are the same build: nothing to compare");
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
const found = governments.filter((g) => g.website_url).length;
const listedSites = stored.filter((c) => !c.audited).length;
const govOf = new Map(governments.map((g) => [g.id, g]));
const { maybeHosted } = await import(pathToFileURL(join(dirname(NEW), "website-assess.js")).href);
const isHosted = (c) => {
  const g = govOf.get(c.government_id);
  return hostedToo && g !== undefined && maybeHosted(g, c.final_url ?? c.url);
};
const hosted = stored.filter((c) => !c.audited && isHosted(c));
const websites = [
  ...hosted,
  ...stored
    .filter((c) => !c.audited && !isHosted(c))
    .map((c) => [order(c), c])
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .slice(0, limit)
    .map(([, c]) => c),
];
const wanted = [...websites, ...stored.filter((c) => c.audited)];
const chosen = wanted.filter((c) => known.has(c.government_id));

const pageFile = (c) => join(dir, "pages", `${c.id}.gz`);
const have = [];
let missing = wanted.length - chosen.length;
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

/** Every page judged by one build: candidate id → {verdict, reasons, keeps}. */
async function judge({ recordExternalPages, withdrawsWebsite }) {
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
  // Nothing stored to look back at: an empty front page is judged on itself alone.
  const bucket = {
    put: async () => null,
    get: async () => null,
    list: async () => ({ objects: [] }),
  };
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
      .map((r) => {
        const judged = { verdict: r.verdict, reasons: JSON.parse(r.reasons ?? "[]") };
        return [r.id, { ...judged, keeps: !withdrawsWebsite(judged) }];
      }),
  );
}

const before = await judge(builds.old);
const after = await judge(builds.new);
const unjudged = have.filter((c) =>
  [before, after].some((m) => m.get(c.id).verdict === "checking"),
).length;
const nameOf = new Map(governments.map((g) => [g.id, `${g.name}, ${g.state}`]));
const row = (c) => ({
  id: c.id,
  government: nameOf.get(c.government_id),
  url: c.final_url,
  audited: Boolean(c.audited),
  old: before.get(c.id),
  new: after.get(c.id),
});
const changed = have.map(row).filter((x) => JSON.stringify(x.old) !== JSON.stringify(x.new));
const sites = changed.filter((x) => !x.audited);
const gained = sites.filter((x) => !x.old.keeps && x.new.keeps);
const lost = sites.filter((x) => x.old.keeps && !x.new.keeps);
const back = changed.filter(
  (x) => x.audited && x.old.verdict !== "accepted" && x.new.verdict === "accepted",
);
const down = have.filter((c) => !c.audited && !before.get(c.id).keeps && !after.get(c.id).keeps);
// Kept live, but only because the page says nothing: "unread" (a wall, an empty page).
const unread = (x) => x.keeps && x.verdict !== "accepted" && x.verdict !== "checking";
const newlyUnread = sites.filter((x) => x.old.verdict === "accepted" && unread(x.new));
const bothUnread = have.filter(
  (c) => !c.audited && unread(before.get(c.id)) && unread(after.get(c.id)),
);
const audited = have.filter((c) => c.audited).length;
const replayed = have.length - audited;
save(
  join(dir, "replay.json"),
  `${JSON.stringify(
    {
      found,
      replayed,
      audited,
      missing,
      unjudged,
      lost: lost.map((x) => x.id),
      gained: gained.map((x) => x.id),
      audited_accepted: back.map((x) => x.id),
      newly_unread: newlyUnread.map((x) => x.id),
      unread_by_both: bothUnread.map((c) => c.id),
      turned_down_by_both: down.map(row),
      changed,
    },
    null,
    1,
  )}\n`,
);
const n = (x) => x.toLocaleString("en-US");
const ids = (list) => (list.length ? ` (${list.map((x) => x.id).join(", ")})` : "");
const unstored = Math.max(0, found - listedSites);
const notes = [
  newlyUnread.length &&
    `${n(newlyUnread.length)} ACCEPTED PAGES THE NEW RULES CANNOT READ${ids(newlyUnread)}`,
  bothUnread.length && `${n(bothUnread.length)} websites unread by both`,
  down.length && `${n(down.length)} websites turned down by both`,
  unstored && `${n(unstored)} with no stored page`,
  missing && `${n(missing)} pages missing`,
  unjudged && `${n(unjudged)} not judged`,
].filter(Boolean);
process.stdout.write(
  `replay: ${websites.length < listedSites ? "sample of " : ""}${n(replayed)} of ${n(found)} websites ` +
    `${hostedToo ? `(${n(hosted.length)} maybe on another body's site) ` : ""}` +
    `and ${n(audited)} audited pages; gained ${n(gained.length)}, ` +
    `lost ${n(lost.length)}${ids(lost)}; audited pages newly accepted ${n(back.length)}${ids(back)}` +
    `${notes.map((x) => `; ${x}`).join("")}\n`,
);
