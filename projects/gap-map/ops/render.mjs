#!/usr/bin/env node
// Prints a runnable SQL statement for one ops query, expanding `-- @include <name>` lines
// from queries/<name>.sql. Comment lines are stripped to keep the payload small.
// Usage: node projects/gap-map/ops/render.mjs <query-name-or-number>   e.g. `coverage` or `01`
//        node projects/gap-map/ops/render.mjs --list
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "queries");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && !f.startsWith("_"));

export function render(name) {
  const file = files.find(
    (f) => f === `${name}.sql` || f.startsWith(`${name}-`) || f.slice(3) === `${name}.sql`,
  );
  if (!file) throw new Error(`unknown query "${name}". Try --list.`);
  const expand = (text) =>
    text.replace(/^-- @include (\S+)\s*$/gm, (_, inc) =>
      expand(readFileSync(join(dir, `${inc}.sql`), "utf8")),
    );
  return expand(readFileSync(join(dir, file), "utf8"))
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .trim();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = process.argv[2];
  if (!arg || arg === "--list") {
    for (const f of files) {
      const first = readFileSync(join(dir, f), "utf8")
        .split("\n")[0]
        .replace(/^--\s*/, "");
      console.log(`${f.replace(/\.sql$/, "").padEnd(26)} ${first.split(" — ")[1] ?? ""}`);
    }
  } else {
    console.log(render(arg));
  }
}
