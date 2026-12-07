#!/usr/bin/env node
// Refreshes a source a Worker can shape (cisa_dotgov, wikidata): stores a new raw snapshot in R2
// via the api, then loads it slice by slice until done. Safe to re-run: an unchanged file is
// detected by sha256 and not stored again, and candidates already proposed are not repeated.
//
//   node projects/gap-map/scripts/load-source.mjs cisa_dotgov [--force-load] [--api URL]
//       [--secret-file PATH]     (admin key: see lib/admin.mjs)
//
// --force-load re-shapes the latest snapshot even when the download was a duplicate (after a
// matcher change, for example).
import { adminClient } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const VALUED = new Set(["--api", "--secret-file"]); // flags that take the next argument
const source = args.find((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1] ?? ""));
const forceLoad = args.includes("--force-load");
if (!source) {
  process.stderr.write("usage: node load-source.mjs <source> [--force-load] [--api URL]\n");
  process.exit(2);
}
const admin = adminClient(args);
const call = (path, body) => admin("POST", path, body ?? {});

const snap = await call(`/admin/sources/${source}/snapshot`);
process.stdout.write(
  `snapshot ${snap.snapshotId} duplicate=${snap.duplicate} bytes=${snap.bytes} key=${snap.r2Key}\n`,
);
if (snap.duplicate && !forceLoad) {
  process.stdout.write("unchanged since the last snapshot; nothing to load (use --force-load)\n");
  process.exit(0);
}
let offset = 0;
const totals = {};
while (offset !== null) {
  const r = await call(`/admin/sources/${source}/load`, { snapshot_id: snap.snapshotId, offset });
  for (const k of ["matched", "departments", "ambiguous", "unmatched", "candidatesAdded"]) {
    if (typeof r[k] === "number") totals[k] = (totals[k] ?? 0) + r[k];
  }
  process.stdout.write(
    `  ${offset}+${r.processed}/${r.total} matched=${r.matched} added=${r.candidatesAdded}\n`,
  );
  offset = r.next_offset;
}
process.stdout.write(`done ${JSON.stringify(totals)}\n`);
