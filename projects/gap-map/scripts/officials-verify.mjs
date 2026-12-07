#!/usr/bin/env node
// Officials roster: mark officials verified where a stated governing term covers every one of
// their vote dates (core/src/official-verify.ts; docs/research/officials-roster/README.md,
// "Verifying"). Pages through every government with officials via POST /admin/officials/verify
// and prints the totals by outcome. Reads D1 only: no platform request.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/officials-verify.mjs
//       [--write] [--limit 50] [--after <government id>] [--out summary.json]
//
// A dry run (counts and examples, writes nothing) unless --write. Re-running changes nothing.
import { writeFileSync } from "node:fs";
import { adminClient, option, API_TIMEOUT_MS } from "./lib/admin.mjs";
import { MAX_OFFICIALS_VERIFY_PAGE } from "../core/dist/index.js";
import { logUncaught, withRetry } from "./lib/retry.mjs";

logUncaught();
const args = process.argv.slice(2);
const write = args.includes("--write");
const limit = Number(option(args, "limit", "50"));
let after = option(args, "after", "");
const out = option(args, "out", undefined);
if (!Number.isInteger(limit) || limit < 1 || limit > MAX_OFFICIALS_VERIFY_PAGE) {
  process.stderr.write(`--limit must be an integer from 1 to ${MAX_OFFICIALS_VERIFY_PAGE}\n`);
  process.exit(2);
}

const admin = adminClient(args, { timeoutMs: API_TIMEOUT_MS });
const total = {
  dryRun: !write,
  pages: 0,
  governments: 0,
  officials: 0,
  retired: 0,
  byOutcome: {},
  verifiedOpenEnded: 0,
  newlyVerified: 0,
  unverified: 0,
  termsMarked: 0,
  termsCleared: 0,
  examples: [],
};
for (;;) {
  const page = await withRetry("POST /admin/officials/verify", () =>
    admin("POST", "/admin/officials/verify", {
      after_government_id: after,
      limit,
      dry_run: !write,
    }),
  );
  total.pages++;
  for (const k of [
    "governments",
    "officials",
    "retired",
    "verifiedOpenEnded",
    "newlyVerified",
    "unverified",
    "termsMarked",
    "termsCleared",
  ]) {
    total[k] += page[k];
  }
  for (const [k, v] of Object.entries(page.byOutcome))
    total.byOutcome[k] = (total.byOutcome[k] ?? 0) + v;
  total.examples.push(...page.examples);
  process.stderr.write(
    `page ${total.pages}: after ${after || "(start)"} → ${page.governments} governments, ` +
      `${page.byOutcome.verified} verified\n`,
  );
  if (page.nextAfterGovernmentId === null) break;
  after = page.nextAfterGovernmentId;
}
process.stdout.write(`${JSON.stringify({ ...total, examples: total.examples.length }, null, 2)}\n`);
if (out) writeFileSync(out, `${JSON.stringify(total, null, 2)}\n`);
