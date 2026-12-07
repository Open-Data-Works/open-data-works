#!/usr/bin/env node
// Re-normalize stored votes from vote_raw with the vote-value registry (core/src/vote-values.ts;
// tasks/odw-vote-normalizer). No refetch, no migration, nothing deleted: only
// agenda_item_votes.vote changes, and only where the registry knows vote_raw and the class differs.
// Prints the SQL to run with the Cloudflare D1 tool (d1_database_query) on civic-directory:
//
//   node projects/gap-map/scripts/agenda-votes-renormalize.mjs --dry-run   before → after counts
//   node projects/gap-map/scripts/agenda-votes-renormalize.mjs --apply     the one UPDATE
//   node projects/gap-map/scripts/agenda-votes-renormalize.mjs --unknown   raw values to add
//
// The UPDATE is idempotent (a second run changes 0 rows), so re-run it after any writer that still
// used an older normalizer (the roll-call pass). Build core first (pnpm turbo build --filter=@gap-map/core).
import { voteRenormalizeSql } from "../core/dist/index.js";

const modes = { "--dry-run": "dryRun", "--apply": "apply", "--unknown": "unknown" };
const arg = process.argv[2];
const mode = modes[arg];
if (!mode || process.argv.length > 3) {
  process.stderr.write(`usage: agenda-votes-renormalize.mjs ${Object.keys(modes).join(" | ")}\n`);
  process.exit(2);
}
process.stdout.write(`${voteRenormalizeSql()[mode]}\n`);
