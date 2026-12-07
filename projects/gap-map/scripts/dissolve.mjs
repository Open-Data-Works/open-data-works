#!/usr/bin/env node
// Records governments that no longer exist (core/src/dissolutions.ts, migration 0004): each one
// with its successor, the effective date and the source that says so. They become inactive.
//
//   node projects/gap-map/scripts/dissolve.mjs FILE.json [--api URL] [--secret-file PATH]
//
// FILE.json: { "ran_by": "<session or person URL>", "items": [ { "government_id": "190602",
//   "successor_name": "City of Baldwin", "successor_id": "…" (optional),
//   "effective_date": "2024-01-01", "source_url": "https://…", "note": "…" } ] }
import { readFileSync } from "node:fs";
import { adminClient } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && a.endsWith(".json"));
if (!file) {
  process.stderr.write("usage: dissolve.mjs FILE.json\n");
  process.exit(2);
}
const call = adminClient(args);
const r = await call("POST", "/admin/governments/dissolve", JSON.parse(readFileSync(file, "utf8")));
process.stdout.write(
  `snapshot ${r.snapshotId} duplicate=${r.duplicate} ${JSON.stringify(r.counts)}\n`,
);
