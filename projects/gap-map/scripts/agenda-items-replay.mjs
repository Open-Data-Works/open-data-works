// Parser replay: measure an agenda parser change on stored answers before deploy (efficiency
// ratchet, tasks/odw-v-legistar-headings-2). Reads each stored answer back through
// GET /admin/agenda-items/snapshot/:id (no request to the platform), runs two builds of the
// parser on it, and prints counts: meetings changed, rows dropped / added / changed by field, and
// per tenant. Item text stays in the working folder (outside the repository).
//
//   D=/tmp/.../replay-legistar          # outside the repo: cached answers and the report
//   git worktree add $D/old origin/main && (cd $D/old && pnpm install --offline --frozen-lockfile \
//     && pnpm turbo build --filter=@gap-map/core)
//   pnpm turbo build --filter=@gap-map/core
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-items-replay.mjs \
//     --dir $D --ids snapshot-ids.txt --old $D/old/projects/gap-map/core/dist/index.js \
//     [--platform legistar] [--samples 20] [--pause-ms 250]
//
// --ids: one snapshot id per line (a seeded draw of the answers behind live items). Answers are
// fetched one at a time with backoff (lib/retry.mjs: D1 may be overloaded) and cached, so a rerun
// is offline. Sections lost, moved and gained are counted per tenant, and every such row is
// written to $D/sections.json (text: read them there). --samples N writes N changed rows (ids, old and new number and section) to
// $D/samples.json for a hand look; they never go into git.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import {
  diffParsedAgendas,
  parseAgendaItems,
  sectionChangesOf,
  tallyReplay,
} from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};

const dirArg = option(args, "dir", undefined);
if (!dirArg) fail("--dir DIR is required (a folder outside the repository)");
const dir = resolve(dirArg);
const inside = (p) => {
  const rel = relative(realpathSync(REPO), p);
  return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
};
// Through any symlink too: the nearest folder that exists decides where answers land.
let real = dir;
while (!existsSync(real) && dirname(real) !== real) real = dirname(real);
if (inside(dir) || inside(realpathSync(real)))
  fail(`--dir ${dirArg} is inside the repository; answers stay out of git`);
mkdirSync(join(dir, "answers"), { recursive: true });
if (inside(realpathSync(dir)) || inside(realpathSync(join(dir, "answers"))))
  fail(`--dir ${dirArg} is inside the repository; answers stay out of git`);

const idsArg = option(args, "ids", undefined);
const oldArg = option(args, "old", undefined);
if (!idsArg || !oldArg) fail("--ids FILE and --old MODULE are required");
const ids = readFileSync(idsArg, "utf8")
  .split(/\s+/)
  .filter((x) => /^\d+$/.test(x));
if (ids.length === 0) fail(`no snapshot ids in ${idsArg}`);
const platform = option(args, "platform", "legistar");
// The group is the answer's host tenant, which only Legistar's parse ignores.
if (platform !== "legistar") fail("--platform: only legistar is replayed today");
const samples = Number(option(args, "samples", "0"));
const pauseMs = Number(option(args, "pause-ms", "250"));
const old = await import(pathToFileURL(resolve(oldArg)).href);
if (typeof old.parseAgendaItems !== "function") fail(`${oldArg} exports no parseAgendaItems`);

const call = adminClient(args, { timeoutMs: 60_000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function answer(id) {
  const file = join(dir, "answers", `${id}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  try {
    const snap = await withRetry(`snapshot ${id}`, () =>
      call("GET", `/admin/agenda-items/snapshot/${id}`),
    );
    writeFileSync(file, JSON.stringify(snap));
    await sleep(pauseMs);
    return snap;
  } catch (err) {
    process.stderr.write(`snapshot ${id}: ${String(err?.message ?? err).slice(0, 200)}\n`);
    return null;
  }
}

const tenantOf = (url) =>
  /legistar\.com\/v1\/([^/]+)/.exec(url ?? "")?.[1] ?? new URL(url ?? "https://unknown").hostname;

const diffs = [];
const changedRows = [];
const sectionRows = [];
let missing = 0;
for (const [n, id] of ids.entries()) {
  const snap = await answer(id);
  if (!snap) {
    missing++;
    continue;
  }
  const group = tenantOf(snap.source_url);
  let diff;
  let before;
  try {
    before = old.parseAgendaItems(platform, group, snap.body);
  } catch {
    before = null;
  }
  let after = null;
  try {
    after = parseAgendaItems(platform, group, snap.body);
  } catch {
    after = null;
  }
  // An answer only the new build cannot read is a regression, counted apart (newFailed); a bug
  // in the comparison below is not caught here, so it stops the run instead of hiding in a count.
  if (before === null) diff = "unreadable";
  else if (after === null) diff = "new_failed";
  else {
    diff = diffParsedAgendas(before, after);
    for (const c of sectionChangesOf(before, after))
      sectionRows.push({ tenant: group, snapshot: Number(id), ...c });
    if (changedRows.length < samples) {
      const a = new Map(before.items.map((i) => [i.vendorItemId, i]));
      const b = new Map(after.items.map((i) => [i.vendorItemId, i]));
      for (const [vid, fields] of diff.changed)
        changedRows.push({
          snapshot: Number(id),
          vendorItemId: vid,
          fields,
          old: [a.get(vid).itemNumber, a.get(vid).section],
          new: [b.get(vid).itemNumber, b.get(vid).section],
        });
      for (const vid of diff.dropped)
        changedRows.push({ snapshot: Number(id), vendorItemId: vid, dropped: true });
      for (const vid of diff.added)
        changedRows.push({ snapshot: Number(id), vendorItemId: vid, added: true });
    }
  }
  diffs.push({ group, diff, snapshot: Number(id) });
  if ((n + 1) % 100 === 0) process.stderr.write(`${n + 1}/${ids.length}\n`);
}

const tally = tallyReplay(diffs);
const meetings = diffs
  .filter(
    (d) =>
      typeof d.diff !== "string" &&
      d.diff.changed.size + d.diff.dropped.length + d.diff.added.length > 0,
  )
  .map((d) => ({
    snapshot: d.snapshot,
    group: d.group,
    changed: d.diff.changed.size,
    dropped: d.diff.dropped,
    added: d.diff.added,
  }));
const sections = {};
for (const { tenant, kind } of sectionRows)
  (sections[tenant] ??= { lost: 0, moved: 0, gained: 0 })[kind]++;
writeFileSync(join(dir, "sections.json"), `${JSON.stringify(sectionRows, null, 1)}\n`);
const report = { platform, ids: ids.length, missing, ...tally, sections, meetings };
writeFileSync(join(dir, "replay.json"), `${JSON.stringify(report, null, 1)}\n`);
if (samples > 0)
  writeFileSync(
    join(dir, "samples.json"),
    `${JSON.stringify(changedRows.slice(0, samples), null, 1)}\n`,
  );
const { meetings: _m, byGroup, ...summary } = report;
process.stdout.write(`${JSON.stringify({ ...summary, byGroup: byGroup.slice(0, 25) }, null, 1)}\n`);
