#!/usr/bin/env node
// Re-shape stored Legistar votes by the item their roll call was really taken on
// (tasks/odw-legistar-vote-attribution; migration 0026; civic-essentials skill, "Agenda items").
// Pages through POST /admin/agenda-items/votes-attribution, which re-reads each vote's raw answer
// from R2 (no request to Legistar) and classes it direct, inherited or misattributed. Nothing is
// deleted; only agenda_item_votes.source_vendor_item_id and attribution change.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-votes-attribution.mjs
//       [--apply] [--after-id 0] [--limit 50] [--max-pages N] [--examples FILE]
//
// Without --apply it is a dry run: totals by class, rows that would change, unreadable answers.
// --examples FILE writes every non-direct example the pages returned (JSON lines), for hand checks.
import { appendFileSync } from "node:fs";
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { MAX_REATTRIBUTE_PAGE } from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const apply = args.includes("--apply");
let afterId = Number(option(args, "after-id", "0"));
const limit = Number(option(args, "limit", String(MAX_REATTRIBUTE_PAGE)));
const maxPages = Number(option(args, "max-pages", "1000000"));
const examplesFile = option(args, "examples", undefined);
if (![afterId, limit, maxPages].every((n) => Number.isInteger(n) && n >= 0)) {
  process.stderr.write("--after-id, --limit and --max-pages must be non-negative integers\n");
  process.exit(2);
}
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });

const totals = {
  pages: 0,
  scanned: 0,
  votes: 0,
  direct: 0,
  inherited: 0,
  misattributed: 0,
  changed: 0,
  unreadable: 0,
};
const unreadable = [];
for (let page = 0; page < maxPages; page++) {
  const out = await withRetry(`votes-attribution page after ${afterId}`, () =>
    call("POST", "/admin/agenda-items/votes-attribution", {
      after_id: afterId,
      limit,
      dry_run: !apply,
    }),
  );
  totals.pages++;
  totals.scanned += out.scanned;
  totals.votes += out.votes;
  for (const k of ["direct", "inherited", "misattributed"]) totals[k] += out.byClass[k];
  totals.changed += out.changed;
  totals.unreadable += out.unreadable;
  unreadable.push(...out.unreadableExamples);
  if (examplesFile) {
    for (const e of out.examples) appendFileSync(examplesFile, `${JSON.stringify(e)}\n`);
  }
  if (page % 10 === 0) {
    process.stderr.write(`page ${page + 1} after_id ${afterId}: ${JSON.stringify(totals)}\n`);
  }
  if (out.nextAfterId === null) {
    afterId = null;
    break;
  }
  afterId = out.nextAfterId;
}
process.stdout.write(
  `${JSON.stringify(
    { apply, ...totals, nextAfterId: afterId, unreadableExamples: unreadable.slice(0, 20) },
    null,
    2,
  )}\n`,
);
