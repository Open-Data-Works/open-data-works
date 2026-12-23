#!/usr/bin/env node
// Two pull requests can each move an export rule to the same next number: "5" would then stand for
// two sets of files, and the nightly job, which compares numbers, would keep the old ones. This
// compares the recorded files of each pack (export-rules.lock.json) with the base branch's and
// exits 1 when a pack's files changed under numbers the base already uses.
//
//   node scripts/export-rule-numbers.mjs [--base origin/main]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LOCK = "projects/gap-map/core/src/__tests__/export-rules.lock.json";

/** Packs of `mine` whose files differ from the base's while every rule number is the same. */
export function reusedNumbers(base, mine) {
  const files = (pack) => JSON.stringify(Object.entries(pack.tables).sort());
  return Object.keys(mine).filter(
    (id) => base[id] && base[id].rules === mine[id].rules && files(base[id]) !== files(mine[id]),
  );
}

function main() {
  const at = process.argv.indexOf("--base");
  const base = at > 0 ? process.argv[at + 1] : "origin/main";
  const root = fileURLToPath(new URL("..", import.meta.url));
  // The base as it is now, not where the branch left it: that is where the number was taken.
  const theirs = execFileSync("git", ["show", `${base}:${LOCK}`], { cwd: root, encoding: "utf8" });
  const mine = readFileSync(new URL(`../${LOCK}`, import.meta.url), "utf8");
  const reused = reusedNumbers(JSON.parse(theirs), JSON.parse(mine));
  for (const id of reused)
    console.error(
      `${id}: its files differ from ${base}'s under the same rule numbers. Bring ${base} in, then move the pack in NIGHTLY_EXPORT_RULES to the next free number and record it.`,
    );
  if (reused.length > 0) process.exitCode = 1;
  else console.log("export rule numbers: none reused");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
