#!/usr/bin/env node
// Writes the topic trackers the site may show (workers/site/src/data/topics.json) from
// docs/research/trackers. A topic is written only when it passes the gate (core/src/topics.ts,
// topicBlocker); every other topic is left out and named here. A topic that passes the gate but
// holds an email address, a phone number, a person's street address or a quote over
// TOPIC_QUOTE_MAX characters stops the run: nothing is written, and the source file must be fixed and checked again, because it is public too.
// `--check` writes nothing and fails when the committed file differs.
// Re-run after any change to a topic's rows.json or meta.json (a site test fails until you do).
//
//   pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/topic-pages.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildTopicsFile } from "../core/dist/index.js";

const trackers = new URL("../../../docs/research/trackers/", import.meta.url);
const out = new URL("../workers/site/src/data/topics.json", import.meta.url);

const { file, left_out, failed, notes } = await buildTopicsFile((folder, name) => {
  const path = fileURLToPath(new URL(`${folder}/${name}`, trackers));
  return existsSync(path) ? readFileSync(path, "utf8") : null;
});

for (const n of notes) process.stdout.write(`note       ${n.id}: ${n.note}\n`);
for (const t of left_out) process.stdout.write(`left out   ${t.id}: ${t.reason}\n`);
if (failed.length) {
  for (const t of failed) process.stderr.write(`FAILED     ${t.id}: ${t.reason}\n`);
  process.stderr.write("Nothing written.\n");
  process.exit(1);
}

// One row per line: small diffs when a topic changes.
const topics = file.topics.map(
  ({ rows, ...rest }) =>
    `${JSON.stringify(rest).slice(0, -1)},"rows":[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}`,
);
const text = `{"name_screen":${JSON.stringify(file.name_screen)},"topics":[${topics.length ? `\n${topics.join(",\n")}\n` : ""}]}\n`;
if (process.argv.includes("--check")) {
  // Used by scripts/pr-gate.mjs: is the committed file exactly what this writes?
  const same = existsSync(out) && readFileSync(out, "utf8") === text;
  process.stdout.write(same ? "up to date\n" : "topics.json is not what this script writes\n");
  process.exit(same ? 0 : 1);
}
writeFileSync(out, text);
for (const t of file.topics)
  process.stdout.write(
    `published  ${t.id}: ${t.rows.length} rows, check ${t.meta.check.right}/${t.meta.check.n}\n`,
  );
