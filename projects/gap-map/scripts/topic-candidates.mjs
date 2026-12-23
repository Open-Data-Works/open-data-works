// Candidate data files for more topic pages (docs/research/topic-candidates/README.md).
//
//   T="node projects/gap-map/scripts/topic-candidates.mjs"; D=<a folder outside the repository>
//   $T fetch  --dir D [--day YYYY-MM-DD]      the nightly public files (no database read)
//   $T find   --dir D [--topic T]             what the rules pick: D/<topic>.found.jsonl, to read
//   $T build  --dir D [--topic T]             checks each quote on the stored copy; D/data/<topic>
//   $T sample --dir D --topic T --seed S [--n 60]        a seeded sample for the blind check
//   $T tally  --dir D --topic T --seed S --verdicts F --on YYYY-MM-DD    scores it: checks.json
//
// Nothing here publishes: a topic becomes public only through skill topic-pages.
import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"; // prettier-ignore
import { dirname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  contactDetail,
  drawSeeded,
  isGoverningBodyName,
  isResidentComment,
  publicText,
  wilson,
} from "../core/dist/index.js";
import { screenItemTitle } from "../core/dist/name-screen.js";
import { adminClient, option } from "./lib/admin.mjs";
import { poolChecks, readVerdicts, scoreRound } from "./lib/topic-candidates/check.mjs";
import { consentVotes, countRows, findMatters, matterKey, metaFile, rowsFile, titleKey, toRows } from "./lib/topic-candidates/rows.mjs"; // prettier-ignore
import { answerWords, oneLine, readCsv, sha256 } from "./lib/topic-candidates/text.mjs";
import { CANDIDATE_TOPICS, COMMON_LIMITS } from "./lib/topic-candidates/topics.mjs";

const REPO = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../../.."));
/** In git: what a reader ruled on single items (keys are hashes). Rows and checks are not. */
const HOME = join(REPO, "docs/research/topic-candidates");
const PACKS = {
  "odw-meetings-csv.zip": ["odw-agenda-items.csv", "odw-meetings.csv"],
  "odw-directory-csv.zip": ["odw-governments.csv"],
};
const [command, ...args] = process.argv.slice(2);
const say = (s) => process.stdout.write(`${s}\n`);
function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}
const readJson = (f, fallback) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : fallback);

const dir = option(args, "dir", undefined);
if (!dir) fail("--dir DIR is required (a folder outside the repository)");
mkdirSync(dir, { recursive: true });
if (!relative(REPO, realpathSync(dir)).startsWith(".."))
  fail("--dir must be outside the repository: it holds item titles");

/** A topic's rows, meta and checks: they hold titles, so they stay in the working folder. */
const dataOf = (topic) => join(dir, "data", topic.id);

function chosenTopics() {
  const id = option(args, "topic", undefined);
  const list = CANDIDATE_TOPICS.filter((t) => !id || t.id === id);
  return list.length ? list : fail(`--topic must be one of ${CANDIDATE_TOPICS.map((t) => t.id).join(", ")}`); // prettier-ignore
}
const oneTopic = () => (option(args, "topic", undefined) ? chosenTopics()[0] : fail("--topic is required")); // prettier-ignore
const seedOf = () => {
  const seed = Number(option(args, "seed", undefined));
  return Number.isInteger(seed) ? seed : fail("--seed must be a whole number");
};

async function fetchFiles() {
  const day = option(args, "day", "latest");
  const get = async (name) => {
    const res = await fetch(`https://opendataworks.org/data/${day}/${name}`);
    if (!res.ok || !res.body) throw new Error(`${name}: HTTP ${res.status}`);
    return res;
  };
  const manifest = await (await get("manifest.json")).json();
  for (const [zip, members] of Object.entries(PACKS)) {
    const want = manifest.files.find((f) => f.name === zip)?.sha256;
    const file = join(dir, zip);
    await pipeline(Readable.fromWeb((await get(zip)).body), createWriteStream(file));
    if (sha256(readFileSync(file)) !== want)
      throw new Error(`${zip}: sha256 is not the manifest's`);
    execFileSync("unzip", ["-o", "-q", file, ...members, "-d", dir]);
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  say(`files of ${manifest.build_date}`);
}

const csv = (name) =>
  readCsv(createReadStream(join(dir, name), { encoding: "utf8", highWaterMark: 1 << 20 }));

/**
 * Every item with its meeting and government. Titles stay as published (Desk ruling
 * odw-show-and-label-2026-12-23); `may_name` only marks those the name screen would stop.
 */
async function readItems(topics) {
  const manifest = readJson(join(dir, "manifest.json"), null) ?? fail("run fetch first");
  const meetings = new Map();
  const governments = new Map();
  const raw = [];
  await Promise.all([
    (async () => {
      for await (const m of csv("odw-meetings.csv")) meetings.set(m.meeting_id, m);
    })(),
    (async () => {
      for await (const g of csv("odw-governments.csv")) governments.set(g.government_id, g);
    })(),
    (async () => {
      for await (const i of csv("odw-agenda-items.csv")) raw.push(i);
    })(),
  ]);
  const govs = [...new Set(raw.map((i) => i.government_id))].map((id) => governments.get(id));
  const consent = consentVotes(raw);
  const byMatter = new Map();
  const items = [];
  for (const i of raw) {
    i.meeting = meetings.get(i.meeting_id);
    i.government = governments.get(i.government_id);
    if (!i.meeting || !i.government) throw new Error(`item ${i.item_id}: no meeting or government`);
    if (i.meeting.cancelled === "1") continue;
    i.consent = consent.get(i.meeting_id);
    if (i.platform === "legistar" && i.matter_file) {
      const k = matterKey(i);
      byMatter.set(k, [...(byMatter.get(k) ?? []), i]);
    }
    if (!topics.some((t) => t.classify(oneLine(i.title)))) continue;
    const s = screenItemTitle(i.title, {
      body: i.meeting.body,
      meetingTitle: i.meeting.title,
      section: i.section,
      government: `${i.government.name} ${i.government.county_name}`,
    });
    const may_name = s.withheld || (s.titlePublic ?? i.title) !== i.title || publicText(i.title) !== oneLine(i.title); // prettier-ignore
    items.push({ ...i, may_name });
  }
  return {
    items,
    siblings: (key) => byMatter.get(key) ?? [],
    searched: {
      build_date: manifest.build_date,
      files: Object.fromEntries(manifest.files.filter((f) => f.name in PACKS).map((f) => [f.name, f.sha256])), // prettier-ignore
      items: raw.length,
      governments: govs.length,
      states: new Set(govs.map((g) => g.state)).size,
      population: govs.reduce((a, g) => a + Number(g.population || 0), 0),
    },
  };
}

/** The governing body in a meeting where it votes: work sessions take direction, not final votes. */
const decides = (body) =>
  (isGoverningBodyName(body) || /\bconcurrent meeting\b.*\bcity council\b/i.test(body ?? "")) &&
  !/work ?(session|shop)|study session|special work|closed session/i.test(body ?? "");

/** Why a text may not be shown, or null. A name is never a reason. */
function guard(text) {
  if (contactDetail(text)) return "contact_detail";
  if (isResidentComment(text)) return "resident_comment";
  return null;
}

/** A reader's rulings by title key: {drop: reason} or {kind}. Keys are hashes, never titles. */
const rulingsOf = (topic) => new Map(Object.entries(readJson(join(HOME, topic.id, "rulings.json"), {}))); // prettier-ignore

async function find() {
  const topics = chosenTopics();
  const { items, siblings, searched } = await readItems(topics);
  const found = new Map();
  for (const topic of topics) {
    const { matters, left } = findMatters(topic, items, { isGoverning: decides, guard, siblings, rulings: rulingsOf(topic) }); // prettier-ignore
    found.set(topic.id, matters);
    const line = (m, n) =>
      JSON.stringify({ n: n + 1, key: titleKey(m.item), state: m.item.government.state, government: m.item.government.name, body: m.item.meeting.body, date: m.item.meeting.meeting_date, kind: m.kind, detail: m.detail, outcome: m.outcome, outcome_text: m.outcome_text, listings: m.item_ids.length, may_name: m.item.may_name, quote: m.quote }); // prettier-ignore
    writeFileSync(join(dir, `${topic.id}.found.jsonl`), `${matters.map(line).join("\n")}\n`);
    const govs = new Set(matters.map((m) => m.item.government_id)).size;
    say(`${topic.id}: ${matters.length} matters, ${govs} governments; left out ${JSON.stringify(left)}`); // prettier-ignore
  }
  return { found, searched };
}

/** Stored answers by snapshot id, read once from the api and kept in the working folder. */
async function readStored(ids) {
  const cache = join(dir, "stored");
  mkdirSync(cache, { recursive: true });
  const call = adminClient(args, { timeoutMs: 60_000 });
  const out = new Map();
  const queue = [...ids];
  const failed = [];
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
        const f = join(cache, `${id}.json`);
        try {
          if (!existsSync(f))
            writeFileSync(f, JSON.stringify(await call("GET", `/admin/agenda-items/snapshot/${id}`))); // prettier-ignore
          const s = readJson(f);
          out.set(id, { source_url: s.source_url, sha256: sha256(s.body), words: answerWords(s.body) }); // prettier-ignore
        } catch (e) {
          failed.push(`${id}: ${String(e).slice(0, 160)}`);
        }
      }
    }),
  );
  if (failed.length) fail(`${failed.length} stored copies not read, run it again; first: ${failed[0]}`); // prettier-ignore
  return out;
}

async function build() {
  const topics = chosenTopics();
  const { found, searched } = await find();
  const ids = new Set([...found.values()].flat().map((m) => Number(m.item.snapshot_id)));
  const stored = await readStored(ids);
  for (const topic of topics) {
    const home = dataOf(topic);
    mkdirSync(home, { recursive: true });
    const old = readJson(join(home, "rows.json"), { rows: [], last_id: 0 });
    const asOf = searched.build_date;
    const { rows, missing, lastId } = toRows(topic, found.get(topic.id), { stored, asOf, previous: old.rows, lastId: old.last_id }); // prettier-ignore
    const rowsText = rowsFile(topic, asOf, rows, lastId);
    writeFileSync(join(home, "rows.json"), rowsText);
    const check = poolChecks(readJson(join(home, "checks.json"), null), wilson, rows.length);
    writeFileSync(join(home, "meta.json"), metaFile(topic, { asOf, rows, rowsText, searched, limits: COMMON_LIMITS, check })); // prettier-ignore
    const c = countRows(rows);
    say(`${topic.id}: ${c.rows} rows, ${c.governments} governments, ${c.states} states, outcomes ${JSON.stringify(c.by_outcome)}; ${missing.length} without a link or a quote in the stored copy`); // prettier-ignore
  }
}

/** One packet per drawn row: the row as a reader of the page sees it, and the whole record. */
async function writePackets(topic, rows, file) {
  const want = new Map(rows.flatMap((r) => r.item_ids.map((id) => [String(id), r.id])));
  const listed = new Map(rows.map((r) => [r.id, []]));
  const meetings = new Map();
  await Promise.all([
    (async () => {
      for await (const m of csv("odw-meetings.csv")) meetings.set(m.meeting_id, m);
    })(),
    (async () => {
      for await (const i of csv("odw-agenda-items.csv"))
        if (want.has(i.item_id)) listed.get(want.get(i.item_id)).push(i);
    })(),
  ]);
  const show = ({ id, government, state, date, body, category, detail, outcome, outcome_text, amount_usd, quote }) => // prettier-ignore
    ({ id, government, state, date, body, kind: topic.categories[category], ...detail, outcome, outcome_text, amount_usd, quote }); // prettier-ignore
  const packet = (r) => ({
    row: show(r),
    record: listed.get(r.id).map((i) => {
      const m = meetings.get(i.meeting_id);
      return { date: m.meeting_date, body: m.body, section: i.section, title: oneLine(i.title), type: i.matter_type, file: i.matter_file, status: i.matter_status, action: i.action, result: i.outcome }; // prettier-ignore
    }).sort((a, b) => a.date.localeCompare(b.date)), // prettier-ignore
  });
  writeFileSync(file, rows.map((r) => `${JSON.stringify(packet(r), null, 1)}\n`).join("\n"));
}

async function sample() {
  const topic = oneTopic();
  const seed = seedOf();
  const text = readFileSync(join(dataOf(topic), "rows.json"), "utf8");
  const { rows } = JSON.parse(text);
  const rounds = readJson(join(dataOf(topic), "checks.json"), null)?.rounds ?? [];
  const n = Number(option(args, "n", "60"));
  const unread = (rs) => {
    const seen = new Set(rs.flatMap((r) => r.ids));
    return rows.filter((r) => !seen.has(r.id));
  };
  // Rows no reader has judged; when a small topic runs out, rows not judged in this same file.
  const fresh = unread(rounds);
  const pool =
    fresh.length >= n ? fresh : unread(rounds.filter((r) => r.data_sha256 === sha256(text)));
  const drawn = drawSeeded(pool, { kind: "lcg1", seed, n, idOf: (r) => Number(r.id.split("-")[1]) }); // prettier-ignore
  writeFileSync(join(dir, `${topic.id}.sample-${seed}.json`), JSON.stringify({ seed, pool: pool.length, rows_sha256: sha256(text), rows: drawn }, null, 1)); // prettier-ignore
  await writePackets(topic, drawn, join(dir, `${topic.id}.packets-${seed}.txt`));
  say(`${topic.id}: ${drawn.length} of ${pool.length} rows drawn with seed ${seed}`);
}

function tally() {
  const topic = oneTopic();
  const seed = seedOf();
  const on = option(args, "on", "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) fail("--on must be the day of the check");
  const drawn = readJson(join(dir, `${topic.id}.sample-${seed}.json`), null) ?? fail("run sample first"); // prettier-ignore
  const now = sha256(readFileSync(join(dataOf(topic), "rows.json")));
  if (now !== drawn.rows_sha256) fail("rows.json changed since the sample was drawn");
  const ids = drawn.rows.map((r) => r.id);
  const verdicts = readVerdicts(readFileSync(option(args, "verdicts", ""), "utf8"), ids);
  const file = join(dataOf(topic), "checks.json");
  const old = readJson(file, { rounds: [] });
  if (old.rounds.some((r) => r.seed === seed)) fail(`seed ${seed} is already recorded`);
  const round = scoreRound(verdicts, { seed, on, pool: drawn.pool, data_sha256: now });
  writeFileSync(file, `${JSON.stringify({ ...old, rounds: [...old.rounds, round] }, null, 2)}\n`);
  say(`${topic.id}: ${round.right} of ${round.n} right, ${round.private_names_found} private names`); // prettier-ignore
}

const commands = { fetch: fetchFiles, find, build, sample, tally };
if (!commands[command]) fail(`command must be one of ${Object.keys(commands).join(", ")}`);
await commands[command]();
