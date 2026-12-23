#!/usr/bin/env node
// Backfill the private-name screen over stored agenda item titles (tasks/odw-build-name-screen;
// migration 0035). Pages through POST /admin/agenda-items/name-screen, which screens titles whose
// screen is missing or out of date and writes only title_public and name_screen. Idempotent: run it
// again after any agenda load (a changed title clears its screen and shows "under review" until then).
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/agenda-name-screen.mjs
//       [--apply] [--after-id 0] [--limit 500] [--max-pages N]
//
// Without --apply it is a dry run (counts only). Prints counts, never titles.
import { adminClient, API_TIMEOUT_MS, option } from "./lib/admin.mjs";
import { logUncaught, withRetry } from "./lib/retry.mjs";
import { MAX_NAME_SCREEN_PAGE } from "../core/dist/index.js";

logUncaught();
const args = process.argv.slice(2);
const apply = args.includes("--apply");
let afterId = Number(option(args, "after-id", "0"));
const limit = Number(option(args, "limit", String(MAX_NAME_SCREEN_PAGE)));
const maxPages = Number(option(args, "max-pages", "1000000"));
if (![afterId, limit, maxPages].every((n) => Number.isInteger(n) && n >= 0)) {
  process.stderr.write("--after-id, --limit and --max-pages must be non-negative integers\n");
  process.exit(2);
}
const call = adminClient(args, { timeoutMs: API_TIMEOUT_MS });

const totals = {
  pages: 0,
  screened: 0,
  flagged: 0,
  withheld_case: 0,
  withheld_private: 0,
  withheld_applicant: 0,
  contacts: 0,
  skipped: 0,
};
for (let page = 0; page < maxPages; page++) {
  const out = await withRetry(`name-screen page after ${afterId}`, () =>
    call("POST", "/admin/agenda-items/name-screen", {
      after_id: afterId,
      limit,
      dry_run: !apply,
    }),
  );
  totals.pages++;
  totals.screened += out.screened;
  totals.flagged += out.flagged;
  totals.withheld_case += out.withheld?.case ?? 0;
  totals.withheld_private += out.withheld?.private ?? 0;
  totals.withheld_applicant += out.withheld?.applicant ?? 0;
  totals.contacts += out.contacts ?? 0;
  totals.skipped += out.skipped;
  if (out.nextAfterId === null) break;
  afterId = out.nextAfterId;
}
const status = await call("GET", "/admin/agenda-items/name-screen");
process.stdout.write(`${JSON.stringify({ apply, ...totals, status }, null, 2)}\n`);
if (apply && status.pending > 0) {
  process.stderr.write(
    `${status.pending} items still unscreened (rows changed mid-pass, or a page limit): run again\n`,
  );
  process.exit(1);
}
