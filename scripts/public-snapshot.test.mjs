// Run: node --test scripts/
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  classifyEmail,
  redactClaudeLinks,
  redactEmails,
  namesPattern,
  redactNames,
  scanText,
  EXCLUDE,
  DEPLOY_WORKFLOWS,
} from "./public-snapshot.mjs";

test("session links get stable, distinct placeholders; artifact links are removed", () => {
  const map = new Map();
  const out = redactClaudeLinks(
    "a https://claude.ai/code/session_AAA1 b https://claude.ai/code/session_BBB2 " +
      "c https://claude.ai/code/session_AAA1 d https://claude.ai/artifact/Xy9_z",
    map,
  );
  assert.equal(
    out,
    "a https://claude.ai/code/session_redacted01 b https://claude.ai/code/session_redacted02 " +
      "c https://claude.ai/code/session_redacted01 d https://claude.ai/artifact/redacted",
  );
  assert.equal(redactClaudeLinks(out, map), out, "idempotent");
});

test("emails: office mailboxes and reserved domains stay; people are masked", () => {
  assert.equal(classifyEmail("clerk@town.gov"), "role");
  assert.equal(classifyEmail("a@example.com"), "keep");
  assert.equal(classifyEmail("jdoe@town.gov"), "person");
  assert.equal(classifyEmail("jdoe@gmail.com"), "personal");
  assert.equal(
    classifyEmail("jdoe@mail.town.gov"),
    "person",
    "a mail. subdomain is not a free-mail provider",
  );
  const counts = {};
  assert.equal(
    redactEmails("clerk@town.gov jdoe@town.gov jdoe@gmail.com", counts),
    "clerk@town.gov name.removed@town.gov someone@gmail.com",
  );
  assert.deepEqual(counts, { person: 1, personal: 1 });
});

test("names: case-insensitive, whole words, per-file exemptions", () => {
  const re = namesPattern(["Pat Example", "Quuxley"]);
  const exempt = new Map([["pat example", new Set(["roster.json"])]]);
  const c = { n: 0 };
  assert.equal(
    redactNames("PAT EXAMPLE met quuxley, not Quuxleyville", "a.csv", re, exempt, c),
    "[name removed] met [name removed], not Quuxleyville",
  );
  assert.equal(redactNames("Pat Example", "roster.json", re, exempt, c), "Pat Example");
  assert.equal(c.n, 2);
});

test("scan flags leftovers and secrets, not placeholders", () => {
  const ctx = { namesPattern: null, exempt: new Map(), knownIds: ["ab12"], principalEmail: null };
  const cats = (t) => scanText(t, "f", ctx).map(([c]) => c);
  assert.deepEqual(cats("https://claude.ai/code/session_redacted01 clerk@town.gov"), []);
  assert.deepEqual(cats("GITHUB_CLIENT_SECRET=your-github-oauth-app-client-secret"), []);
  assert.ok(cats("https://claude.ai/code/session_Real123").includes("claude_links"));
  assert.ok(cats("jdoe@town.gov").includes("emails"));
  assert.ok(cats("id ab12").includes("cloudflare_ids"));
  assert.ok(
    cats('database_id = "ac4ab9df-0000-0000-0000-000000000000"').includes("cloudflare_ids"),
  );
  assert.ok(cats("API_TOKEN=abcdefghijklmnopqrstuvwxyz123456").includes("secrets"));
});

test("the mirror leaves out deploy workflows and keeps the rest", () => {
  const excluded = (f) => EXCLUDE.some((re) => re.test(f));
  for (const f of DEPLOY_WORKFLOWS) assert.ok(excluded(`.github/workflows/${f}`), f);
  assert.ok(!excluded(".github/workflows/ci.yml"));
  assert.ok(!excluded(".github/workflows/docs.yml"));
});

test("every workflow that uses secrets or a schedule is excluded from the mirror", () => {
  const dir = new URL("../.github/workflows/", import.meta.url);
  for (const f of readdirSync(dir)) {
    const text = readFileSync(new URL(f, dir), "utf8");
    if (/\$\{\{\s*(secrets|vars)\./.test(text) || /^\s*schedule:/m.test(text))
      assert.ok(DEPLOY_WORKFLOWS.includes(f), `${f} needs secrets or a schedule: add it`);
  }
});
