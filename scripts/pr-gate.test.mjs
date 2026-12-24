// Run: node --test scripts/
// Every sample is built at runtime so this file itself never trips the gate or a secret scanner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addedLines,
  hasCloudflareId,
  isAllowedEmail,
  nameCandidates,
  scanAdded,
} from "./pr-gate.mjs";
import { reviewedKeys, topicNameKey, topicWaiver, TOPICS_FILE } from "./pr-gate-topics.mjs";
import { ESSENTIALS_FILE, essentialsWaiver, reviewedTexts } from "./pr-gate-essentials.mjs";
import { reviewedPlaces, turnoutWaiver, TURNOUT_FILE } from "./pr-gate-turnout.mjs";

// A stand-in for core's screenTitle: flags a title naming "Gerald Voss". // pr-gate: allow synthetic
const screen = (s) => ({ flagged: /Gerald Voss/.test(s) });
const scan = (file, text) => scanAdded([{ file, line: 1, text }], screen);
const rules = (file, text) => scan(file, text).map((f) => f.rule);

test("parses added lines with file and line numbers, ignores deletions and deleted files", () => {
  const diff = [
    "diff --git a/a.ts b/a.ts",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -3,1 +3,2 @@",
    "-old",
    "+new one",
    "+new two",
    "diff --git a/gone.ts b/gone.ts",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1,1 +0,0 @@",
    "-removed",
  ].join("\n");
  assert.deepEqual(addedLines(diff), [
    { file: "a.ts", line: 3, text: "new one" },
    { file: "a.ts", line: 4, text: "new two" },
  ]);
});

test("secrets: tokens and keys are found, placeholders and env reads are not", () => {
  const gh = "ghp_" + "a1B2".repeat(10);
  const aws = "AKIA" + "ABCDEFGHIJKLMNOP";
  assert.deepEqual(rules("x.ts", `const t = "${gh}";`), ["secret"]);
  assert.deepEqual(rules("x.ts", `key ${aws}`), ["secret"]);
  assert.deepEqual(rules("x.pem", "-----BEGIN " + "PRIVATE KEY-----"), ["secret"]);
  assert.deepEqual(rules("x.toml", 'API_TOKEN = "' + "Zz9_".repeat(8) + '"'), ["secret"]);
  assert.deepEqual(rules("x.toml", 'API_TOKEN = "MCP_TOKEN_PLACEHOLDER_VALUE_HERE_X"'), []);
  assert.deepEqual(rules("x.ts", "const t = process.env.CF_API_TOKEN_VALUE_FOR_DEPLOY;"), []);
  assert.deepEqual(rules("ci.yml", "CF_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}"), []);
});

test("cloudflare ids: 32-hex flagged; placeholders, longer hashes and plain numbers are not", () => {
  const id = "0123456789abcdef".repeat(2);
  assert.deepEqual(rules("wrangler.toml", `database_id = "${id}"`), ["cf_id"]);
  assert.deepEqual(rules("wrangler.toml", 'database_id = "D1_ID_RESOLVED_IN_CI"'), []);
  assert.deepEqual(rules("wrangler.toml", 'id = "MCP_OAUTH_KV_ID_PLACEHOLDER"'), []);
  assert.equal(hasCloudflareId(id + id), false, "a 64-hex hash is not an id");
  assert.equal(hasCloudflareId(`https://host/stream/${id}.pdf`), false, "a URL blob name");
  assert.equal(hasCloudflareId(`md5: ${id}`), false, "a labelled hash");
  assert.equal(hasCloudflareId("1".repeat(32)), false);
  assert.equal(hasCloudflareId("a".repeat(32)), false, "needs a digit too");
});

test("emails: only project aliases, example.* and placeholders pass", () => {
  assert.equal(isAllowedEmail("contact@opendataworks.org"), true);
  assert.equal(isAllowedEmail("exports@mail.opendataworks.org"), true);
  assert.equal(isAllowedEmail("jane.doe@example.net"), true);
  assert.equal(isAllowedEmail("a@b.test"), true);
  assert.equal(isAllowedEmail("name.removed@oakvillecity.gov"), true);
  assert.equal(isAllowedEmail("reports@opendataworks.org"), false); // pr-gate: allow synthetic
  assert.equal(isAllowedEmail("contact@mail.opendataworks.org"), false); // pr-gate: allow synthetic
  assert.equal(isAllowedEmail("jane@gmail.com"), false); // pr-gate: allow synthetic
  assert.equal(isAllowedEmail("clerk@oakvillecity.gov"), false); // pr-gate: allow synthetic
  assert.equal(isAllowedEmail("x@notexample.com"), false); // pr-gate: allow synthetic
  assert.deepEqual(rules("a.ts", "send to jane@gmail.com now"), ["email"]); // pr-gate: allow synthetic
  assert.deepEqual(rules("a.ts", "send to contact@opendataworks.org now"), []);
  assert.deepEqual(rules("a.md", "npm i @types/node"), []);
});

test("names: only in test, fixture and data files, and only in quoted strings or cells", () => {
  const line = 'const t = "Appeal of Gerald Voss";'; // pr-gate: allow synthetic
  assert.deepEqual(rules("core/src/__tests__/a.test.ts", line), ["name"]);
  assert.deepEqual(
    rules("core/src/__tests__/fixtures/a.json", '{"title": "Appeal of Gerald Voss"}'), // pr-gate: allow synthetic
    ["name"],
  );
  assert.deepEqual(rules("data/rows.csv", "1,Appeal of Gerald Voss,2026"), ["name"]); // pr-gate: allow synthetic
  assert.deepEqual(rules("core/src/a.ts", line), [], "source files are not fixtures");
  assert.deepEqual(rules("core/src/__tests__/a.test.ts", 'it("approves the minutes", () => {'), []);
  assert.deepEqual(nameCandidates("const x = a + b;"), []);
  assert.deepEqual(nameCandidates('x("one"); y("two words here")'), ["two words here"]);
});

test("no quote before a name hides it: short and empty strings, apostrophes, escapes", () => {
  const n = "Appeal of Gerald Voss"; // pr-gate: allow synthetic
  for (const line of [
    `{"1": "${n}"}`,
    `{ id: "a", key: "", title: "${n}" },`,
    `["x", 'y', '${n}']`,
    `it's '${n}'`,
    `"it's", "${n}"`,
    `'say "${n}" now'`,
    `x = "a \\"b\\" c"; y = "${n}";`,
    "f('a', `" + n + "`)",
  ])
    assert.deepEqual(rules("core/src/__tests__/a.test.ts", line), ["name"], line);
  assert.deepEqual(rules("data/a.sql", `INSERT INTO t VALUES (1, 'O''Hare', '${n}');`), ["name"]);
  assert.ok(
    nameCandidates("VALUES ('The O''Hare lease')", "a.sql").includes("The O\u2019Hare lease"),
  );
});

test("a CSV row is read cell by cell, whatever else the row holds", () => {
  const n = "Appeal of Gerald Voss"; // pr-gate: allow synthetic
  for (const row of [
    `1,${n},https://example.com/a?b=1`,
    `1,no:2;yes:3,${n}`,
    `1,"a ""b"" c",${n}`,
    `1,"The ""big"" plan, ${n}"`,
    `${n},1\r`,
  ])
    assert.deepEqual(rules("data/rows.csv", row), ["name"], row);
  assert.deepEqual(rules("data/rows.tsv", `1\ta;b\t${n}`), ["name"]);
  assert.ok(nameCandidates('1,"The ""big"" plan, now"', "a.csv").includes('The "big" plan, now'));
  assert.deepEqual(nameCandidates('1,,x,"",three', "a.csv"), []);
});

test("the allow marker skips one line, and lockfiles are not read", () => {
  const line = `const t = "Appeal of Gerald Voss"; // pr-gate: allow synthetic`;
  assert.deepEqual(rules("core/src/__tests__/a.test.ts", line), []);
  const id = "0123456789abcdef".repeat(2);
  assert.deepEqual(rules("pnpm-lock.yaml", `integrity ${id}`), []);
});

test("findings carry rule, file and line but never the matched text", () => {
  const gh = "ghp_" + "a1B2".repeat(10);
  const [f] = scanAdded([{ file: "x.ts", line: 7, text: gh }], screen);
  assert.deepEqual(f, { rule: "secret", file: "x.ts", line: 7 });
  assert.equal(JSON.stringify(f).includes(gh), false);
});

test("review fixes: unquoted ids, Cloudflare URLs, hash words, diff header spoofing", () => {
  const id = "0123456789abcdef".repeat(2);
  assert.equal(hasCloudflareId(`CLOUDFLARE_ACCOUNT_ID=${id}`), true);
  assert.equal(hasCloudflareId(`https://dash.cloudflare.com/${id}/workers`), true);
  assert.equal(hasCloudflareId(`https://${id}.r2.cloudflarestorage.com`), true);
  assert.equal(hasCloudflareId(`{"sha256":"${"0".repeat(64)}","account_id":"${id}"}`), true);
  assert.equal(hasCloudflareId(`database_id = "${id}" # not a hash`), true);
  assert.equal(hasCloudflareId(`"md5": "${id}"`), false);
  // A content line "++ x.png" shows in the diff as "+++ x.png" and must not switch files.
  const diff = [
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -0,0 +1,2 @@",
    "+++ x.png",
    `+database_id = "${id}"`,
  ].join("\n");
  assert.deepEqual(
    addedLines(diff).map((l) => l.file),
    ["a.ts", "a.ts"],
  );
});

test("review fixes: the marker never excuses a secret or id; csv; lookalikes", () => {
  const id = "0123456789abcdef".repeat(2);
  assert.deepEqual(rules("w.toml", `database_id = "${id}" # pr-gate: allow`), ["cf_id"]);
  assert.deepEqual(
    rules("a/__tests__/a.test.ts", `password = "${"Zz9_".repeat(8)}" // pr-gate: allow`),
    ["secret"],
  );
  assert.deepEqual(rules("data/r.csv", '1,"Smith, Ann",Appeal of Gerald Voss,2026'), ["name"]); // pr-gate: allow synthetic
  assert.deepEqual(rules("x.ts", `const apiToken = "${"Zz9_".repeat(8)}";`), ["secret"]);
  assert.deepEqual(
    rules("x.ts", 'export const SESSION_TOKEN_COOKIE = "odw_session_token_cookie";'),
    [],
  );
  assert.deepEqual(rules("a.md", "![logo](logo@2x.png) and git@github.com:org/repo"), []);
});

// ── the generated topic file (pr-gate-topics.mjs) ───────────────────────────────────────────
const TITLE = "Plan for Gerald Voss Center"; // pr-gate: allow synthetic
const NAME = "Gerald Voss"; // pr-gate: allow synthetic
const maskScreen = (s) => ({ flagged: s.includes(NAME), masked: s.replaceAll(NAME, "[name withheld]") }); // prettier-ignore
const HEAD = '{"id":"tax-incentives","data_sha256":"x","rows":[';
const contact = (s) => (/@|\d{3}-\d{3}-\d{4}|\d+ \w+ Lane/.test(s) ? "a contact detail" : null);
function topicScan(title, { identical = true, topic = "tax-incentives", file = TOPICS_FILE } = {}) {
  const row = `{"id":"ti-1","title":"${title}"}`;
  const reviewed = reviewedKeys({ entries: [{ key: topicNameKey(topic, NAME), topic, kind: "place" }] }); // prettier-ignore
  const waives = topicWaiver({ content: `${HEAD}\n${row}\n]}`, identical, reviewed, contact });
  return scanAdded([{ file, line: 2, text: row }], maskScreen, { contact, waives }).map((f) => f.rule); // prettier-ignore
}

test("topic file: a reviewed name passes, for its own topic and that file only", () => {
  assert.deepEqual(topicScan(TITLE), []);
  assert.deepEqual(topicScan(TITLE, { topic: "opioid-settlements" }), ["name"]);
  assert.deepEqual(topicScan(TITLE, { file: "projects/x/src/data/other.json" }), ["name"]);
});

test("topic file: an unreviewed name fails, also beside a reviewed one", () => {
  const people = /Gerald Voss|Mary Poole/g; // pr-gate: allow synthetic
  const screenAny = (s) => ({ flagged: true, masked: s.replace(people, "[name withheld]") });
  const reviewed = new Set([topicNameKey("tax-incentives", NAME)]);
  const waives = topicWaiver({ content: `${HEAD}\nrow`, identical: true, reviewed, contact });
  const ask = (string) => waives({ file: TOPICS_FILE, line: 2, string, masked: screenAny(string).masked }); // prettier-ignore
  assert.equal(ask(`${NAME} Hall`), true);
  assert.equal(ask(`${NAME} and Mary Poole`), false); // pr-gate: allow synthetic
  assert.equal(ask("Appeal of Mary Poole"), false); // pr-gate: allow synthetic
});

test("topic file: a contact detail fails, reviewed name or not", () => {
  for (const c of ["a@city.gov", "202-555-0100", "12 Oak Lane"]) // pr-gate: allow synthetic
    assert.ok(topicScan(`${TITLE}, ${c}`).includes("contact"), c);
  assert.deepEqual(topicScan("Call 202-555-0100 for the plan"), ["contact"]);
});

test("topic file: a file the generator did not write gets no waiver", () => {
  assert.deepEqual(topicScan(TITLE, { identical: false }), ["name"]);
});

test("topic file: an entry says what it is, and never a person", () => {
  const entry = (kind) => ({ entries: [{ key: "0".repeat(16), topic: "x", kind }] });
  assert.throws(() => reviewedKeys(entry("person")), /kind must be/);
  assert.throws(() => reviewedKeys(entry(undefined)), /kind must be/);
  const list = JSON.parse(readFileSync(new URL("./topic-names-reviewed.json", import.meta.url), "utf8")); // prettier-ignore
  assert.equal(reviewedKeys(list).size, list.entries.length);
});

// ── the generated turnout file (pr-gate-turnout.mjs) ────────────────────────────────────────
const placeList = (text, more = {}) => ({ entries: [{ text, kind: "place", why: "a town", ...more }] }); // prettier-ignore
const PLACE = "TOWN OF Gerald Voss"; // pr-gate: allow synthetic
function turnoutScan(name, { file = TURNOUT_FILE, more = "" } = {}) {
  const isPlace = turnoutWaiver(reviewedPlaces(placeList(PLACE)));
  const row = `"100001":[2,3,["${name}"]],${more}`;
  return scanAdded([{ file, line: 1, text: row }], screen, null, isPlace).map((f) => f.rule);
}

test("turnout file: a reviewed place passes, letter for letter and in that file only", () => {
  assert.deepEqual(turnoutScan(PLACE), []);
  assert.deepEqual(turnoutScan(`${PLACE} JR`), ["name"]);
  assert.deepEqual(turnoutScan(PLACE.slice(8)), ["name"]);
  assert.deepEqual(turnoutScan(PLACE, { file: "projects/x/src/data/other.json" }), ["name"]);
});

test("turnout file: anything else flagged still fails, also beside a reviewed place", () => {
  assert.deepEqual(turnoutScan("CALL Gerald Voss"), ["name"]); // pr-gate: allow synthetic
  assert.deepEqual(turnoutScan(PLACE, { more: '"100002":["Gerald Voss"]' }), ["name"]); // pr-gate: allow synthetic
  assert.deepEqual(turnoutScan(PLACE, { more: `"100002":["a@${"city"}.gov"]` }), ["email"]);
  assert.deepEqual(turnoutScan(PLACE, { more: `"100002":["${"ab12".repeat(8)}"]` }), ["cf_id"]);
});

test("turnout file: every entry is a place and says why; the list holds the two read so far", () => {
  assert.throws(() => reviewedPlaces(placeList(PLACE, { why: " " })), /why it is one/);
  assert.throws(() => reviewedPlaces(placeList(PLACE, { kind: "person" })), /is a place/);
  const list = JSON.parse(readFileSync(new URL("./turnout-places-reviewed.json", import.meta.url), "utf8")); // prettier-ignore
  assert.deepEqual(
    [...reviewedPlaces(list)],
    ["REED PLT", "TOWN OF ERIN PRAIRIE - ST. CROIX COUNTY"], // pr-gate: allow two places
  );
});

// ── the saved essentials pages (pr-gate-essentials.mjs) ─────────────────────────────────────
const N = "Gerald Voss"; // pr-gate: allow synthetic
const textList = (more = {}) => ({ entries: [{ text: `${N}, Town Clerk`, kind: "official", why: "the clerk", ...more }] }); // prettier-ignore
function essentialsScan(text, { file = ESSENTIALS_FILE, more = {} } = {}) {
  const waives = essentialsWaiver(reviewedTexts(textList(more)), screen);
  return scanAdded([{ file, line: 1, text: `{"text":"${text}"}` }], screen, null, waives).map((f) => f.rule); // prettier-ignore
}

test("essentials pages: an official passes beside the office, in that file only", () => {
  assert.deepEqual(essentialsScan(`Call ${N}, Town Clerk today`), []);
  assert.deepEqual(essentialsScan(`Call ${N} today`), ["name"]);
  assert.deepEqual(essentialsScan(`${N}, Town Clerk. Applicant: ${N}`), ["name"]);
  assert.deepEqual(essentialsScan(`${N}, Town Clerk`, { file: "x/data/other.json" }), ["name"]);
});

test("essentials pages: a heading entry passes only as the whole text", () => {
  const more = { text: N, alone: true };
  assert.deepEqual(essentialsScan(N, { more }), []);
  assert.deepEqual(essentialsScan(`Appeal of ${N}`, { more }), ["name"]);
});

test("essentials pages: every entry says what it is and why, and none is a private person", () => {
  assert.throws(() => reviewedTexts(textList({ why: "" })), /and why/);
  assert.throws(() => reviewedTexts(textList({ kind: "person" })), /a kind/);
  const list = JSON.parse(readFileSync(new URL("./essentials-names-reviewed.json", import.meta.url), "utf8")); // prettier-ignore
  const saved = readFileSync(new URL(`../${ESSENTIALS_FILE}`, import.meta.url), "utf8");
  for (const e of reviewedTexts(list))
    assert.ok(saved.includes(e.text), `not in the file: ${e.text}`);
});
