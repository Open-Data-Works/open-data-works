#!/usr/bin/env node
// Writes the topic trackers the site may show (workers/site/src/data/topics.json) from
// docs/research. A topic is written only when its check.json passes on the evidence file now in
// its folder (core/src/topics.ts, topicBlocker); every other topic is left out and named here.
// Re-run after any change to a topic's evidence file or check (a site test fails until you do).
//
//   pnpm turbo build --filter=@gap-map/core && node projects/gap-map/scripts/topic-pages.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildTopicsFile } from "../core/dist/index.js";

const research = new URL("../../../docs/research/", import.meta.url);
const out = new URL("../workers/site/src/data/topics.json", import.meta.url);

const { file, left_out } = await buildTopicsFile((folder, name) => {
  const path = fileURLToPath(new URL(`${folder}/${name}`, research));
  return existsSync(path) ? readFileSync(path, "utf8") : null;
});

// One row per line: small diffs when a topic changes.
const topics = file.topics.map(
  ({ rows, ...rest }) =>
    `${JSON.stringify(rest).slice(0, -1)},"rows":[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]}`,
);
writeFileSync(
  out,
  `{"name_screen":${JSON.stringify(file.name_screen)},"topics":[${topics.length ? `\n${topics.join(",\n")}\n` : ""}]}\n`,
);
for (const t of file.topics)
  process.stdout.write(
    `published  ${t.id}: ${t.rows.length} rows, check ${t.check.right}/${t.check.n}\n`,
  );
for (const t of left_out) process.stdout.write(`left out   ${t.id}: ${t.reason}\n`);
