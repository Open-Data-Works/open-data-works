#!/usr/bin/env node
// The data-center pilot's archive script, kept for the commands in its README: the same as
// research-snapshots.mjs --topic datacenter (stores under source datacenter_research).
//
// lib/proxy-relaunch.mjs re-runs this file with the argv it was given, so the child already
// carries the --topic datacenter added here: accept it, and refuse any other topic.
const at = process.argv.indexOf("--topic");
if (at < 0) process.argv.splice(2, 0, "--topic", "datacenter");
else if (process.argv[at + 1] !== "datacenter") {
  process.stderr.write(
    "datacenter-snapshots.mjs is --topic datacenter only; use research-snapshots.mjs\n",
  );
  process.exit(2);
}
await import("./research-snapshots.mjs");
