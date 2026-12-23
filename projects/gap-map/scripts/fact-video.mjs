#!/usr/bin/env node
// Daily "fact from the data" short videos for review (Desk task odw-daily-fact-video).
// NOTHING is posted or published: the script writes mp4 files and a manifest to --out, for a
// person to watch and hand-check before anything goes anywhere.
//
// Pipeline, per run:
//   1. Candidate facts come from the api (GET /admin/fact-candidates: core's fixed read-only
//      queries plus guards, each fact with its SQL and source snapshots) or from --facts, a saved
//      copy of that response.
//   2. pickNovelFacts (core/src/fact-novelty.ts) applies the novelty rule against --history (the
//      review page's videos with the day each was added, from fact-video-page.mjs --history-out):
//      no kind or place twice in 7 days, never the same table, state or shape twice in a row, big
//      cities at most 1 in 5; then the most surprising, specific fact first. --used (fact ids
//      already on the page or skipped) is never picked again.
//   3. Each fact becomes a 1080x1920 vertical video, 30-60 s: one still frame per narration
//      sentence (headline, a tile map or bar chart, the sentence as a caption, the source line),
//      drawn by the pre-installed Chromium (Playwright) and voiced by flite, the open-source
//      speech synthesizer built into ffmpeg; an end card shows the caveat and the dataset link
//      placeholder. Free, local tools only: no paid service and no model API.
//   4. manifest.json and manifest.md list every video with its fact, SQL, sources and a
//      hand_check field that starts "pending": a person fills it in after checking the fact
//      against its source. Only "pass" videos may ever leave the review queue.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/fact-video.mjs --out DIR
//       [--count 1] [--kinds a,b] [--used used.json] [--history history.json] [--date YYYY-MM-DD]
//       [--api URL] [--secret-file PATH]
//   node projects/gap-map/scripts/fact-video.mjs --facts candidates.json --out DIR [--count 14]
//       [--only id1,id2]   (render these fact ids, in this order, instead of picking)
//       [--no-render]      (manifest and frames only; no audio or video)
//       [--save-candidates c.json]  (keep the candidates this run picked from, to render the same
//                          fact later with --facts c.json --only <id>)
//       [--checks checks.json]  ({"<fact id>": {"verdict": "pass"|"fail", "note": "..."}}: the
//                          hand checks already done, written into the manifest; others "pending")
//
// Needs the built core (pnpm turbo build --filter=@gap-map/core), ffmpeg with flite and
// libx264, and Playwright's Chromium.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  FACT_VIDEO_HEIGHT as H,
  FACT_VIDEO_WIDTH as W,
  factFrameHtml as frameHtml,
  factManifestMarkdown as manifestMarkdown,
  pickNovelFacts,
  speakable,
} from "../core/dist/index.js";
import { adminSecret, apiBase, option } from "./lib/admin.mjs";

/** Videos land in this window; the narration is sped up (at most MAX_TEMPO) to fit. */
export const MIN_SECONDS = 30;
export const MAX_SECONDS = 60;
const MAX_TEMPO = 1.2;
const END_CARD_SECONDS = 3.5;
const GAP_SECONDS = 0.35;
const VOICE = "slt";

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
}

function duration(file) {
  return Number(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      file,
    ])
      .toString()
      .trim(),
  );
}

async function renderFact(browser, fact, dir, date) {
  mkdirSync(dir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const segments = [];
  // Voice first, so the whole narration can be fitted into the time window.
  let voice = 0;
  for (const [i, sentence] of fact.narration.entries()) {
    const txt = join(dir, `s${i}.txt`);
    const wav = join(dir, `s${i}.wav`);
    writeFileSync(txt, speakable(sentence));
    run("ffmpeg", ["-y", "-f", "lavfi", "-i", `flite=textfile=${txt}:voice=${VOICE}`, wav]);
    const d = duration(wav) + GAP_SECONDS;
    voice += d;
    segments.push({ sentence, wav, d });
  }
  const budget = MAX_SECONDS - END_CARD_SECONDS - 0.5;
  const tempo = voice > budget ? Math.min(MAX_TEMPO, voice / budget) : 1;
  const spoken = voice / tempo;
  const endCard = Math.max(END_CARD_SECONDS, MIN_SECONDS - spoken);
  const parts = [];
  for (const [i, seg] of segments.entries()) {
    const png = join(dir, `f${i}.png`);
    await page.setContent(frameHtml(fact, seg.sentence, { date }));
    await page.screenshot({ path: png });
    const mp4 = join(dir, `p${i}.mp4`);
    const secs = (seg.d / tempo).toFixed(3);
    run("ffmpeg", [
      "-y",
      "-loop",
      "1",
      "-framerate",
      "30",
      "-i",
      png,
      "-i",
      seg.wav,
      "-filter:a",
      `atempo=${tempo.toFixed(3)},apad,aresample=44100`,
      "-t",
      secs,
      "-c:v",
      "libx264",
      "-tune",
      "stillimage",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ac",
      "1",
      mp4,
    ]);
    parts.push(mp4);
  }
  const endPng = join(dir, "end.png");
  await page.setContent(frameHtml(fact, "", { end: true, date }));
  await page.screenshot({ path: endPng });
  const endMp4 = join(dir, "end.mp4");
  run("ffmpeg", [
    "-y",
    "-loop",
    "1",
    "-framerate",
    "30",
    "-i",
    endPng,
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=44100:cl=mono",
    "-t",
    endCard.toFixed(3),
    "-c:v",
    "libx264",
    "-tune",
    "stillimage",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-ac",
    "1",
    endMp4,
  ]);
  parts.push(endMp4);
  await page.close();
  const list = join(dir, "parts.txt");
  writeFileSync(list, parts.map((p) => `file '${resolve(p)}'`).join("\n"));
  const out = `${dir}.mp4`;
  run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", out]);
  return { file: out, seconds: Math.round(duration(out) * 10) / 10, tempo };
}

async function candidates(args) {
  const file = option(args, "facts", undefined);
  if (file) return JSON.parse(readFileSync(file, "utf8"));
  const kinds = option(args, "kinds", undefined);
  const url = `${apiBase(args)}/admin/fact-candidates${kinds ? `?kinds=${encodeURIComponent(kinds)}` : ""}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${adminSecret(args)}` } });
  if (!res.ok) throw new Error(`fact-candidates: HTTP ${res.status} ${await res.text()}`);
  return res.json();
}

async function main(args) {
  const out = option(args, "out", undefined);
  if (!out) {
    process.stderr.write("--out DIR is required\n");
    process.exit(2);
  }
  const data = await candidates(args);
  for (const e of data.errors ?? []) {
    process.stderr.write(`kind ${e.kind} failed, skipped today: ${e.error}\n`);
  }
  const saveTo = option(args, "save-candidates", undefined);
  if (saveTo) writeFileSync(saveTo, JSON.stringify(data));
  const usedFile = option(args, "used", undefined);
  const used = new Set(usedFile ? JSON.parse(readFileSync(usedFile, "utf8")) : []);
  const checksFile = option(args, "checks", undefined);
  const checks = checksFile ? JSON.parse(readFileSync(checksFile, "utf8")) : {};
  const only = option(args, "only", undefined);
  const historyFile = option(args, "history", undefined);
  const named = new Set(only ? only.split(",") : []);
  for (const f of data.facts.filter((x) => x.hold && (!only || named.has(x.id)))) {
    process.stderr.write(`held for a hand check: ${f.id}: ${f.hold}\n`);
  }
  const facts = only
    ? only.split(",").map((id) => {
        const f = data.facts.find((x) => x.id === id);
        if (!f) throw new Error(`fact ${id} is not among the candidates`);
        return f;
      })
    : pickNovelFacts(
        data.facts,
        historyFile ? JSON.parse(readFileSync(historyFile, "utf8")) : [],
        Number(option(args, "count", "1")),
        option(args, "date", data.as_of),
        used,
      );
  if (!only && facts.length < Number(option(args, "count", "1"))) {
    process.stderr.write(
      `the novelty rule allows only ${facts.length} of the facts asked for today; nothing relaxed\n`,
    );
  }
  mkdirSync(out, { recursive: true });
  const render = !args.includes("--no-render");
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const entries = [];
  try {
    for (const [i, fact] of facts.entries()) {
      const n = String(i + 1).padStart(2, "0");
      const slug = `${n}-${fact.id.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}`.slice(0, 80);
      const dir = join(out, slug);
      const entry = { n, fact, hand_check: checks[fact.id] ?? { verdict: "pending", note: "" } };
      if (render) {
        const r = await renderFact(browser, fact, dir, data.as_of);
        rmSync(dir, { recursive: true, force: true });
        Object.assign(entry, { video: `${slug}.mp4`, seconds: r.seconds, tempo: r.tempo });
        if (r.seconds > MAX_SECONDS + 0.5 || r.seconds < MIN_SECONDS - 0.5) {
          entry.hand_check = { verdict: "fail", note: `length ${r.seconds} s is outside 30-60 s` };
        }
      } else {
        mkdirSync(dir, { recursive: true });
        const page = await browser.newPage({ viewport: { width: W, height: H } });
        await page.setContent(frameHtml(fact, fact.narration[0], { date: data.as_of }));
        await page.screenshot({ path: join(dir, "frame.png") });
        await page.close();
      }
      entries.push(entry);
      process.stdout.write(`${n} ${fact.id} ${entry.seconds ?? ""}\n`);
    }
  } finally {
    await browser.close();
  }
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify(
      { as_of: data.as_of, videos: entries, rejected: data.rejected, errors: data.errors ?? [] },
      null,
      2,
    ),
  );
  writeFileSync(join(out, "manifest.md"), manifestMarkdown(entries, data.as_of));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err.stack ?? err}\n`);
    process.exit(1);
  });
}
