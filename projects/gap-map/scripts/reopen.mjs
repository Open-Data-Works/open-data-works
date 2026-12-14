#!/usr/bin/env node
// Reopen governments the standard search recorded as `not_found` that were wrong (a site was
// found by hand, the township-city rule applies): they go back in the research queue, with the
// reason, the evidence and who reopened them logged (flow `website_absence_withdraw`). It writes
// no website and no candidate: research proposes the site and verification accepts it.
//
//   node projects/gap-map/scripts/reopen.mjs <government id>... --reason <slug> --evidence <text>
//       --by <session link or name> [--api URL] [--secret-file PATH]   (admin key: see lib/admin.mjs)
//
// reason: short slug (a-z, 0-9, _ : . -); evidence: what shows the not found was wrong, with the
// URL, up to 500 characters. Governments with no standing not_found, or a website, are skipped.
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const VALUED = new Set(["--api", "--secret-file", "--reason", "--evidence", "--by"]);
const ids = args.filter((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1] ?? ""));
const reason = option(args, "reason", undefined);
const evidence = option(args, "evidence", undefined);
const by = option(args, "by", undefined);

if (ids.length === 0 || !reason || !evidence || !by) {
  process.stderr.write(
    "usage: reopen.mjs <government id>... --reason <slug> --evidence <text> --by <session or name>\n",
  );
  process.exit(2);
}

const call = adminClient(args);
const result = await call("POST", "/admin/websites/research-not-found/reopen", {
  government_ids: ids,
  reason,
  evidence,
  by,
});
process.stdout.write(`${JSON.stringify(result)}\n`);
