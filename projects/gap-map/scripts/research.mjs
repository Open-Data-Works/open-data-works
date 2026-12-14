#!/usr/bin/env node
// Website research (.claude/skills/website-research/SKILL.md): list the governments to research
// next, and record a researcher's results as `ai` candidates the cron then verifies.
//
//   node projects/gap-map/scripts/research.mjs queue [--limit 25] [--offset 0]
//   node projects/gap-map/scripts/research.mjs propose <results.json>... --session <URL>
//       [--source ai|manual] [--api URL] [--secret-file PATH]   (admin key: see lib/admin.mjs)
//
// propose sends each file in requests of at most 100 governments; each request is stored raw as
// one ai_research snapshot. Re-running with the same files records nothing twice.
import { readFileSync } from "node:fs";
import { adminClient, option } from "./lib/admin.mjs";

const args = process.argv.slice(2);
const VALUED = new Set(["--api", "--secret-file", "--limit", "--offset", "--session", "--source"]);
const positional = args.filter((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1] ?? ""));
const [command, ...files] = positional;
const MAX_PER_REQUEST = 100;

function usage() {
  process.stderr.write(
    "usage: research.mjs queue [--limit N] [--offset N]\n" +
      "       research.mjs propose <results.json>... --session <URL> [--source ai|manual]\n",
  );
  process.exit(2);
}

if (command === "queue") {
  const call = adminClient(args);
  const limit = option(args, "limit", "25");
  const offset = option(args, "offset", "0");
  const { items } = await call(
    "GET",
    `/admin/websites/research-queue?limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}`,
  );
  process.stdout.write(`${JSON.stringify(items, null, 2)}\n`);
} else if (command === "propose") {
  const session = option(args, "session", undefined);
  if (!session || files.length === 0) usage();
  const source = option(args, "source", "ai");
  const call = adminClient(args);
  const totals = {};
  const candidateIds = [];
  for (const file of files) {
    // not_found: the standard search's dated findings (website-research skill).
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    // not_searched: governments whose step-4 searches were cut short; stored raw, they stay
    // in the queue (never a not found).
    const { items = [], none = [], not_found = [], not_searched = [] } = parsed;
    // A file that names its source (settled.json: standard_search) is recorded under it.
    const fileSource = parsed.source ?? source;
    if (parsed.source && option(args, "source", undefined) && parsed.source !== source) {
      process.stderr.write(`${file} says source ${parsed.source}; --source ${source} disagrees\n`);
      process.exit(2);
    }
    const all = [
      ...items.map((x) => ["items", x]),
      ...none.map((x) => ["none", x]),
      ...not_found.map((x) => ["not_found", x]),
      ...not_searched.map((x) => ["not_searched", x]),
    ];
    for (let i = 0; i < all.length; i += MAX_PER_REQUEST) {
      const chunk = all.slice(i, i + MAX_PER_REQUEST);
      // not_searched only when there is one: the body is stored and deduplicated by its sha256,
      // so a file proposed before it existed still matches its earlier snapshot.
      const body = { session, source: fileSource, items: [], none: [], not_found: [] };
      for (const [kind, x] of chunk) (body[kind] ??= []).push(x);
      const r = await call("POST", "/admin/websites/research", body);
      for (const [k, v] of Object.entries(r.counts)) totals[k] = (totals[k] ?? 0) + v;
      totals.not_searched = (totals.not_searched ?? 0) + (r.notSearched ?? 0);
      candidateIds.push(...(r.candidateIds ?? []));
      process.stdout.write(
        `${file} [${i}..${i + chunk.length}) snapshot ${r.snapshotId} duplicate=${r.duplicate} ` +
          `${JSON.stringify(r.counts)}\n`,
      );
    }
  }
  // The new candidates' ids: the cron checks a candidate only while its government has no
  // website, so a proposal for a government that has one is checked by id
  // (POST /admin/websites/verify, or vendor-origins.mjs --ids for a vendor-origin website).
  process.stdout.write(`done ${JSON.stringify({ ...totals, candidate_ids: candidateIds })}\n`);
} else {
  usage();
}
