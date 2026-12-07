#!/usr/bin/env node
// Essentials research (.claude/skills/civic-essentials/SKILL.md, "Research"): list the
// (government, category) pairs a crawl found nothing for, and record a researcher's results —
// a page found (a pending location verification then judges) or a searched-and-none (a research
// absence: with the crawl's, a proven absence, `confirmed_none`).
//
//   node projects/gap-map/scripts/essentials-research.mjs queue [--limit 25] [--offset 0]
//       [--state OH] [--category budget_finance]
//   node projects/gap-map/scripts/essentials-research.mjs blocked --category meetings [--limit 100]
//       [--offset 0] [--state OH]   (walled or robots-blocked governments with nothing found for the
//       category: the worklist for off-wall research; each item carries its website_candidate_id)
//   node projects/gap-map/scripts/essentials-research.mjs record <results.json>... --session <URL>
//       [--source ai|manual] [--api URL] [--secret-file PATH]   (admin key: see lib/admin.mjs)
//
// record sends each file in requests of at most 100 entries; each request is stored raw as one
// essentials_research snapshot. Re-running with the same files records nothing twice.
import { readFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const VALUED = new Set([
  "--api",
  "--secret-file",
  "--limit",
  "--offset",
  "--state",
  "--category",
  "--session",
  "--source",
]);
const positional = args.filter((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1] ?? ""));
const [command, ...files] = positional;
const MAX_PER_REQUEST = 100;

function usage() {
  process.stderr.write(
    "usage: essentials-research.mjs queue [--limit N] [--offset N] [--state XX] [--category C]\n" +
      "       essentials-research.mjs blocked --category C [--limit N] [--offset N] [--state XX]\n" +
      "       essentials-research.mjs record <results.json>... --session <URL> [--source ai|manual]\n",
  );
  process.exit(2);
}

if (command === "queue") {
  const call = adminClient(args);
  const q = new URLSearchParams({
    limit: option(args, "limit", "25"),
    offset: option(args, "offset", "0"),
  });
  const state = option(args, "state", undefined);
  const category = option(args, "category", undefined);
  if (state) q.set("state", state);
  if (category) q.set("category", category);
  const { items } = await call("GET", `/admin/essentials/research-queue?${q}`);
  process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
} else if (command === "blocked") {
  const category = option(args, "category", undefined);
  if (!category) usage();
  const call = adminClient(args);
  const q = new URLSearchParams({
    category,
    limit: option(args, "limit", "100"),
    offset: option(args, "offset", "0"),
  });
  const state = option(args, "state", undefined);
  if (state) q.set("state", state);
  const { items } = await call("GET", `/admin/essentials/blocked?${q}`);
  process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
} else if (command === "record") {
  const session = option(args, "session", undefined);
  if (!session || files.length === 0) usage();
  const source = option(args, "source", "ai");
  const call = adminClient(args);
  const totals = {};
  for (const file of files) {
    const { items = [], none = [] } = JSON.parse(readFileSync(file, "utf8"));
    const all = [...items.map((x) => ["items", x]), ...none.map((x) => ["none", x])];
    for (let i = 0; i < all.length; i += MAX_PER_REQUEST) {
      const chunk = all.slice(i, i + MAX_PER_REQUEST);
      const body = { session, source, items: [], none: [] };
      for (const [kind, x] of chunk) body[kind].push(x);
      const r = await call("POST", "/admin/essentials/research", body);
      for (const [k, v] of Object.entries(r.counts)) totals[k] = (totals[k] ?? 0) + v;
      process.stdout.write(
        `${file} [${i}..${i + chunk.length}) snapshot ${r.snapshotId} duplicate=${r.duplicate} ` +
          `${JSON.stringify(r.counts)}\n`,
      );
    }
  }
  process.stdout.write(`done ${JSON.stringify(totals)}\n`);
} else {
  usage();
}
