#!/usr/bin/env node
// Notes the hosts that refused one of our readers before refusals were noted by host
// (core/src/site-refusals.ts). Asks only our api: one read of the check log, then small writes with a
// pause between them. Safe to stop and run again: what is noted is not listed or written twice.
//
//   node projects/gap-map/scripts/note-refusing-hosts.mjs [--apply] [--step 250] [--pause-ms 2000]
//
// Without --apply it only counts.
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const step = Number(option(args, "step", "250"));
const pauseMs = Number(option(args, "pause-ms", "2000"));
if (!Number.isInteger(step) || step < 1 || step > 250 || !(pauseMs >= 0)) {
  process.stderr.write("--step must be 1..250 and --pause-ms 0 or more\n");
  process.exit(2);
}
const call = adminClient(args);
const pause = () => new Promise((done) => setTimeout(done, pauseMs));

const { hosts } = await call("GET", "/admin/sites/unnoted-refusing");
const notes = hosts.reduce((n, h) => n + h.notes.length, 0);
process.stdout.write(`${hosts.length} hosts to note, ${notes} rows\n`);
if (args.includes("--apply")) {
  let written = 0;
  // The log's read comes first: never on top of it.
  for (let i = 0; i < hosts.length; i += step) {
    await pause();
    const r = await call("POST", "/admin/sites/note-refusing", { hosts: hosts.slice(i, i + step) });
    written += r.written;
    process.stdout.write(`${Math.min(i + step, hosts.length)}/${hosts.length} hosts\n`);
  }
  process.stdout.write(`${written} rows written\n`);
}
