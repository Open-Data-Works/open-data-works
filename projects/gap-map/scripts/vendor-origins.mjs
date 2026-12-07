#!/usr/bin/env node
// Lists the governments whose found website sits on a hosting vendor's origin
// (*.civicplus.com, *.wpenginepowered.com, …; GET /admin/websites/vendor-origins), each with its
// accepted and pending candidates (`own_domain` marks one whose url is the government's own
// domain). Reads only: the worklist for re-verifying them under the origin-aware ranking.
//
//   node projects/gap-map/scripts/vendor-origins.mjs [--state KY] [--ids] [--api URL] [--secret-file PATH]
//
// Without --ids: a JSON summary ({count, items}). With --ids: the accepted and pending candidate
// ids, one per line, ready as an IDS_FILE for checking them (POST /admin/websites/verify checks
// whatever the verdict; the cron never checks a pending candidate of a government that has a
// website, such as a research proposal for its own domain; never audit-reject a candidate to
// replace an origin).
import { adminClient, option } from "./lib/admin.mjs";

const PAGE = 500;
const args = process.argv.slice(2);
const state = option(args, "state", undefined);
const call = adminClient(args);
const items = [];
for (let offset = 0; ; ) {
  const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
  if (state) q.set("state", state);
  const page = await call("GET", `/admin/websites/vendor-origins?${q}`);
  items.push(...page.items);
  if (page.done) break;
  offset += page.limit; // the page size the api applied
}
if (args.includes("--ids")) {
  const ids = [...new Set(items.flatMap((i) => [...i.accepted, ...i.pending].map((c) => c.id)))];
  process.stdout.write(ids.length ? `${ids.join("\n")}\n` : "");
} else {
  const withoutOwn = items.filter(
    (i) => ![...i.accepted, ...i.pending].some((c) => c.own_domain),
  ).length;
  process.stdout.write(
    `${JSON.stringify({ count: items.length, without_own_domain_candidate: withoutOwn, items }, null, 2)}\n`,
  );
}
