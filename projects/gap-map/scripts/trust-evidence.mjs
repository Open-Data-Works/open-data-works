#!/usr/bin/env node
// Writes the topic pilots' evidence rows, shaped for the receipt pages, into the api worker's
// bundle (workers/api/src/data/pilot-evidence.json). The CSVs in docs/research/ stay the source
// of truth; re-run this after any change to an evidence.csv (the api test
// "pilot-evidence.json matches the CSVs" fails until you do).
//
//   pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/trust-evidence.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildPilotEvidence } from "../core/dist/index.js";

const research = new URL("../../../docs/research/", import.meta.url);
const out = new URL("../workers/api/src/data/pilot-evidence.json", import.meta.url);

const rows = buildPilotEvidence((folder, file) => {
  const path = fileURLToPath(new URL(`${folder}/${file}`, research));
  return existsSync(path) ? readFileSync(path, "utf8") : null;
});
// One row per line: small diffs when a pilot changes, no indentation bulk in the bundle.
writeFileSync(out, `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`);
process.stdout.write(`${rows.length} rows -> ${fileURLToPath(out)}\n`);
