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
//   $T fullread   --dir D --topic T --read N --wrong M --on YYYY-MM-DD [--reread F]
//                 every row was read: ends the old rounds; the next sample draws from all rows
//                 --again WHY (a sentence for the page): once more, when a rule changed the rows
//   $T addition   --dir D --topic T --before F --read N --wrong M --on YYYY-MM-DD
//                 rows were added to the checked file F, each read; then sample --added --n 120
//                 and tally --added: one check of their own; --again WHY for the chief's one second check
//   $T recheck    --dir D --topic T --seed S --why W --on YYYY-MM-DD
//                 the one second check of a failed full read, when the chief allows it: fixes the
//                 file and the seed; commit that, then sample --seed S --n 120 and tally
//                 tally --incomplete WHY records a reading whose packets lacked part of the record
//   build --extra F   also takes items the nightly files leave out for an unmatched agenda
//   $T probe      --dir D --topic T --seed S     a sample of near items the search did not pick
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
  parseCsv,
  repoMeetingName,
  repoText,
  wilson,
} from "../core/dist/index.js";
import { descriptionsOf, AGENDA_NOT_MATCHED, checkedAddition, startAddition, accuracyOf, assertNewRound, correctedAfter, startFullRead,
  startSecondCheck,
  incompleteReading, correctionsOf, pooledAccuracy, restatedRound, answerText, buildRows, checkBlock, compileSearch, contentHash, countRows, judgementProblems, judgementsFile, matchSearch, metaFile, missedOf, planJudgements, readVerdicts, rowsFile, titleKey, consentItemsOf, motionsOf, sectionsOf, votesOf } from "./lib/trackers.mjs"; // prettier-ignore
import { maskItem, fetchExport, readExport } from "./lib/trackers-export.mjs";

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

function topicOf() {
  const { topics } = readJson(join(HOME, "topics.json"));
  const topic = topics.find((t) => t.id === option(args, "topic", undefined));
  return topic ?? fail(`--topic must be one of ${topics.map((t) => t.id).join(", ")}`);
}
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
  writeFileSync(join(HOME, topic.id, "judgements.csv"), judgementsFile(judgements));
}
/**
 * The published items the search finds, and with --extra FILE those of items the nightly files still
 * leave out because their meeting's agenda is not matched (AGENDA_NOT_MATCHED): {items: [...]}, in
 * the export's own shape, each with `label`. An item the files have by now is taken from the files.
 */
const candidatesOf = async (topic) => {
  const search = compileSearch(topic.search);
  const found = await readExport(dir, (i) => matchSearch(search, i) !== null);
  const file = option(args, "extra", null);
  if (!file) return found;
  const have = new Set(found.items.map((i) => Number(i.item_id)));
  const more = readJson(file).items.filter((i) => i.topic_id === topic.id && !have.has(Number(i.item_id))); // prettier-ignore
  const bare = more.filter((i) => i.label !== AGENDA_NOT_MATCHED);
  if (bare.length) fail(`--extra items without the label: ${bare.map((i) => i.item_id).join(", ")}`); // prettier-ignore
  return { ...found, items: [...found.items, ...more.map(maskItem)] };
};

async function candidates() {
  const topic = topicOf();
  const { items, searched } = await candidatesOf(topic);
  const judgements = readJudgements(topic);
  const plan = planJudgements(topic, items, judgements);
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

/**
 * Answers: lines "n category" (keep) or "n - reason" (drop). Every packet needs one. A kept item
 * that only reports what a member of the public said takes RESIDENT_WORDS as its reason.
 */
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
            descriptions: descriptionsOf(s.body),
            motions: motionsOf(s.body),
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
  const patterns = compileSearch(topic.search).flatMap((g) => [...g.any, ...g.all]);
  const asOf = searched.build_date;
  const {
    not_names: notNames = [],
    withheld_names: withheld = [],
    government_names: names = {},
    minutes_check: minutes,
  } = readJson(join(HOME, "topics.json"));
  const { rows, lastId, hidden, described } = buildRows(topic, { mask: repoText, maskBody: repoMeetingName, names, notNames, withheld: [...withheld, ...(topic.withheld_names ?? [])], patterns, kept, judgements: all, previous: old.rows, stored: (i) => stored.get(String(i.snapshot_id)) ?? null, asOf, lastId: lastBefore }); // prettier-ignore
  writeFileSync(join(dir, topic.id, "described.json"), JSON.stringify(described, null, 1));
  if (described.length) say(`${topic.id}: ${new Set(described.map((d) => d.id)).size} rows name nothing in the title, but their description may: read described.json, then put what the record says (or null) in read_outcomes`); // prettier-ignore
  const ids = new Set(rows.map((r) => r.id));
  const lost = old.rows.filter((r) => !ids.has(r.id)).map((r) => r.id);
  if (lost.length) say(`${topic.id}: ${lost.length} earlier rows are gone, joined to another row or no longer kept: ${lost.slice(0, 20).join(", ")}`); // prettier-ignore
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
      return [...(contact ? [`${x.id}: ${contact}`] : [])];
    });
  if (problems.length)
    fail(`fix first (a drop rule, removed_rows or withheld_names):\n${problems.join("\n")}`);
  const rowsText = rowsFile(topic, asOf, rows, lastId);
  writeFileSync(join(HOME, topic.id, "rows.json"), rowsText);
  writeFileSync(join(HOME, topic.id, "meta.json"), metaFile(topic, { asOf, rows, rowsText, searched, checks, reviewed: notNames, minutes })); // prettier-ignore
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
  writeFileSync(checksFile(topic), `${JSON.stringify({ ...old, ...change(old) }, null, 2)}\n`);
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
  const change = { on: dayOf(), read: number("read"), wrong: number("wrong"), reread: reread ? readJson(reread) : [], again: option(args, "again", null), afresh: option(args, "afresh", null) }; // prettier-ignore
  writeChecks(topic, (old) => startFullRead(old, change));
  say(`${topic.id}: every row read, ${change.wrong} of ${change.read} wrong and dealt with; draw its one check`); // prettier-ignore
}

/** Rows added to the checked file, each read against its record: one check of their own follows. */
function addition() {
  const topic = topicOf();
  const before = option(args, "before", undefined);
  const now = join(HOME, topic.id, "rows.json");
  const [read, wrong] = ["read", "wrong"].map((n) => Number(option(args, n, undefined)));
  if (![read, wrong].every((n) => Number.isInteger(n) && n >= 0)) fail("--read and --wrong must be whole numbers"); // prettier-ignore
  writeChecks(topic, (old) => {
    const next = startAddition(old, { on: dayOf(), before: readJson(before).rows, after: readJson(now).rows, from: shaOfRows(before), to: shaOfRows(now), read, wrong, again: option(args, "again", null) }); // prettier-ignore
    if (!next.additions) say(`${topic.id}: no shown row changed but for a label; the check stands for the new file`);
    else say(`${topic.id}: ${next.additions.at(-1).ids.length} rows added; draw their one check: sample --added`); // prettier-ignore
    return next;
  });
}

/** The one second check of a full read: fixes the file and the seed before anything is drawn. */
function recheck() {
  const topic = topicOf();
  writeChecks(topic, (old) => {
    const seeds = [old.accuracy, ...(old.additions ?? []).map((x) => x.accuracy)].map((a) => a.seed); // prettier-ignore
    const seen = seeds.flatMap((s) => readJson(join(dir, topic.id, `sample-${s}.json`)).rows.map((r) => r.id)); // prettier-ignore
    const change = { on: dayOf(), seed: seedOf(), sha: shaOfRows(join(HOME, topic.id, "rows.json")), why: option(args, "why", ""), seen }; // prettier-ignore
    say(`${topic.id}: second check fixed: seed ${change.seed}, rows ${change.sha}`);
    return startSecondCheck(old, change);
  });
}

function sample() {
  const topic = topicOf();
  const seed = seedOf();
  const fixed = readJson(checksFile(topic), {}).confirming_seed;
  if (fixed !== undefined && fixed !== seed) fail(`the confirming seed is fixed: ${fixed}`);
  const { rows } = readJson(join(HOME, topic.id, "rows.json"));
  const known = readJson(checksFile(topic), {});
  const added = args.includes("--added") ? (known.additions?.at(-1) ?? fail("run addition first")) : null; // prettier-ignore
  if (added?.accuracy) fail("the added rows get one check, and it was made");
  assertNewRound(added ? { earlier: [known.accuracy, ...known.earlier] } : known, seed);
  const checked = new Set(known.checked_ids ?? []);
  const pool = rows.filter((r) => r.status === "shown" && (added ? added.ids.includes(r.id) : !checked.has(r.id))); // prettier-ignore
  const n = Number(option(args, "n", "60"));
  const drawn = drawSeeded(pool, { kind: "lcg1", seed, n, idOf: drawId });
  const rowsSha = createHash("sha256").update(readFileSync(join(HOME, topic.id, "rows.json"))).digest("hex"); // prettier-ignore
  const frozen = added ? undefined : known.second_check?.rows_sha256;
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
  if (args.includes("--incomplete")) {
    writeChecks(topic, (old) => incompleteReading(old, { on: dayOf(), accuracy, why: option(args, "incomplete", "") })); // prettier-ignore
    say(`${topic.id}: ${correct} of ${ids.length} right on incomplete packets: recorded, not a result`); // prettier-ignore
    return;
  }
  if (args.includes("--added")) {
    writeChecks(topic, (old) => checkedAddition(old, accuracy));
    say(`${topic.id}: added rows, ${correct} of ${ids.length} right, ${accuracy.percent}% (${accuracy.ci_low} to ${accuracy.ci_high}), ${accuracy.passed ? "passed" : "not passed: take them out again"}`); // prettier-ignore
    return;
  }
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
  const search = compileSearch(topic.search);
  const near = new RegExp(topic.probe, "i");
  const { items } = await readExport(dir, (i) => near.test(i.title) && matchSearch(search, i) === null); // prettier-ignore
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

const commands = { candidates, judge, build, correct, fullread: fullRead, recheck, addition, sample, tally, probe, missed, fetch: async () => {
  const m = await fetchExport(dir, { day: option(args, "day", "latest") });
  say(`files of ${m.build_date}`);
} }; // prettier-ignore
if (!commands[command]) fail(`command must be one of ${Object.keys(commands).join(", ")}`);
await commands[command]();
