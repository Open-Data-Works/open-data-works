#!/usr/bin/env node
// The names the screen flags in the generated topic file and nobody has reviewed (docs/pr-gate.md).
// Prints them for a reader, on a terminal only: never paste the output into a PR or a CI log.
//   node scripts/topic-names.mjs [--add "topic|name|kind"]...
import { readFileSync, writeFileSync } from "node:fs";
import { officeHolders, screenTitle } from "../projects/gap-map/core/dist/index.js";
import { nameCandidates } from "./pr-gate.mjs";
import {
  flaggedSpans,
  reviewedKeys,
  topicNameKey,
  topicsByLine,
  TOPICS_FILE,
} from "./pr-gate-topics.mjs";

const listUrl = new URL("./topic-names-reviewed.json", import.meta.url);
const list = JSON.parse(readFileSync(listUrl, "utf8"));
const args = process.argv.slice(2);
args.forEach((a, i) => {
  if (a !== "--add") return;
  const [topic, name, kind] = (args[i + 1] ?? "").split("|");
  const key = topicNameKey(topic, name ?? "");
  if (!list.entries.some((e) => e.key === key)) list.entries.push({ key, topic, kind });
});
const keys = reviewedKeys(list); // throws on a kind that is not allowed, before anything is written
if (args.includes("--add")) {
  list.entries.sort((a, b) => (a.topic + a.key < b.topic + b.key ? -1 : 1));
  writeFileSync(listUrl, `${JSON.stringify(list, null, 2)}\n`);
}
const content = readFileSync(new URL(`../${TOPICS_FILE}`, import.meta.url), "utf8");
const topics = topicsByLine(content);
const left = new Set();
content.split("\n").forEach((line, n) => {
  for (const s of nameCandidates(line, TOPICS_FILE)) {
    const r = screenTitle(s, officeHolders(s));
    if (!r.flagged) continue;
    for (const x of flaggedSpans(s, r.masked) ?? ["(cannot be lined up)"])
      if (x !== "[name withheld]" && !keys.has(topicNameKey(topics[n], x))) left.add(`${topics[n]}|${x}`); // prettier-ignore
  }
});
for (const x of left) process.stdout.write(`${x}\n`);
process.stdout.write(`${left.size} not reviewed\n`);
