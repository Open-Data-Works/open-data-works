#!/usr/bin/env node
// The private fact-video review page (Desk task odw-daily-fact-video): reads the queue embedded
// in the page, lists the facts already on it, and appends a day's hand-checked videos. Nothing
// here publishes: the session publishes the page it writes with its Artifact tool, to the same
// URL. The steps are in .claude/skills/fact-video/SKILL.md.
//
//   node projects/gap-map/scripts/fact-video-page.mjs --page page.html --used-out used.json
//       [--history-out history.json]
//       (the fact ids already on the page, for fact-video.mjs --used; and the videos on it, oldest
//        first, with the day each was added, for fact-video.mjs --history: the novelty rule)
//   node projects/gap-map/scripts/fact-video-page.mjs --page page.html --add DIR/manifest.json
//       --urls urls.json --out page.html [--date YYYY-MM-DD]
//       (urls.json: {"<video file name>": "/_blob/<asset id>"} from the asset upload; videos
//        whose hand check is "pass" are added, "fail" ones are recorded as skipped so no later
//        day picks them again; a fact already on the page is refused)
//   node projects/gap-map/scripts/fact-video-page.mjs --page page.html --mark marks.json --out page.html
//       (marks.json: {"<fact id>": {"status": "do_not_post" | "wait" | "note", "why": "one line"}}:
//        shows the mark on that video's card; the video stays, and its fact is never picked again)
//   node projects/gap-map/scripts/fact-video-page.mjs --page page.html --posted posted.json --out page.html
//       (posted.json: {"<fact id>": {"date": "YYYY-MM-DD", "where": "..."}}: records what a person
//        says they posted; nothing here posts)
//   node projects/gap-map/scripts/fact-video-page.mjs --new --add DIR/manifest.json --urls urls.json
//       --out page.html   (a brand-new page only: never republish it over the live page)
//
// Needs the built core (pnpm turbo build --filter=@gap-map/core).
import { readFileSync, writeFileSync } from "node:fs";
import {
  appendToReviewQueue,
  emptyReviewQueue,
  markReviewQueue,
  recordPosted,
  readReviewQueue,
  reviewPageHtml,
  reviewQueueHistory,
  reviewQueueUsedIds,
} from "../core/dist/index.js";
import { option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};

let queue;
if (args.includes("--new")) {
  // Starting empty and republishing over the live page would drop every video on it.
  if (option(args, "page", undefined)) fail("--new starts an empty page: do not pass --page");
  queue = emptyReviewQueue();
} else {
  const page = option(args, "page", undefined);
  if (!page) fail("--page PATH (the page as read from the artifact) or --new is required");
  queue = readReviewQueue(readFileSync(page, "utf8"));
  if (!queue) fail(`${page} has no embedded queue: is it the review page?`);
}

const usedOut = option(args, "used-out", undefined);
if (usedOut) {
  writeFileSync(usedOut, JSON.stringify(reviewQueueUsedIds(queue), null, 2));
  process.stdout.write(`${queue.videos.length} facts already on the page -> ${usedOut}\n`);
}

const historyOut = option(args, "history-out", undefined);
if (historyOut) {
  writeFileSync(historyOut, JSON.stringify(reviewQueueHistory(queue), null, 2));
  process.stdout.write(`history of ${queue.videos.length} videos -> ${historyOut}\n`);
}

const add = option(args, "add", undefined);
if (add) {
  const out = option(args, "out", undefined);
  if (!out) fail("--out PATH is required with --add");
  const manifest = JSON.parse(readFileSync(add, "utf8"));
  const urlsFile = option(args, "urls", undefined);
  const urls = urlsFile ? JSON.parse(readFileSync(urlsFile, "utf8")) : {};
  const date = option(args, "date", new Date().toLocaleDateString("en-CA"));
  const before = queue.videos.length;
  try {
    queue = appendToReviewQueue(queue, manifest.videos, urls, date);
  } catch (err) {
    fail(err.message);
  }
  const missing = queue.videos.slice(before).filter((v) => !v.url);
  if (missing.length > 0) {
    fail(`no uploaded asset URL for ${missing.map((v) => v.video).join(", ")}: upload first`);
  }
  writeFileSync(out, reviewPageHtml(queue));
  process.stdout.write(
    `added ${queue.videos.length - before}; ${queue.videos.length} on the page -> ${out}\n`,
  );
}

const mark = option(args, "mark", undefined);
const posted = option(args, "posted", undefined);
if ([add, mark, posted].filter(Boolean).length > 1)
  fail("--add, --mark and --posted are separate runs");
if (mark) {
  const out = option(args, "out", undefined);
  if (!out) fail("--out PATH is required with --mark");
  const marks = JSON.parse(readFileSync(mark, "utf8"));
  const date = option(args, "date", new Date().toLocaleDateString("en-CA"));
  try {
    queue = markReviewQueue(queue, marks, date);
  } catch (err) {
    fail(err.message);
  }
  writeFileSync(out, reviewPageHtml(queue));
  process.stdout.write(`marked ${Object.keys(marks).length} -> ${out}\n`);
}

if (posted) {
  const out = option(args, "out", undefined);
  if (!out) fail("--out PATH is required with --posted");
  const postings = JSON.parse(readFileSync(posted, "utf8"));
  try {
    queue = recordPosted(queue, postings);
  } catch (err) {
    fail(err.message);
  }
  writeFileSync(out, reviewPageHtml(queue));
  process.stdout.write(`recorded ${Object.keys(postings).length} posted -> ${out}\n`);
}
