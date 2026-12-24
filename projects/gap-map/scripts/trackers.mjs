// The topic trackers (docs/research/trackers/README.md): one script for every topic.
//
//   T="node projects/gap-map/scripts/trackers.mjs"; D=<a folder outside the repository>
//   $T fetch      --dir D [--day YYYY-MM-DD]     the nightly public files (no database read)
//   $T candidates --dir D --topic T              new or changed items to read: D/T/read.jsonl
//   $T judge      --dir D --topic T --answers F  adds the reader's answers to judgements.csv
//   $T build      --dir D --topic T              checks quotes on the stored copies, writes rows
//   $T sample     --dir D --topic T --seed S     a seeded sample of shown rows for the hand check
//   $T tally      --dir D --topic T --seed S --verdicts F --on YYYY-MM-DD   scores it: checks.json
//   $T correct    --dir D --topic T --before F --reasons F --seed S --on YYYY-MM-DD
//                 records rows corrected since the passing round and fixes the confirming seed
//   $T tally ... --confirms   joins that seed's round with the passing one: the published figure
//   $T labels     --dir D --topic T [--rows F]   (labels no title names; changes nothing)
//   $T recheck    --dir D --topic T --seed S --why "..." --on YYYY-MM-DD   (a full read's one second check)
//   $T fullread   --dir D --topic T --read N --wrong M --on YYYY-MM-DD [--reread F]
//                 every row was read: ends the old rounds; the next sample draws from all rows
//   $T probe      --dir D --topic T --seed S     a sample of near items the search did not pick
//   $T packets    --dir D --topic T [--seed S] [--size 70]   every shown row, or a sample, with its
//                 whole record, for the readers: holds names, so it stays in the working folder
//   $T missed     --dir D --topic T --seed S --found K --on YYYY-MM-DD   scores that sample
//
// Run build again after tally or missed: the meta file carries the result.
//
// Every step can be run again: judged items are not read twice and stored copies are kept in D.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import {
  contactDetail,
  drawSeeded,
  isResidentComment,
  parseCsv,
  repoMeetingName,
  repoText,
  wilson,
} from "../core/dist/index.js";
import { RAW, REASON_CODES, freeWords, accuracyOf, assertNewRound, correctedAfter, startFullRead, startSecondCheck, correctionsOf, pooledAccuracy, restatedRound, answerText, buildRows, checkBlock, compileSearch, contentHash, countRows, judgementProblems, judgementsFile, matchSearch, metaFile, missedOf, oneLine, withoutTitle, withoutTitleKey, TITLES_PUBLISHED_ONLY, planJudgements, readVerdicts, rowsFile, titleKey, consentItemsOf, motionsOf, notesOf, sectionsOf, votesOf } from "./lib/trackers.mjs"; // prettier-ignore
import { LABEL_WORDS, labelProblems } from "./lib/topic-labels.mjs";
import { COMMON_LIMITS, advises, readMotion, stepBeyond } from "./lib/topic-candidates/steps.mjs";
import { fetchExport, readExport } from "./lib/trackers-export.mjs";
import { packetOf } from "./lib/trackers-packets.mjs";

const REPO = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../../.."));
const [command, ...args] = process.argv.slice(2);
const HOME = option(args, "home", join(REPO, "docs/research/trackers"));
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

const { topics: TOPICS } = readJson(join(HOME, "topics.json"));
const chosen =
  command === "fetch"
    ? null
    : (TOPICS.find((t) => t.id === option(args, "topic", undefined)) ??
      fail(`--topic must be one of ${TOPICS.map((t) => t.id).join(", ")}`));
// A topic with "rules" takes its title, kinds, limits and classify() from that module.
const RULES = chosen?.rules
  ? (await import(new URL(`./lib/topic-candidates/${chosen.rules}.mjs`, import.meta.url).href))
      .default
  : {};
// An item that only gives a resident's comment is on no topic.
if (RULES.classify) {
  const classify = RULES.classify.bind(RULES);
  RULES.classify = (title) => (isResidentComment(title) ? null : classify(title));
  RULES.step_of = stepBeyond;
  RULES.advises = advises;
  RULES.read_motion = readMotion;
  RULES.limits = [...RULES.limits, ...COMMON_LIMITS];
}
const topicOf = () => ({ ...RULES, ...chosen });
function readJudgements(topic) {
  const f = join(HOME, topic.id, "judgements.csv");
  if (!existsSync(f)) return new Map();
  const [h, ...rows] = parseCsv(readFileSync(f, "utf8"));
  return new Map(
    rows
      .map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])))
      .map((j) => [Number(j.item_id), { ...j, item_id: Number(j.item_id) }]),
  );
}
function writeJudgements(topic, judgements) {
  for (const j of judgements.values()) {
    const p = judgementProblems(j, topic);
    if (p.length) fail(`judgement ${j.item_id}: ${p.join(", ")}`);
  }
  const lines = new Map([...judgements].map(([id, j]) => [id, withoutTitleKey(topic, j)]));
  writeFileSync(join(HOME, topic.id, "judgements.csv"), judgementsFile(lines));
}
const candidatesOf = async (topic) => {
  // An item judged before stays a candidate, so a changed rule drops its row and does not hold it.
  const judged = topic.classify ? readJudgements(topic) : null;
  if (judged) {
    // Also a title a reader kept that the rules do not take, when a re-read gave it a new id.
    const byHand = new Set([...judged.values()].filter((j) => j.by === "hand" && j.decision === "keep" && j.title_key).map((j) => j.title_key)); // prettier-ignore
    return readExport(dir, (i) => judged.has(Number(i.item_id)) || topic.classify(oneLine(i.title)) !== null || (byHand.size > 0 && topic.near.test(i.title) && byHand.has(titleKey({ ...i, title: repoText(i.title) })))); // prettier-ignore
  }
  const search = compileSearch(topic.search);
  return readExport(dir, (i) => matchSearch(search, i) !== null);
};

async function candidates() {
  const topic = topicOf();
  const { items, searched } = await candidatesOf(topic);
  const judgements = readJudgements(topic);
  const plan = planJudgements(topic, items, judgements);
  // Those calls hold for an item id only: a re-read with new ids needs them made again.
  const here = new Set(items.map((i) => Number(i.item_id)));
  const gone = topic.titles === TITLES_PUBLISHED_ONLY ? [...judgements.values()].filter((j) => j.by === "hand" && !here.has(j.item_id)) : []; // prettier-ignore
  if (gone.length) say(`${topic.id}: ${gone.length} calls by hand are for items no longer in the file, read their new listings again: ${gone.map((j) => j.item_id).join(", ")}`); // prettier-ignore
  for (const [id, j] of plan.settled) judgements.set(id, j);
  mkdirSync(join(HOME, topic.id), { recursive: true });
  writeJudgements(topic, judgements);
  const work = join(dir, topic.id);
  mkdirSync(work, { recursive: true });
  const packets = plan.toRead.map((g, n) => {
    const i = g.at(-1);
    return {
      n: n + 1,
      item_ids: g.map((x) => Number(x.item_id)),
      hashes: g.map(contentHash),
      title_key: titleKey(i),
      was: judgements.get(Number(i.item_id))?.category || undefined,
      government: `${i.government.name}, ${i.government.state}`,
      date: i.meeting.meeting_date,
      body: i.meeting.body,
      section: i.section,
      action: i.action || undefined,
      outcome: i.outcome || undefined,
      title: i.title,
    };
  });
  writeFileSync(join(work, "read.jsonl"), packets.map((p) => `${JSON.stringify(p)}\n`).join(""));
  const c = plan.counts;
  say(
    `${topic.id}: searched ${searched.items} items of ${searched.build_date}, ${items.length} hits: ` +
      `${c.stands} judged before, ${c.rule} by rule, ${c.same_title} same title, ${c.to_read} titles to read`,
  );
}

/** Answers: lines "n category" (keep) or "n - reason" (drop). Every packet needs one. */
function judge() {
  const topic = topicOf();
  if (!option(args, "answers", undefined)) fail("--answers FILE is required");
  const packets = readFileSync(join(dir, topic.id, "read.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); // prettier-ignore
  const answers = new Map();
  for (const line of readFileSync(option(args, "answers", undefined), "utf8").split("\n")) {
    if (!line.trim()) continue;
    const [n, what, ...why] = line.trim().split(/\s+/);
    if (answers.has(Number(n))) fail(`packet ${n} is answered twice`);
    answers.set(Number(n), { what, why: why.join(" ") });
  }
  // Packet numbers change with every run of candidates.
  if (
    statSync(option(args, "answers", undefined)).mtimeMs <
    statSync(join(dir, topic.id, "read.jsonl")).mtimeMs
  )
    // prettier-ignore
    fail("these answers are older than read.jsonl: they are for other titles");
  const extra = [...answers.keys()].filter((n) => !packets.some((p) => p.n === n));
  if (extra.length) fail(`answers for packets that do not exist: ${extra.join(", ")}`);
  const missing = packets.filter((p) => !answers.has(p.n)).map((p) => p.n);
  if (missing.length) fail(`no answer for packets ${missing.slice(0, 20).join(", ")}`);
  const judgements = readJudgements(topic);
  let kept = 0;
  for (const p of packets) {
    const a = answers.get(p.n);
    const keep = a.what !== "-";
    if (keep) kept++;
    p.item_ids.forEach(
      (item_id, x) =>
      judgements.set(item_id, { item_id, title_key: p.title_key, hash: p.hashes[x], decision: keep ? "keep" : "drop", category: keep ? a.what : "", by: "hand", reason: reasonText(a.why) }), // prettier-ignore
    );
  }
  writeJudgements(topic, judgements);
  say(`${topic.id}: ${packets.length} titles judged, ${kept} kept`);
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
    Array.from({ length: 6 }, async () => {
      for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
        const f = join(cache, `${id}.json`);
        try {
          if (!existsSync(f))
            writeFileSync(f, JSON.stringify(await call("GET", `/admin/agenda-items/snapshot/${id}`))); // prettier-ignore
          const s = readJson(f);
          out.set(id, {
            source_url: s.source_url,
            sha256: createHash("sha256").update(s.body).digest("hex"),
            text: answerText(s.body),
            votes: votesOf(s.body),
            motions: motionsOf(s.body),
            notes: notesOf(s.body),
            sections: sectionsOf(s.body),
            consent: consentItemsOf(s.body),
          });
        } catch (e) {
          failed.push(`${id}: ${String(e).slice(0, 160)}`);
        }
      }
    }),
  );
  // A row held for a copy that could not be read loses its details, so nothing is written.
  if (failed.length) fail(`${failed.length} stored copies not read, run it again; first: ${failed[0]}`); // prettier-ignore
  return out;
}

async function build() {
  const topic = topicOf();
  const { items, searched } = await candidatesOf(topic);
  const judgements = readJudgements(topic);
  const plan = planJudgements(topic, items, judgements);
  if (plan.toRead.length) fail(`${plan.toRead.length} titles are not judged yet: run candidates`);
  const kept = items.filter((i) => plan.settled.get(Number(i.item_id)).decision === "keep");
  const stored = await readStored(new Set(kept.map((i) => i.snapshot_id)));
  const old = readJson(join(HOME, topic.id, "rows.json"), { rows: [], last_id: 0 });
  // Rows taken out for good (topics.json "removed_rows"); their ids are never used again.
  const lastBefore = old.last_id ?? Math.max(0, ...old.rows.map((r) => Number(r.id.split("-")[1])));
  const removed = new Set(topic.removed_rows ?? []);
  const back = old.rows.filter((r) => removed.has(r.id) && kept.some((i) => r.item_ids.includes(Number(i.item_id)))); // prettier-ignore
  if (back.length)
    fail(`removed_rows ${back.map((r) => r.id).join(", ")}: their items are still judged "keep", so they would come back under a new id`); // prettier-ignore
  old.rows = old.rows.filter((r) => !removed.has(r.id));
  // Also the calls on items no longer in the files: they keep an earlier row held, not lost.
  const all = new Map([...judgements, ...plan.settled]);
  const patterns = compileSearch(topic.search ?? []).flatMap((g) => [...g.any, ...g.all]);
  const asOf = searched.build_date;
  const {
    not_names: sharedNotNames = [],
    withheld_names: withheld = [],
    government_names: names = {},
    minutes_check: minutes,
  } = readJson(join(HOME, "topics.json"));
  const notNames = [...sharedNotNames, ...(topic.not_names ?? [])];
  const { rows, lastId, hidden } = buildRows(topic, { mask: repoText, maskBody: repoMeetingName, names, notNames, withheld: [...withheld, ...(topic.withheld_names ?? [])], patterns, kept, judgements: all, previous: old.rows, stored: (i) => stored.get(String(i.snapshot_id)) ?? null, asOf, lastId: lastBefore }); // prettier-ignore
  const ids = new Set(rows.map((r) => r.id));
  const lost = old.rows.filter((r) => !ids.has(r.id)).map((r) => r.id);
  if (lost.length) say(`${topic.id}: ${lost.length} earlier rows are gone, joined to another row or no longer kept: ${lost.slice(0, 20).join(", ")}`); // prettier-ignore
  // What a person read for a row holds by its id: say so when that row is no longer shown.
  const unread = Object.entries(topic.read_outcomes ?? {}).filter(([id, r]) => !r.hold && rows.find((x) => x.id === id)?.status !== "shown").map(([id]) => id); // prettier-ignore
  if (unread.length) say(`${topic.id}: ${unread.length} hand readings no longer reach a shown row, read them again: ${unread.join(", ")}`); // prettier-ignore
  const checks = readJson(join(HOME, topic.id, "checks.json"), null);
  // The page's own guards (core/src/topics.ts), on the public files themselves.
  const problems = rows
    .filter((x) => x.status === "shown")
    .flatMap((x) => {
      const texts = [x.quote, x.outcome_text ?? "", x.body ?? "", ...Object.values(x.detail)];
      const contact = texts
        .flatMap((t) => [t, repoText(t)])
        .map(contactDetail)
        .find(Boolean);
      return [
        ...(contact ? [`${x.id}: ${contact}`] : []),
        ...(isResidentComment(x.quote, x.title) ? [`${x.id}: only a resident's words`] : []),
      ];
    });
  if (problems.length)
    fail(`fix first (a drop rule, removed_rows or withheld_names):\n${problems.join("\n")}`);
  // With their quotes, for the readers of the check; never in git.
  // The titles as published come along: the page shows them, so the readers judge them.
  const published = new Map(kept.map((i) => [Number(i.item_id), oneLine(i[RAW].title)]));
  const full = rows.map((r) => ({ ...r, titles_published: [...new Set(r.item_ids.map((i) => published.get(i)).filter(Boolean))] })); // prettier-ignore
  writeFileSync(join(dir, topic.id, "rows.full.json"), JSON.stringify({ rows: full }, null, 1));
  // A topic without a rules module may be built before it has label words; one with rules may not.
  const guessed = topic.classify || LABEL_WORDS[topic.id] ? guessedLabels(topic.id, full, (r) => r.titles_published) : []; // prettier-ignore
  if (guessed.length && topic.classify)
    fail(`a label must be named in the record (lib/topic-labels.mjs):\n${guessed.map((g) => `${g.id}: ${g.problems.join("; ")}`).join("\n")}`); // prettier-ignore
  if (guessed.length)
    say(`${topic.id}: ${guessed.length} labels not named in the title: run labels`);
  const committed = rows.map((r) => withoutTitle(topic, r));
  const rowsText = rowsFile(topic, asOf, committed, lastId);
  writeFileSync(join(HOME, topic.id, "rows.json"), rowsText);
  writeFileSync(join(HOME, topic.id, "meta.json"), metaFile(topic, { asOf, rows: committed, rowsText, searched, checks, reviewed: notNames, minutes: topic.classify ? undefined : minutes })); // prettier-ignore
  writeFileSync(join(dir, topic.id, "hidden.json"), JSON.stringify(hidden, null, 1));
  if (checks?.accuracy && checkBlock(checks, rowsText) === null)
    say(`${topic.id}: the rows differ from the checked ones: not publishable until a new check`);
  const c = countRows(rows);
  const why = Object.entries(Object.groupBy(rows.filter((r) => r.hold_reason), (r) => r.hold_reason)).map(([k, v]) => `${k} ${v.length}`); // prettier-ignore
  say(
    `${topic.id}: ${c.rows} rows shown in ${c.governments} governments (${c.states} states), ` +
      `${rows.filter((r) => r.added_on === asOf).length} new, ${c.held_rows} held${why.length ? ` (${why.join(", ")})` : ""}`,
  );
}

const guessedLabels = (id, rows, titlesOf) =>
  rows
    .filter((r) => r.status === "shown")
    .map((r) => ({
      id: r.id,
      label: r.title,
      problems: labelProblems(id, r, titlesOf(r)),
      titles: titlesOf(r),
    })) // prettier-ignore
    .filter((r) => r.problems.length);

/**
 * Lists the shown rows whose label no published title names. Changes nothing: the list, with its
 * titles, goes to the working folder. `--rows F` reads another copy of the topic's rows.json.
 */
async function labels() {
  const topic = topicOf();
  const { rows } = readJson(option(args, "rows", join(HOME, topic.id, "rows.json")));
  const want = new Set(rows.flatMap((r) => r.item_ids));
  const { items } = await readExport(dir, (i) => want.has(Number(i.item_id)));
  const byId = new Map(items.map((i) => [Number(i.item_id), oneLine(i[RAW].title)]));
  // A row from a file or an item no longer listed has only its quote.
  const titlesOf = (r) => [...r.item_ids.map((i) => byId.get(i)), r.quote].filter(Boolean);
  const found = guessedLabels(topic.id, rows, titlesOf);
  mkdirSync(join(dir, topic.id), { recursive: true });
  writeFileSync(join(dir, topic.id, "labels.json"), JSON.stringify(found, null, 1));
  const shown = rows.filter((r) => r.status === "shown").length;
  say(`${topic.id}: ${found.length} of ${shown} shown rows have a label their titles do not name`);
}

const checksFile = (topic) => join(HOME, topic.id, "checks.json");
const drawId = (r) => Number(r.id.split("-")[1]);
const seedOf = () => {
  const seed = Number(option(args, "seed", undefined));
  return Number.isInteger(seed) ? seed : fail("--seed must be a whole number");
};
const dayOf = () => {
  const on = option(args, "on", undefined);
  return /^\d{4}-\d{2}-\d{2}$/.test(on ?? "") ? on : fail("--on must be the day of the check");
};
function writeChecks(topic, change) {
  const old = readJson(checksFile(topic), {});
  const next = change(old);
  const free = freeWords(topic, next);
  if (free.length)
    fail(`${topic.id}: only these reasons may be written: ${REASON_CODES.join(", ")} (not so: ${[...new Set(free)].join(", ")})`); // prettier-ignore
  writeFileSync(checksFile(topic), `${JSON.stringify({ ...old, ...next }, null, 2)}\n`);
}

const shaOfRows = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** A reason as the public ledgers keep it. One about a private name says only that, never the name. */
function reasonText(why) {
  return /^private_name\b/.test(why) ? "private_name" : repoText(why);
}
/** Corrections with the old and new values masked: the old file may have held a name. */
const maskedCorrections = (rows) => {
  const mask = (v) =>
    typeof v === "string"
      ? repoText(v)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)]))
        : v;
  return rows.map((r) => ({ ...r, ...(r.was ? { was: mask(r.was) } : {}), ...(r.now ? { now: mask(r.now) } : {}) })); // prettier-ignore
};
/** "id why" lines as a map. */
const reasonsOf = (path) => new Map(readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => [l.split(" ")[0], reasonText(l.slice(l.indexOf(" ") + 1).trim())])); // prettier-ignore

/** Corrections made after the check: the figure is counted again and holds for the new file. */
function correctAfter(topic) {
  const before = option(args, "before", undefined);
  const now = join(HOME, topic.id, "rows.json");
  const rows = maskedCorrections(correctionsOf(readJson(before).rows, readJson(now).rows, reasonsOf(option(args, "reasons", undefined)))); // prettier-ignore
  const also = option(args, "count-wrong", null);
  const idsOf = (seed) =>
    readJson(join(dir, topic.id, `sample-${seed}.json`)).rows.map((r) => r.id);
  writeChecks(topic, (old) => {
    const next = correctedAfter(old, { on: dayOf(), from: shaOfRows(before), to: shaOfRows(now), rows, idsOf, countWrong: also ? reasonsOf(also) : new Map() }, wilson); // prettier-ignore
    const a = next.accuracy;
    say(`${topic.id}: ${rows.length} rows corrected after the check, ${old.accuracy.right} right before, now ${a.right} of ${a.n}, ${a.percent}% (${a.ci_low} to ${a.ci_high}), ${a.passed ? "passed" : "not passed"}`); // prettier-ignore
    return next;
  });
}

/** Records row-by-row corrections since the passing round, and the seed of the confirming one. */
function correct() {
  const topic = topicOf();
  if (args.includes("--after")) return correctAfter(topic);
  const seed = seedOf();
  const before = option(args, "before", undefined);
  const now = join(HOME, topic.id, "rows.json");
  const reasons = reasonsOf(option(args, "reasons", undefined));
  writeChecks(topic, (old) => {
    const from = shaOfRows(before);
    if (from !== old.accuracy?.data_sha256) fail("--before is not the file the last round checked");
    const rows = maskedCorrections(
      correctionsOf(readJson(before).rows, readJson(now).rows, reasons),
    );
    say(`${topic.id}: ${rows.length} rows corrected, nothing else changed`);
    return { corrected: { on: dayOf(), from_sha256: from, to_sha256: shaOfRows(now), rows }, confirming_seed: seed }; // prettier-ignore
  });
}

/** Every row was read and corrected: the old rounds end, and one check of the new file follows. */
function fullRead() {
  const topic = topicOf();
  const number = (name) => {
    const n = Number(option(args, name, undefined));
    return Number.isInteger(n) && n >= 0 ? n : fail(`--${name} must be a whole number`);
  };
  const reread = option(args, "reread", null);
  const change = { on: dayOf(), read: number("read"), wrong: number("wrong"), reread: reread ? readJson(reread) : [] }; // prettier-ignore
  writeChecks(topic, (old) => startFullRead(old, change));
  say(`${topic.id}: every row read, ${change.wrong} of ${change.read} wrong and dealt with; draw its one check`); // prettier-ignore
}

/** The one second check of a full read: fixes the file and the seed before anything is drawn. */
function recheck() {
  const topic = topicOf();
  const change = { on: dayOf(), seed: seedOf(), sha: shaOfRows(join(HOME, topic.id, "rows.json")), why: option(args, "why", "") }; // prettier-ignore
  writeChecks(topic, (old) => startSecondCheck(old, change));
  say(`${topic.id}: second check fixed: seed ${change.seed}, rows ${change.sha}`);
}

function sample() {
  const topic = topicOf();
  const seed = seedOf();
  const fixed = readJson(checksFile(topic), {}).confirming_seed;
  if (fixed !== undefined && fixed !== seed) fail(`the confirming seed is fixed: ${fixed}`);
  const { rows } = readJson(join(HOME, topic.id, "rows.json"));
  const known = readJson(checksFile(topic), {});
  assertNewRound(known, seed);
  const checked = new Set(known.checked_ids ?? []);
  const pool = rows.filter((r) => r.status === "shown" && !checked.has(r.id));
  const n = Number(option(args, "n", "60"));
  const drawn = drawSeeded(pool, { kind: "lcg1", seed, n, idOf: drawId });
  const rowsSha = createHash("sha256").update(readFileSync(join(HOME, topic.id, "rows.json"))).digest("hex"); // prettier-ignore
  const frozen = known.second_check?.rows_sha256;
  if (frozen && frozen !== rowsSha) fail("rows.json changed since the second check was fixed");
  const file = join(dir, topic.id, `sample-${seed}.json`);
  writeFileSync(file, JSON.stringify({ seed, pool: pool.length, rows_sha256: rowsSha, rows: drawn }, null, 1)); // prettier-ignore
  say(`${topic.id}: ${drawn.length} of ${pool.length} rows drawn with seed ${seed}`);
}

function tally() {
  const topic = topicOf();
  const seed = seedOf();
  const drawn = readJson(join(dir, topic.id, `sample-${seed}.json`), null);
  if (!drawn) fail(`no sample with seed ${seed}: run sample first`);
  const ids = drawn.rows.map((r) => r.id);
  const verdicts = readVerdicts(readFileSync(option(args, "verdicts", undefined), "utf8"), ids);
  for (const v of verdicts.values()) v.why = reasonText(v.why);
  const correct = [...verdicts.values()].filter((v) => v.ok).length;
  const nowSha = createHash("sha256").update(readFileSync(join(HOME, topic.id, "rows.json"))).digest("hex"); // prettier-ignore
  if (nowSha !== drawn.rows_sha256) fail("rows.json changed since the sample was drawn: tally before correcting rows"); // prettier-ignore
  const accuracy = accuracyOf(verdicts, { seed, on: dayOf(), pool: drawn.pool, interval: wilson(correct, ids.length) }); // prettier-ignore
  Object.assign(accuracy, { data_sha256: nowSha }); // prettier-ignore
  assertNewRound(readJson(checksFile(topic), {}), seed);
  if (args.includes("--confirms")) return confirm(topic, accuracy, ids);
  writeChecks(topic, (old) => ({
    accuracy,
    corrected_after: undefined,
    earlier: [...(old.earlier ?? []), ...(old.accuracy ? [old.accuracy] : [])],
    checked_ids: [...new Set([...(old.checked_ids ?? []), ...ids])].sort(),
  }));
  say(
    `${topic.id}: ${correct} of ${ids.length} right, ${accuracy.percent}% ` +
      `(95% interval ${accuracy.ci_low} to ${accuracy.ci_high}), ${accuracy.passed ? "passed" : "not passed"}`,
  );
}

/** The confirming round: joined with the passing round before it, on the same rows. */
function confirm(topic, second, ids) {
  writeChecks(topic, (old) => {
    const first = old.accuracy;
    const c = old.corrected;
    if (first?.rounds) fail("this topic already has its confirming round");
    if (old.confirming_seed !== second.seed) fail("the confirming seed was not recorded first");
    if (c?.from_sha256 !== first?.data_sha256 || c.to_sha256 !== second.data_sha256)
      fail("the rows changed between the two rounds by more than the recorded corrections");
    if (ids.some((id) => old.checked_ids.includes(id))) fail("a drawn row was checked before");
    const firstIds = readJson(join(dir, topic.id, `sample-${first.seed}.json`)).rows.map((r) => r.id); // prettier-ignore
    const accuracy = pooledAccuracy(restatedRound(first, firstIds, c.rows), second, wilson);
    say(
      `${topic.id}: ${accuracy.rounds.map((r) => `${r.right}/${r.n}`).join(" + ")} = ${accuracy.right} of ${accuracy.n}, ` +
        `${accuracy.percent}% (95% interval ${accuracy.ci_low} to ${accuracy.ci_high}), ` +
        `${accuracy.private_names_found} private names, ${accuracy.passed ? "passed" : "not passed"}`,
    );
    return {
      accuracy,
      confirming_seed: undefined,
      checked_ids: [...new Set([...old.checked_ids, ...ids])].sort(),
    };
  });
}

async function probe() {
  const topic = topicOf();
  const seed = seedOf();
  const search = compileSearch(topic.search ?? []);
  const near = topic.near ?? new RegExp(topic.probe, "i");
  const picked = (i) => (topic.classify ? topic.classify(oneLine(i.title)) : matchSearch(search, i)) !== null; // prettier-ignore
  const { items } = await readExport(dir, (i) => near.test(i.title) && !picked(i));
  const n = Number(option(args, "n", "100"));
  const drawn = drawSeeded(items, { kind: "lcg1", seed, n, idOf: (i) => Number(i.item_id) });
  mkdirSync(join(dir, topic.id), { recursive: true });
  const file = join(dir, topic.id, `probe-${seed}.json`);
  const rows = drawn.map((i) => ({ item_id: Number(i.item_id), government: `${i.government.name}, ${i.government.state}`, title: i.title })); // prettier-ignore
  writeFileSync(file, JSON.stringify({ seed, pool: items.length, rows }, null, 1));
  say(`${topic.id}: ${drawn.length} of ${items.length} near items drawn with seed ${seed}`);
}

function missed() {
  const topic = topicOf();
  const seed = seedOf();
  const drawn = readJson(join(dir, topic.id, `probe-${seed}.json`), null);
  if (!drawn) fail(`no probe with seed ${seed}: run probe first`);
  const found = Number(option(args, "found", undefined));
  const checked = drawn.rows.length;
  if (!Number.isInteger(found) || found < 0 || found > checked) fail("--found must be a count");
  const { rows } = readJson(join(HOME, topic.id, "rows.json"));
  const shown = rows.filter((r) => r.status === "shown").reduce((a, r) => a + Math.max(1, r.item_ids.length), 0); // prettier-ignore
  const block = missedOf({ seed, on: dayOf(), pool: drawn.pool, checked, found, shown, interval: wilson(found, checked) }); // prettier-ignore
  writeChecks(topic, () => ({ missed: block }));
  say(`${topic.id}: ${found} of ${checked} on topic, about ${block.estimated_missed_items} items missed`); // prettier-ignore
}

/** Rows with their whole record, in files of --size rows: packets-<seed or "all">-<n>.jsonl. */
async function packets() {
  const topic = topicOf();
  const seed = option(args, "seed", null);
  const size = Number(option(args, "size", "70"));
  if (!(Number.isInteger(size) && size > 0)) fail("--size must be a whole number above 0");
  const drawn = seed === null ? null : new Set(readJson(join(dir, topic.id, `sample-${seed}.json`)).rows.map((r) => r.id)); // prettier-ignore
  const rows = readJson(join(dir, topic.id, "rows.full.json")).rows.filter((r) => r.status === "shown" && (!drawn || drawn.has(r.id))); // prettier-ignore
  const want = new Set(rows.flatMap((r) => r.item_ids));
  const { items } = await readExport(dir, (i) => want.has(Number(i.item_id)));
  const byId = new Map(items.map((i) => [Number(i.item_id), i]));
  await readStored(new Set(items.map((i) => i.snapshot_id)));
  const bodyOf = (i) => readJson(join(dir, "stored", `${i.snapshot_id}.json`)).body;
  const all = rows.map((r) => packetOf(r, r.item_ids.map((i) => byId.get(i)).filter(Boolean), bodyOf, (i) => i[RAW].title)); // prettier-ignore
  const files = Math.ceil(all.length / size);
  for (let n = 0; n < files; n++)
    writeFileSync(join(dir, topic.id, `packets-${seed ?? "all"}-${n + 1}.jsonl`), all.slice(n * size, (n + 1) * size).map((p) => `${JSON.stringify(p)}\n`).join("")); // prettier-ignore
  say(`${topic.id}: ${all.length} rows in ${files} packet files`);
}

const commands = { candidates, packets, judge, build, labels, correct, fullread: fullRead, recheck, sample, tally, probe, missed, fetch: async () => {
  const m = await fetchExport(dir, { day: option(args, "day", "latest") });
  say(`files of ${m.build_date}`);
} }; // prettier-ignore
if (!commands[command]) fail(`command must be one of ${Object.keys(commands).join(", ")}`);
await commands[command]();
