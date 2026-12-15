#!/usr/bin/env node
// The confirming pass without a model (core/src/confirm-precheck.ts; website-research skill).
//
//   node projects/gap-map/scripts/confirm-precheck.mjs --out DIR [--limit 100] [--offset 0]
//       [--seed N] [--standard-json FILE]   (admin key: see lib/admin.mjs)
//
// 1. Reads the pass's queue (GET /admin/websites/confirm-queue): each government with its stored
//    verdict. Stored failures go straight to needs-model.json.
// 2. For the stored survivors, re-runs the standard search's scripted steps 1, 2, 3 and 5 now
//    (directory-dossier.mjs --standard: polite fetching, robots, walls recorded, never worked
//    around). --standard-json reads an earlier standard.json instead of fetching (tests, replays).
// 3. Writes DIR/precheck-none.json (results file, source script_precheck, for
//    `research.mjs propose`), DIR/needs-model.json (government ids with reasons: the only ones an
//    agent confirms) and DIR/audit-sample.json (clearly-none ids held back, seeded: a stronger
//    model searches them blind; two or more sites found fails the batch).
// Never writes a website or an absence itself: `research.mjs propose` records, and the api checks
// every stored and fresh condition again before storing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_REPLAY_IDS, shapePrecheckRun } from "../core/dist/index.js";
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const out = option(args, "out", undefined);
if (!out) {
  process.stderr.write(
    "usage: confirm-precheck.mjs --out DIR [--limit N] [--offset N] [--seed N] [--standard-json FILE]\n",
  );
  process.exit(2);
}
const limit = Number(option(args, "limit", "100"));
const offset = Number(option(args, "offset", "0"));
const now = new Date();
const seed = Number(
  option(args, "seed", String(Number(now.toISOString().slice(0, 10).replaceAll("-", "")))),
);
if (
  ![limit, offset, seed].every((n) => Number.isInteger(n) && n >= 0) ||
  limit < 1 ||
  limit > 200
) {
  process.stderr.write("--limit must be 1 to 200; --offset and --seed non-negative integers\n");
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const call = adminClient(args);
const { items: queue } = await call(
  "GET",
  `/admin/websites/confirm-queue?limit=${limit}&offset=${offset}`,
);

const survivors = queue.filter((i) => i.stored.outcome === "clearly_none").map((i) => i.id);
let standard = [];
const given = option(args, "standard-json", undefined);
if (given) {
  standard = JSON.parse(readFileSync(given, "utf8")).governments;
} else {
  const dossier = resolve(dirname(fileURLToPath(import.meta.url)), "directory-dossier.mjs");
  for (let i = 0; i < survivors.length; i += MAX_REPLAY_IDS) {
    const dir = join(out, `fresh-${i / MAX_REPLAY_IDS}`);
    const idsFile = join(out, `ids-${i / MAX_REPLAY_IDS}.txt`);
    writeFileSync(idsFile, survivors.slice(i, i + MAX_REPLAY_IDS).join("\n"));
    const r = spawnSync(
      process.execPath,
      [dossier, "--standard", "--ids", idsFile, "--before", "now", "--out", dir, ...passThrough()],
      { stdio: ["ignore", "inherit", "inherit"] },
    );
    if (r.status !== 0 || !existsSync(join(dir, "standard.json"))) {
      process.stderr.write(`directory-dossier failed for ${idsFile} (exit ${r.status})\n`);
      process.exit(1);
    }
    standard.push(...JSON.parse(readFileSync(join(dir, "standard.json"), "utf8")).governments);
  }
}

/** The api options the child needs too. */
function passThrough() {
  return ["--api", "--secret-file"].flatMap((o) => {
    const v = option(args, o.slice(2), undefined);
    return v === undefined ? [] : [o, v];
  });
}

const run = shapePrecheckRun(queue, standard, now, seed);
writeFileSync(
  join(out, "precheck-none.json"),
  JSON.stringify(run.noneFile ?? { none: [] }, null, 1),
);
writeFileSync(join(out, "needs-model.json"), JSON.stringify(run.needsModel, null, 1));
writeFileSync(join(out, "audit-sample.json"), JSON.stringify(run.audit, null, 1));
process.stdout.write(`${JSON.stringify({ ...run.counts, seed, out })}\n`);
