#!/usr/bin/env node
// Writes the generated v1 release documents, so they cannot drift from code and data:
//   release/v1/DATA-DICTIONARY.md  from core/src/release-v1.ts + projects/gap-map/migrations/*.sql
//   projects/gap-map/core/src/stored-columns.ts  what the migrations say about the exported columns:
//                                  the nightly job writes the same dictionary from it
//   release/v1/TRUST.md            from docs/benchmarks/*.json (files with "kind": "accuracy") and the
//                                  directory coverage in release/v1/manifest-v1.json
//   projects/gap-map/workers/site/public/accuracy.html  the public /accuracy page (core/src/accuracy-page.ts)
// Writes local files only; publishes nothing.
//
//   pnpm turbo build --filter=@gap-map/core
//   node projects/gap-map/scripts/release-v1-docs.mjs [--check]
//
// --check: write nothing; exit 1 if any file differs from what would be written.
// The dictionary is also checked by core's test (release-v1.test.ts).
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseMigrations,
  renderAccuracyPage,
  renderDataDictionary,
  renderStoredColumns,
  renderTrustPage,
} from "../core/dist/index.js";

const root = new URL("../../../", import.meta.url).pathname;
const check = process.argv.includes("--check");

const migrationsDir = join(root, "projects/gap-map/migrations");
const migrations = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), "utf8") }));

const benchDir = join(root, "docs/benchmarks");
const benchmarks = readdirSync(benchDir)
  .filter((f) => f.endsWith(".json"))
  .map((file) => ({ file, json: JSON.parse(readFileSync(join(benchDir, file), "utf8")) }));

// The directory's coverage, when the manifest has the directory table (export-release.mjs).
let directory;
const manifestPath = join(root, "release/v1/manifest-v1.json");
if (existsSync(manifestPath)) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const t = manifest.tables?.find((x) => x.table === "governments");
  if (t) {
    const c = t.coverage;
    const ok = (n) => typeof n === "number" && Number.isFinite(n);
    if (
      !c ||
      ![t.rows, c.active, c.resolved, c.population_active, c.population_resolved].every(ok)
    ) {
      process.stderr.write("manifest-v1.json: the governments table has no usable coverage\n");
      process.exit(2);
    }
    directory = { governments: t.rows, ...c };
  }
}

const schema = parseMigrations(migrations);

const outputs = [
  [join(root, "release/v1/DATA-DICTIONARY.md"), renderDataDictionary(schema)],
  [join(root, "projects/gap-map/core/src/stored-columns.ts"), renderStoredColumns(schema)],
  [join(root, "release/v1/TRUST.md"), renderTrustPage(benchmarks, directory)],
  [
    join(root, "projects/gap-map/workers/site/public/accuracy.html"),
    renderAccuracyPage(benchmarks),
  ],
];

let stale = 0;
for (const [path, text] of outputs) {
  let have = null;
  try {
    have = readFileSync(path, "utf8");
  } catch {
    have = null;
  }
  if (have === text) {
    process.stdout.write(`up to date: ${path}\n`);
    continue;
  }
  if (check) {
    stale++;
    process.stdout.write(`STALE: ${path}\n`);
  } else {
    writeFileSync(path, text);
    process.stdout.write(`wrote: ${path}\n`);
  }
}
process.exit(stale ? 1 : 0);
