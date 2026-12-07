#!/usr/bin/env node
// The website directory's release numbers (docs/benchmarks/directory-v1-*.md): coverage overall,
// by government type, population band and state, by count and by population; and, with --seed,
// the seeded samples a hand check judges. Read-only: it pages GET /admin/export/page (the release
// export's own route) and writes files to a local folder. It changes nothing.
//
//   node projects/gap-map/scripts/directory-benchmark.mjs [--out DIR] [--rows FILE]
//       [--seed N] [--sample 100] [--none-sample 30] [--api URL]
//
// Writes DIR/coverage.json and DIR/coverage.md (paste-ready tables). With --seed, also
// DIR/sample-accepted.json (a stratified sample of found websites whose candidate is accepted;
// strata gov_type x population band, proportional with a floor of 1) and DIR/sample-none.json
// (a simple random sample of confirmed_none governments, seed + 1). DIR/rows.json caches the
// export so a rerun with --rows DIR/rows.json reproduces the same numbers offline; it is a working
// file, not for committing. Definitions: core/src/directory-benchmark.ts (same as the status
// report: active governments, resolved = found + confirmed_none).
// Requires core's build (pnpm turbo build --filter=@gap-map/core).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  RELEASE_PAGE_MAX,
  coverageMarkdown,
  directoryCoverage,
  statusSample,
  stratifiedSample,
  stratumOf,
} from "../core/dist/index.js";
import { adminClient, option } from "./lib/admin.mjs";
import { withRetry } from "./lib/retry.mjs";

const args = process.argv.slice(2);
const out = option(args, "out", "export/directory-benchmark");
const rowsFile = option(args, "rows", undefined);
const seedArg = option(args, "seed", undefined);
const seed = seedArg === undefined ? undefined : Number(seedArg);
const n = Number(option(args, "sample", "100"));
const noneN = Number(option(args, "none-sample", "30"));
if (
  (seed !== undefined && !Number.isInteger(seed)) ||
  !Number.isInteger(n) ||
  n < 1 ||
  !Number.isInteger(noneN) ||
  noneN < 0
) {
  process.stderr.write(
    "usage: directory-benchmark.mjs [--out DIR] [--rows FILE] [--seed N] [--sample N] " +
      "[--none-sample N] [--api URL]\n",
  );
  process.exit(2);
}

/** Every release row, from the api (paged by government id) or a saved rows.json. */
async function loadRows() {
  if (rowsFile) {
    const saved = JSON.parse(readFileSync(rowsFile, "utf8"));
    if (!Array.isArray(saved.rows)) throw new Error(`${rowsFile}: expected { rows: [...] }`);
    return {
      rows: saved.rows,
      notAccepted: saved.found_not_accepted ?? [],
      at: saved.at ?? "unknown",
    };
  }
  const call = adminClient(args);
  const rows = [];
  const notAccepted = [];
  for (let after = ""; ; ) {
    const q = new URLSearchParams({ after, limit: String(RELEASE_PAGE_MAX) });
    const page = await withRetry(`export page after "${after}"`, () =>
      call("GET", `/admin/export/page?${q}`),
    );
    rows.push(...page.rows);
    notAccepted.push(...page.warnings.found_not_accepted);
    process.stderr.write(`page ${Math.ceil(rows.length / RELEASE_PAGE_MAX)}: ${rows.length}\n`);
    if (page.next_after === null) break;
    if (page.next_after <= after) throw new Error("page cursor did not advance");
    after = page.next_after;
  }
  return { rows, notAccepted, at: new Date().toISOString() };
}

const pick = (r) => ({
  government_id: r.government_id,
  name: r.name,
  gov_type: r.gov_type,
  state: r.state,
  county_name: r.county_name,
  population: r.population,
  website_url: r.website_url,
  website_source: r.website_source,
  stratum: stratumOf(r),
});

try {
  const { rows, notAccepted, at } = await loadRows();
  mkdirSync(out, { recursive: true });
  if (!rowsFile)
    writeFileSync(
      join(out, "rows.json"),
      JSON.stringify({ at, found_not_accepted: notAccepted, rows }),
    );
  const coverage = directoryCoverage(rows);
  writeFileSync(
    join(out, "coverage.json"),
    `${JSON.stringify({ at, found_not_accepted: notAccepted, ...coverage }, null, 2)}\n`,
  );
  writeFileSync(join(out, "coverage.md"), `Export read ${at}.\n\n${coverageMarkdown(coverage)}`);
  const o = coverage.overall;
  const summary = {
    at,
    governments: o.units,
    found: o.byStatus.found.units,
    resolved: o.resolved.units,
    pct: o.pct,
    found_not_accepted: notAccepted.length,
  };
  if (seed !== undefined) {
    const sample = stratifiedSample(rows, n, seed, new Set(notAccepted));
    writeFileSync(
      join(out, "sample-accepted.json"),
      `${JSON.stringify({ at, seed, n, strata: sample.strata, rows: sample.rows.map(pick) }, null, 2)}\n`,
    );
    const none = statusSample(rows, "confirmed_none", noneN, seed + 1);
    writeFileSync(
      join(out, "sample-none.json"),
      `${JSON.stringify({ at, seed: seed + 1, n: noneN, rows: none.map(pick) }, null, 2)}\n`,
    );
    summary.sample = sample.rows.length;
    summary.none_sample = none.length;
  }
  process.stdout.write(`${JSON.stringify({ out, ...summary })}\n`);
} catch (err) {
  process.stderr.write(`benchmark failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
