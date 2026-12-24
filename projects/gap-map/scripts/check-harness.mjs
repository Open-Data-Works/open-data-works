#!/usr/bin/env node
// The accuracy-check harness (core/src/check-harness.ts; .claude/skills/accuracy-check/SKILL.md).
// One working folder per check, OUTSIDE the repository (it holds page and item text, which stays
// out of git); only the benchmark JSON (ids and verdicts) is written into the repo.
//
//   draw    --dir D --type websites|essentials|agenda_items --seed S --n N
//           [--category C] [--platform legistar] [--exclude FILE] [--api URL] [--secret-file P]
//           [--include-checked]   (websites, essentials and agenda items leave out every row a
//           committed benchmark lists; this keeps them, to draw an earlier sample again)
//   draw    --dir D --type meeting_sources|meetings --since 2026-12-21T08:00:00Z --seed S
//           --strata agendacenter=36,civicclerk=28 [--exclude FILE]
//             (sources first loaded since then, or their meetings; so many rows per platform)
//           [--print-sql | --d1-rows FILE]   (while the route is not deployed: print the draw's own
//             SQL, run it through the D1 connector, hand back its rows; their seeded order is checked; a platform with
//             fewer rows than asked is refused unless --frame-complete names it)
//   draw    --dir D --type rows --rows FILE --seed S --n N [--key lcg1|lcg2|knuth] [--id-field id]
//             (a finding's sample: FILE is its sample SQL's result, a JSON array of objects)
//   draw    --dir D --type packet_minutes --seed S --n 60 [--controls 12]
//             (minutes found inside a later packet; controls are further finds claimed for a wrong date, to test the readers)
//   fetch   --dir D [--min-delay-ms 3000] [--retry] [--stops DIR]   (check-fetch.mjs etiquette; resumable;
//             --retry asks again for no answer, 5xx, and a host stopped more than a day ago)
//   triage  --dir D [--as-parsed]            (certain verdicts; packets.jsonl for the readers;
//                                             --as-parsed: judge this branch's parse, pre-deploy)
//   third   --dir D --a A.json --b B.json [--on-fail]   (third-packets.jsonl)
//   tally   --dir D --a A.json --b B.json [--third T.json]
//           [--benchmark OUT.json --checked-on YYYY-MM-DD --scope TEXT --source PATH
//            [--sample NAME] [--id-name location_id] [--reader-note TEXT]]
//
// Reader files: a JSON array of {n, verdict: correct|wrong|uncertain|unreadable, kind?}, one
// per packet. Readers see packets.jsonl only: never the triage, never each other's answers.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { adminClient, option } from "./lib/admin.mjs";
import { refusingSites } from "./lib/refusing-sites.mjs";
import { createPoliteFetcher, extensionOf } from "./lib/polite-fetch.mjs";
import { clientRefusals } from "./lib/platform-refusal.mjs";
import { serviceOf, stopList } from "./lib/stop-list.mjs";
import {
  CHECK_TYPES,
  DEFAULT_CONTROLS,
  asParsedRow,
  MAX_CHECK_SAMPLE,
  SEED_KEYS,
  benchmarkOf,
  checkedIdFieldOf,
  checkedIdOf,
  checkedIds,
  combineVerdicts,
  checkSampleProblems,
  checkSampleSql,
  drawSeeded,
  evidencePacket,
  evidenceUrlsOf,
  findingSampleOf,
  isMeetingCheckType,
  packetMinutesPacket,
  packetPagesOf,
  parseReaderAnswers,
  readerPacket,
  tallyCheck,
  tallyControls,
  thirdReadingNeeded,
  triageEvidence,
  triagePacketMinutes,
  triageRow,
  CHECK_TYPE_SPECS,
  seedKeyText,
  withControls,
} from "../core/dist/index.js";
import { pdfPageOneText, pdfPagesText } from "../core/dist/pdf-text.js";

/** Sites a fetch reads side by side. */
const FETCH_SITES = 8;
/** Agenda packets are large; the finder reads up to this size too. */
const MAX_PACKET_BYTES = 100_000_000;

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
const cmd = args[0];
const fail = (msg) => {
  process.stderr.write(`${msg}\n`);
  process.exit(2);
};
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const writeJson = (p, v) => writeFileSync(p, `${JSON.stringify(v, null, 1)}\n`);

/** The working folder: required, created, and never inside the repository. */
function workDir() {
  const d = option(args, "dir", undefined);
  if (!d) fail("--dir DIR is required (a folder outside the repository)");
  const abs = resolve(d);
  const inside = (p) => {
    const rel = relative(realpathSync(REPO), p);
    return !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  };
  const refuse = () =>
    fail(`--dir ${d} is inside the repository; sheets with page text stay out of git`);
  // Checked before the folder is made (nothing is created in the repo) and after (symlinks).
  if (inside(abs)) refuse();
  mkdirSync(abs, { recursive: true });
  if (inside(realpathSync(abs))) refuse();
  return abs;
}

function intArg(name, { required = true } = {}) {
  const v = option(args, name, undefined);
  if (v === undefined) {
    if (required) fail(`--${name} is required`);
    return undefined;
  }
  if (!/^\d+$/.test(v)) fail(`--${name} must be a positive integer`);
  return Number(v);
}

function sample(dir) {
  const p = join(dir, "sample.json");
  if (!existsSync(p)) fail(`${p} not found: run draw first`);
  return readJson(p);
}

function excludeSet() {
  const f = option(args, "exclude", undefined);
  if (!f) return new Set();
  const text = readFileSync(f, "utf8").trim();
  const ids = text.startsWith("[") ? JSON.parse(text) : text.split(/\s+/);
  return new Set(ids.map(Number).filter((x) => Number.isInteger(x)));
}

/** Every committed benchmark: their rows are the ids earlier checks drew. */
function committedBenchmarks() {
  const d = join(REPO, "docs/benchmarks");
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(join(d, f)));
}

/** `--strata a=3,b=2` → [["a", 3], ["b", 2]]. */
function strataArg() {
  const v = option(args, "strata", undefined);
  if (!v) fail("--strata PLATFORM=N[,PLATFORM=N] is required for the meetings types");
  const out = v.split(",").map((x) => {
    const m = /^([a-z]+)=([1-9]\d*)$/.exec(x.trim());
    if (!m) fail(`--strata: ${x} is not PLATFORM=N`);
    return [m[1], Number(m[2])];
  });
  if (new Set(out.map(([p]) => p)).size !== out.length) fail("--strata names a platform twice");
  return out;
}

/** The meetings types: one draw per platform, pooled; each stratum is cut in key order. */
async function drawMeetings(dir, type, seed) {
  const since = option(args, "since", undefined);
  const strata = strataArg();
  const exclude = excludeSet();
  const queries = strata.map(([platform, n]) => ({
    type,
    seed,
    n: Math.min(MAX_CHECK_SAMPLE, n + exclude.size),
    platform,
    since,
  }));
  for (const q of queries) {
    const problems = checkSampleProblems(q);
    if (problems.length) fail(`${q.platform}: ${problems.join("; ")}`);
  }
  // Handed-in rows cannot show whether a short stratum is the whole frame or a cut paste.
  const complete = new Set((option(args, "frame-complete", "") ?? "").split(",").filter(Boolean));
  if (args.includes("--print-sql")) {
    for (const q of queries) process.stdout.write(`${JSON.stringify(checkSampleSql(q))}\n`);
    return;
  }
  const file = option(args, "d1-rows", undefined);
  const given = file ? readJson(file) : null;
  if (given && !Array.isArray(given)) fail("--d1-rows must hold a JSON array of rows");
  const call = given ? null : adminClient(args);
  const rows = [];
  const drawn = {};
  let exhausted = false;
  for (const [i, [platform, n]] of strata.entries()) {
    const q = queries[i];
    let got;
    if (given) {
      got = given.filter((r) => r.platform === platform);
      const { key } = CHECK_TYPE_SPECS[type];
      const ordered = drawSeeded(got, {
        kind: key,
        seed,
        n: got.length || 1,
        idOf: (r) => r.row_id,
      });
      if (ordered.some((r, k) => r.row_id !== got[k].row_id))
        fail(`--d1-rows: the ${platform} rows are not in the seed's order: not this draw`);
    } else {
      const qs = new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]));
      got = (await call("GET", `/admin/check-sample?${qs}`)).rows;
    }
    const kept = got.filter((r) => !exclude.has(Number(r.row_id))).slice(0, n);
    if (kept.length < n) {
      if (got.length === q.n) fail(`${platform}: only ${kept.length} rows left after --exclude`);
      if (given && !complete.has(platform))
        fail(
          `--d1-rows: ${got.length} ${platform} rows for the ${q.n} asked. Rows are missing, or the frame is that small: count it, then pass --frame-complete ${platform}`,
        );
      exhausted = true;
      process.stdout.write(`${platform}: the frame holds ${kept.length} of the ${n} asked\n`);
    }
    drawn[platform] = kept.length;
    rows.push(...kept);
  }
  const spec = CHECK_TYPE_SPECS[type];
  writeJson(join(dir, "sample.json"), {
    type,
    seed,
    n: rows.length,
    since,
    strata: drawn,
    ...(exhausted ? { exhausted_strata: true } : {}),
    ...(exclude.size ? { excluded_ids: [...exclude].sort((x, y) => x - y) } : {}),
    key: seedKeyText(spec.key, spec.keyId, seed),
    frame: spec.frame,
    drawn_at: new Date().toISOString(),
    rows: rows.map((r, i) => ({ ...r, n: i + 1 })),
  });
  process.stdout.write(`drew ${rows.length} rows (${type}, seed ${seed}) into ${dir}\n`);
}

async function draw() {
  const dir = workDir();
  const type = option(args, "type", undefined);
  const seed = intArg("seed");
  if (isMeetingCheckType(type)) return drawMeetings(dir, type, seed);
  const n = intArg("n");
  if (n < 1 || (type !== "rows" && n > MAX_CHECK_SAMPLE))
    fail(`--n must be from 1 to ${MAX_CHECK_SAMPLE}`);
  const exclude = excludeSet();
  let out;
  if (type === "rows") {
    const file = option(args, "rows", undefined);
    if (!file) fail("--rows FILE is required for --type rows");
    const key = option(args, "key", "lcg1");
    if (!SEED_KEYS.includes(key)) fail(`--key must be one of ${SEED_KEYS.join(", ")}`);
    const idField = option(args, "id-field", "id");
    const all = readJson(file);
    if (!Array.isArray(all)) fail("--rows must hold a JSON array");
    const idOf = (r) => {
      const v = Number(r?.[idField]);
      if (!Number.isInteger(v) || v < 0) fail(`row without an integer ${idField}`);
      return v;
    };
    const rows = drawSeeded(all, { kind: key, seed, n, idOf, exclude }).map((r) => ({
      ...r,
      row_id: idOf(r),
    }));
    out = {
      type,
      seed,
      n,
      ...(rows.length < n ? { exhausted: true } : {}),
      key,
      frame: `rows of ${file}`,
      drawn_at: new Date().toISOString(),
      rows,
    };
  } else {
    if (!CHECK_TYPES.includes(type))
      fail(`--type must be one of ${[...CHECK_TYPES, "rows"].join(", ")}`);
    const call = adminClient(args);
    // Rows an earlier check judged are left out: they were corrected, and rules were tuned on them.
    const checked = args.includes("--include-checked")
      ? new Set()
      : checkedIds(type, committedBenchmarks());
    const controls =
      type === "packet_minutes" ? (intArg("controls", { required: false }) ?? DEFAULT_CONTROLS) : 0;
    const wanted = n + controls;
    const asked = Math.min(MAX_CHECK_SAMPLE, wanted + exclude.size + checked.size);
    const qs = new URLSearchParams({ type, seed: String(seed), n: String(asked) });
    for (const k of ["category", "platform"]) {
      const v = option(args, k, undefined);
      if (v !== undefined) qs.set(k, v);
    }
    const res = await call("GET", `/admin/check-sample?${qs}`);
    const rows = [];
    const met = [];
    for (const r of res.rows) {
      if (rows.length === wanted) break;
      if (exclude.has(Number(r.row_id))) continue;
      if (checked.has(checkedIdOf(type, r))) met.push(Number(r.row_id));
      else rows.push(r);
    }
    if (rows.length < wanted && res.rows.length === asked)
      fail(
        `only ${rows.length} rows left within ${MAX_CHECK_SAMPLE} after leaving out earlier checks' and --exclude ids; ask for fewer`,
      );
    for (const id of met) exclude.add(id);
    if (met.length)
      process.stdout.write(`left out ${met.length} rows earlier checks judged (docs/benchmarks)\n`);
    out = {
      ...res,
      n,
      rows: controls ? withControls(rows, n, seed) : rows,
      ...(rows.length < n ? { exhausted: true } : {}),
    };
  }
  // The packet number is ours: a source column named n is kept as source_n.
  out.rows = out.rows.map(({ n: sourceN, ...r }, i) => ({
    ...r,
    ...(sourceN === undefined ? {} : { source_n: sourceN }),
    n: i + 1,
  }));
  // The ids left out, so the method text's "leaving out" can be followed.
  if (exclude.size) out.excluded_ids = [...exclude].sort((x, y) => x - y);
  writeJson(join(dir, "sample.json"), out);
  process.stdout.write(`drew ${out.rows.length} rows (${type}, seed ${seed}) into ${dir}\n`);
}

async function fetchAll() {
  const dir = workDir();
  const s = sample(dir);
  const minDelay = intArg("min-delay-ms", { required: false }) ?? 0;
  const pages = join(dir, "pages");
  mkdirSync(pages, { recursive: true });
  const fp = join(dir, "fetch.json");
  const done = existsSync(fp) ? readJson(fp) : [];
  // --retry: ask again for answers that can pass (no answer, a server error, a host that refused over a day ago). A robots
  // block, a wall (any status) or a 404 is an answer: never retried.
  const retry = args.includes("--retry");
  const passing = (o) => o === "no_answer" || o === "host_stopped" || /^http_(429|5\d\d)$/.test(o);
  const byUrl = new Map(done.filter((f) => !(retry && passing(f.outcome))).map((f) => [f.url, f]));
  // New files take a number past every one used before (fetch.json and pages/): a retried URL's
  // old entry leaves fetch.json, but its file stays.
  const used = [...done.map((f) => f.file), ...readdirSync(pages).map((f) => `pages/${f}`)]
    .map((f) => /^pages\/(\d+)\./.exec(f ?? "")?.[1])
    .filter((x) => x !== undefined)
    .map(Number);
  let next = used.length ? Math.max(...used) + 1 : 0;
  const urls = [...new Set(s.rows.flatMap((r) => evidenceUrlsOf(s.type, r).map((e) => e.url)))];
  // A host that refuses once is not asked again for a day; its rows are "not judged".
  const stopsDir = option(args, "stops", undefined);
  const refusals = stopList(stopsDir);
  const { politeFetch } = createPoliteFetcher({
    minDelayMs: minDelay,
    stopOnRefusal: true,
    ...(s.type === "packet_minutes" ? { maxBytes: MAX_PACKET_BYTES } : {}),
    serviceOf,
    stopList: refusals,
    refusedBefore: await refusingSites(args, {
      governmentIds: s.rows.flatMap((r) => (r.government_id ? [r.government_id] : [])),
      urls,
    }),
    shared: clientRefusals(args),
  });
  const readOne = async (url) => {
    const got = await politeFetch(url);
    const entry = { url, outcome: got.outcome };
    if (got.body) {
      entry.file = `pages/${next++}.${extensionOf(got.contentType, got.finalUrl)}`;
      entry.finalUrl = got.finalUrl;
      entry.contentType = got.contentType;
      entry.fetchedAt = got.fetchedAt;
      writeFileSync(join(dir, entry.file), got.body);
    }
    byUrl.set(url, entry);
    writeJson(fp, [...byUrl.values()]);
    process.stdout.write(`${entry.outcome}\t${url}\n`);
  };
  // One request at a time per site, a vendor's tenants together (x.api.civicclerk.com and
  // y.api.civicclerk.com are one site); up to FETCH_SITES sites side by side.
  const bySite = new Map();
  for (const url of urls.filter((u) => !byUrl.has(u))) {
    const site = new URL(url).hostname.toLowerCase().split(".").slice(-2).join(".");
    bySite.set(site, [...(bySite.get(site) ?? []), url]);
  }
  const queue = [...bySite.values()];
  await Promise.all(
    Array.from({ length: FETCH_SITES }, async () => {
      for (let list = queue.shift(); list; list = queue.shift())
        for (const url of list) await readOne(url);
    }),
  );
  writeJson(fp, [...byUrl.values()]);
  process.stderr.write(refusals.summary());
}

/** A fetched answer with its body, and a PDF's page-1 text for the meetings types. */
async function evidenceOf(dir, e, f) {
  if (!f.file) return { ...e, ...f };
  const bytes = readFileSync(join(dir, f.file));
  if (!bytes.subarray(0, 1024).toString("latin1").includes("%PDF-"))
    return { ...e, ...f, body: bytes.toString("utf8") };
  const pdfText = await pdfPageOneText(bytes).then(
    (p) => p.text,
    () => "",
  );
  return { ...e, ...f, pdfText };
}

/** The pages of a saved packet, for triagePacketMinutes. */
async function packetRead(file, pages) {
  const bytes = readFileSync(file);
  if (!bytes.subarray(0, 1024).includes("%PDF-")) return { pdf: false };
  return pdfPagesText(bytes, pages).then(
    (r) => ({ pdf: true, ...r }),
    () => null,
  );
}

/** Controls test the readers; they are no part of the sample. */
const controlsOf = (s) => new Set(s.rows.filter((r) => r.control).map((r) => r.n));

async function triage() {
  const dir = workDir();
  const asParsed = args.includes("--as-parsed");
  const s = sample(dir);
  const fp = join(dir, "fetch.json");
  const fetched = new Map((existsSync(fp) ? readJson(fp) : []).map((f) => [f.url, f]));
  const out = [];
  const packets = [];
  for (const row of s.rows) {
    if (isMeetingCheckType(s.type)) {
      const evidence = [];
      for (const e of evidenceUrlsOf(s.type, row)) {
        const f = fetched.get(e.url);
        if (!f) fail(`row ${row.n}: ${e.url} not fetched yet; run fetch first`);
        evidence.push(await evidenceOf(dir, e, f));
      }
      const t = triageEvidence(s.type, row, evidence);
      out.push({ n: row.n, row_id: row.row_id, triage: t });
      if (!t.decided) packets.push(evidencePacket(s.type, row.n, row, evidence));
      continue;
    }
    const url = evidenceUrlsOf(s.type, row)[0]?.url ?? null;
    if (s.type === "packet_minutes") {
      const f = fetched.get(url);
      if (!f) fail(`row ${row.n}: ${url} not fetched yet; run fetch first`);
      const read = f.file ? await packetRead(join(dir, f.file), packetPagesOf(row)) : null;
      const t = triagePacketMinutes(row, f, read);
      if (!t.decided) packets.push(packetMinutesPacket(row.n, row, read.texts));
      out.push({ n: row.n, row_id: row.row_id, triage: t });
      continue;
    }
    const f = url ? fetched.get(url) : undefined;
    if (url && !f) fail(`row ${row.n}: ${url} not fetched yet; run fetch first`);
    const got = f
      ? { ...f, ...(f.file ? { body: readFileSync(join(dir, f.file), "utf8") } : {}) }
      : null;
    // --as-parsed (agenda items): judge this branch's parse of the live answer, not the stored
    // row, to check a parser change before deploy (core asParsedRow).
    const judged =
      asParsed && s.type === "agenda_items" && got?.body ? asParsedRow(row, got.body) : row;
    const t = triageRow(s.type, judged, got);
    out.push({
      n: row.n,
      row_id: row.row_id,
      triage: t,
      ...(asParsed && s.type === "agenda_items" ? { as_parsed: judged.as_parsed === true } : {}),
    });
    if (!t.decided) packets.push(readerPacket(s.type, row.n, judged, got));
  }
  writeJson(join(dir, "triage.json"), out);
  writeFileSync(
    join(dir, "packets.jsonl"),
    packets.map((p) => JSON.stringify(p)).join("\n") + "\n",
  );
  writeJson(
    join(dir, "answers-template.json"),
    packets.map((p) => ({ n: p.n, verdict: "", kind: "" })),
  );
  const decided = out.filter((x) => x.triage.decided);
  const byRule = {};
  for (const x of decided) byRule[x.triage.rule] = (byRule[x.triage.rule] ?? 0) + 1;
  process.stdout.write(
    `${out.length} rows: ${decided.length} settled by rule ${JSON.stringify(byRule)}, ` +
      `${packets.length} for the readers (packets.jsonl)\n`,
  );
}

function readers(dir) {
  const t = readJson(join(dir, "triage.json"));
  const expected = t.filter((x) => !x.triage.decided).map((x) => x.n);
  const a = option(args, "a", undefined);
  const b = option(args, "b", undefined);
  if (!a || !b) fail("--a and --b (the two readers' answers) are required");
  return {
    t,
    expected,
    A: parseReaderAnswers(readJson(a), expected),
    B: parseReaderAnswers(readJson(b), expected),
  };
}

function third() {
  const dir = workDir();
  const { A, B } = readers(dir);
  const isControl = controlsOf(sample(dir));
  const need = thirdReadingNeeded(A, B, { onFail: args.includes("--on-fail") }).filter(
    (n) => !isControl.has(n),
  );
  const packets = readFileSync(join(dir, "packets.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((p) => need.includes(p.n));
  writeJson(join(dir, "third-needed.json"), need);
  writeFileSync(
    join(dir, "third-packets.jsonl"),
    packets.map((p) => JSON.stringify(p)).join("\n") + "\n",
  );
  process.stdout.write(`${need.length} rows need a third reading (third-packets.jsonl)\n`);
}

function tally() {
  const dir = workDir();
  const s = sample(dir);
  const { t, expected, A, B } = readers(dir);
  const tf = option(args, "third", undefined);
  const thirdJson = tf ? readJson(tf) : [];
  const T = parseReaderAnswers(
    thirdJson,
    Array.isArray(thirdJson) ? thirdJson.map((x) => x?.n) : [],
  );
  const stray = T.filter((x) => !expected.includes(x.n)).map((x) => x.n);
  if (stray.length) fail(`third reading of rows the readers did not read: ${stray.join(", ")}`);
  // Every row `third` asked for (third-needed.json, with --on-fail too) needs its third reading.
  const neededFile = join(dir, "third-needed.json");
  const needed = existsSync(neededFile) ? readJson(neededFile) : [];
  const unread = needed.filter((n) => !T.some((x) => x.n === n));
  if (unread.length) fail(`third reading missing for rows: ${unread.join(", ")}`);
  const isControl = controlsOf(s);
  const own = (list) => list.filter((x) => !isControl.has(x.n));
  const controls = tallyControls(isControl, A, B);
  const verdicts = combineVerdicts({ rows: own(t), readerA: A, readerB: B, third: own(T) });
  // A pre-deploy check (triage --as-parsed) judged this branch's parse, not the stored data: it
  // is no benchmark, and its shadow calls compare the parser with itself, so they do not count.
  const asParsed = t.some((x) => x.as_parsed !== undefined);
  const shadows = asParsed
    ? []
    : t.filter((x) => x.triage.shadow).map((x) => ({ n: x.n, shadow: x.triage.shadow }));
  const result = tallyCheck(verdicts, { a: own(A), b: own(B), thirdCount: own(T).length }, shadows);
  writeJson(join(dir, "tally.json"), {
    ...result,
    ...(isControl.size ? { controls } : {}),
    verdicts,
  });
  if (isControl.size)
    process.stdout.write(
      `controls: reader a caught ${controls.caught[0]} of ${controls.of}, reader b ${controls.caught[1]}` +
        controls.missed.map((m) => `; MISSED by ${m.reader}: row ${m.n}`).join("") +
        "\n",
    );
  if (s.type === "rows")
    writeJson(join(dir, "finding-sample.json"), { seed: s.seed, ...findingSampleOf(result) });
  const out = option(args, "benchmark", undefined);
  if (asParsed) {
    const stored = t.filter((x) => x.as_parsed === false).length;
    process.stdout.write(
      `pre-deploy check (--as-parsed): not a benchmark; shadow calls not counted; ${stored} rows the parse did not list were judged as stored\n`,
    );
    if (out) fail("--benchmark: an --as-parsed check measures the branch, not published data");
  }
  if (out) {
    if (s.type === "rows")
      fail("--benchmark is for the routed check types; a finding takes finding-sample.json");
    if (s.type === "packet_minutes") {
      if (controls.missed.length)
        fail("--benchmark: a reader called a control correct; give the sheets to two new readers");
      if (Math.min(...controls.caught) === 0)
        fail("--benchmark: a reader caught no control, so nothing shows they read; draw again");
    }
    const need = (k) => option(args, k, undefined) ?? fail(`--${k} is required with --benchmark`);
    const idName = option(args, "id-name", checkedIdFieldOf(s.type));
    const b = benchmarkOf({
      type: s.type,
      seed: s.seed,
      checkedOn: need("checked-on"),
      scope: need("scope"),
      source: need("source"),
      ...(option(args, "sample", undefined) ? { sample: option(args, "sample", undefined) } : {}),
      ...(s.category ? { category: s.category } : {}),
      tally: result,
      verdicts,
      idName,
      rowIds: verdicts.map((v) => s.rows.find((r) => r.n === v.n)?.[idName] ?? v.row_id),
      ...(s.excluded_ids?.length ? { excluded: s.excluded_ids.length } : {}),
      ...(s.exhausted ? { exhausted: true } : {}),
      ...(option(args, "reader-note", undefined)
        ? { readerNote: option(args, "reader-note", undefined) }
        : {}),
      ...(s.since ? { since: s.since } : {}),
      ...(s.strata ? { strata: s.strata } : {}),
      ...(isControl.size ? { controls } : {}),
    });
    writeJson(out, b);
    process.stdout.write(`benchmark written to ${out}\n`);
  }
  const w = result.wilson ? `${result.wilson.low}-${result.wilson.high}` : "n/a";
  process.stdout.write(
    `${result.correct}/${result.judged} correct (${result.pct ?? "n/a"}%, Wilson ${w}); ` +
      `drawn ${result.drawn}; reader rows ${result.runCard.reader_rows} of ${result.runCard.rows}\n`,
  );
  for (const [rule, x] of Object.entries(result.shadow))
    process.stdout.write(
      `shadow ${rule}: agreed ${x.agreed} of ${x.called}` +
        (x.disagreed.length ? ` (disagreed on rows ${x.disagreed.join(", ")})` : "") +
        "\n",
    );
}

const commands = { draw, fetch: fetchAll, triage, third, tally };
if (!commands[cmd])
  fail(`usage: check-harness.mjs ${Object.keys(commands).join("|")} --dir DIR ...`);
await commands[cmd]();
