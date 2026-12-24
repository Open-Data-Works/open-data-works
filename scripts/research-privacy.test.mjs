// Run: node --test scripts/research-privacy.test.mjs. Synthetic samples only, built at runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  excerptProblem,
  maskedSpans,
  parseCsv,
  reviewKey,
  scanFile,
  scanTree,
  textsOf,
} from "./research-privacy.mjs";

const NAME = ["Gerald", "Voss"].join(" ");
// A stand-in for core's screenTitle.
const screen = (t) => ({
  flagged: t.includes(NAME),
  masked: t.replaceAll(NAME, "[name withheld]"),
});
const none = new Set();
const rules = (file, text, reviewed = none) =>
  scanFile(file, text, screen, reviewed).map((f) => f.rule);
const phone = ["555", "234", "0199"].join("-");

test("finds emails and phones in every kind of file, and not placeholders", () => {
  const mail = ["pat", "town.gov"].join("@");
  for (const [file, wrap] of [
    ["p/evidence.csv", (s) => `id,quote\na-1,"call ${s}, please"\n`],
    ["p/README.md", (s) => `See ${s} for more\n`],
    ["p/x.json", (s) => JSON.stringify({ id: "a", deep: [{ note: `x ${s}` }] })],
    ["p/x.jsonl", (s) => `${JSON.stringify({ q: `x ${s}` })}\n`],
    ["p/snap.txt", (s) => `text ${s}\n`],
  ]) {
    assert.deepEqual(rules(file, wrap(mail)), ["email"], file);
    assert.deepEqual(rules(file, wrap(phone)), ["phone"], file);
    assert.deepEqual(rules(file, wrap("[phone removed]")), [], file);
    assert.deepEqual(rules(file, wrap(`name.removed@${"town.gov"}`)), [], file);
  }
});

test("phones: other forms are found; parcels, accounts and case numbers are not", () => {
  for (const p of [
    "(555) 234-0199",
    "(555)-234-0199",
    "555.234.0199",
    "1-555-234-0199",
    "ph.555-234-0199",
    "fax/555-234-0199",
    "555 - 234 - 0199",
    "(555) 234 - 0199",
    "555/234-0199",
    "#555-234-0199",
    "555\u2011234\u20110199",
    "555\u00a0234\u00a00199",
    "555–234–0199",
  ])
    assert.deepEqual(rules("p/a.md", `call ${p} now`), ["phone"], p);
  for (const p of ["011-190-1902", "32-21-31-509-0000", "2026-123-4567", "5552340199"])
    assert.deepEqual(rules("p/a.md", `item ${p} here`), [], p);
});

test("an unreviewed name fails; a reviewed one passes in its own folder only", () => {
  const text = `id,quote\na-1,Permit for ${NAME} on Oak St\n`;
  assert.deepEqual(rules("p/e.csv", text), ["name"]);
  const reviewed = new Set([reviewKey("p/e.csv", NAME)]);
  assert.deepEqual(rules("p/e.csv", text, reviewed), []);
  assert.deepEqual(rules("other/e.csv", text, reviewed), ["name"]);
});

test("the officials roster's tables are seat holders; its prose is still read", () => {
  assert.deepEqual(rules("officials-roster/x.json", JSON.stringify([{ name: NAME }])), []);
  assert.deepEqual(rules("officials-roster/README.md", `About ${NAME}`), ["name"]);
});

test("a finding never carries the matched text", () => {
  const out = JSON.stringify(scanFile("p/a.md", `${NAME} ${phone}`, screen, none));
  assert.ok(!out.includes("Voss") && !out.includes(phone));
});

test("quotes of a resident's comment fail; official wording passes", () => {
  const row = (q) => `id,quote,item\na-1,"${q}",residents spoke in opposition\n`;
  for (const q of [
    "Residents spoke in opposition to the data center",
    "Resident #1 — Expressed support for expanding the moratorium",
    "My name is withheld and I live on Oak",
    "A resident asked about the status of the moratorium",
    "Hear from a citizen regarding cameras",
    "Residents opposed the data center",
    "Letter from resident opposing the data center",
    "Several persons spoke about the project",
    "Public Comment - cameras",
    "Motion to acknowledge public presentation from a guest",
    "Public comment on the surveillance ordinance.",
  ])
    assert.deepEqual(rules("p/e.csv", row(q)), ["comment"], q);
  for (const q of [
    "Ordinance to protect residents before any data center",
    "Citizens Advisory Board",
    "Council Member Example spoke in favor of the motion",
    "The applicant appeared before the Board to request a variance",
    "Hear persons speaking for or against the rezoning",
    "Public comment on the draft study; authorize the contract",
    "whereas residents have expressed concern, the council adopts a moratorium",
    "Hearing to receive public comment and act on a zone change",
  ])
    assert.deepEqual(rules("p/e.csv", row(q)), [], q);
});

test("a tracker row marked as a resident's words passes only when every capitalised word was read", () => {
  const file = "trackers/data-centers/rows.json";
  const row = (quote, more = { resident_words: true }) =>
    JSON.stringify({ rows: [{ id: "a-1", quote, ...more }] });
  const ok = "Hear from a citizen regarding cameras ([name withheld])";
  const read = new Set(["Hear", "Flock", "Citizens"].map((w) => reviewKey(file, w)));
  assert.deepEqual(rules(file, row(ok), read), []);
  assert.deepEqual(rules(file, row(ok)), ["name"]);
  assert.deepEqual(rules(file, row(ok, {}), read), ["comment"]);
  assert.deepEqual(rules(file, row(ok, { resident_words: "true" }), read), ["comment"]);
  assert.deepEqual(rules("p/rows.json", row(ok), read), ["comment"]);
  assert.deepEqual(rules("trackers/data-centers/checks.json", row(ok), read), ["comment"]);
  const last = NAME.split(" ")[1];
  for (const q of [
    `5:45 pm: ${NAME} regarding Flock`,
    `${NAME} - Flock contract`,
    `Flock cameras (${NAME}-O’Neil)`,
    `Hear from a citizen regarding Flock cameras (${last})`,
    `Hear from a citizen regarding "Flock". ${last}`,
    `Citizens spoke in opposition: ${last}, ${last}`,
  ])
    assert.ok(rules(file, row(q), read).includes("name"), q);
});

test("a scheduled public comment is caught by its type, and our own descriptions are not", () => {
  const f = (type) => `id,matter_type,item\na-1,${type},residents spoke in opposition\n`;
  assert.deepEqual(rules("p/e.csv", f("Scheduled Public Comment")), ["comment"]);
  assert.deepEqual(rules("p/e.csv", f("Resolution")), []);
});

test("parses quoted cells and labels each text with its row", () => {
  assert.deepEqual(parseCsv('a,b\r\n1,"x, ""y""\nz"\r\n'), [
    ["a", "b"],
    ["1", 'x, "y"\nz'],
  ]);
  assert.deepEqual(textsOf("a.csv", "id,q\nr-1,hello\n")[1], {
    at: "r-1",
    col: "q",
    text: "hello",
  });
});

test("reads every masked span back, at the start, middle and end", () => {
  const t = `${NAME} and ${NAME}, by ${NAME}`;
  assert.deepEqual(maskedSpans(t, screen(t).masked), [NAME, NAME, NAME]);
});

test("an excerpt may hold only its rows' quotes", () => {
  const rows = [{ quote: "Data center moratorium (Item 4)" }];
  const file = (e) => `source_file: x\n\n---\n${e}\n`;
  assert.equal(excerptProblem(file("data center moratorium item 4"), rows), false);
  assert.equal(excerptProblem(file("jo smith of oak street data center moratorium"), rows), true);
  assert.equal(excerptProblem(file("data center moratorium"), []), true);
  assert.equal(excerptProblem(file("data center ... item 4"), rows), false);
  // Two words are a full name; digits are a house number or a phone.
  assert.equal(excerptProblem(file("data center moratorium jo smith"), rows), true);
  assert.equal(excerptProblem(file("data center moratorium 170 oak"), rows), true);
  assert.equal(excerptProblem("by jo smith\n\n---\ndata center moratorium\n", rows), true);
});

test("scanTree reads nested files and ties excerpts to their rows", () => {
  const root = mkdtempSync(join(tmpdir(), "rp-"));
  try {
    const dir = join(root, "datacenter-pilot");
    mkdirSync(join(dir, "snapshots"), { recursive: true });
    writeFileSync(
      join(dir, "datacenter_evidence.csv"),
      "row_id,quote,snapshot_excerpt\ndc-1,data center rules,snapshots/a.txt\n",
    );
    writeFileSync(join(dir, "snapshots", "a.txt"), "bytes: 1\n\n---\ndata center rules\n");
    assert.deepEqual(scanTree(root, screen, none), []);
    writeFileSync(join(dir, "snapshots", "b.txt"), "bytes: 1\n\n---\norphan\n");
    assert.deepEqual(scanTree(root, screen, none), [
      { rule: "excerpt", file: "datacenter-pilot/snapshots/b.txt", at: "file" },
    ]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
