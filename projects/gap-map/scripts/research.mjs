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
    const { items = [], none = [] } = JSON.parse(readFileSync(file, "utf8"));
    const all = [...items.map((x) => ["items", x]), ...none.map((x) => ["none", x])];
    for (let i = 0; i < all.length; i += MAX_PER_REQUEST) {
      const chunk = all.slice(i, i + MAX_PER_REQUEST);
      const body = { session, source, items: [], none: [] };
      for (const [kind, x] of chunk) body[kind].push(x);
      const r = await call("POST", "/admin/websites/research", body);
      for (const [k, v] of Object.entries(r.counts)) totals[k] = (totals[k] ?? 0) + v;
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
