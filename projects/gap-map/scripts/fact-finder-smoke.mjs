#!/usr/bin/env node
// Runs the live fact finder once and fails when any kind's query failed (deploy.yml, after the api
// deploys). The unit tests run on small local tables, so only this sees a query D1 refuses.
//
//   ADMIN_SECRET=proxy-injected node projects/gap-map/scripts/fact-finder-smoke.mjs [--api URL]
//
// Read-only: GET /admin/fact-candidates. The failed kinds are asked for once more, since D1 can be
// busy for a moment; a kind that fails twice fails the check. Prints counts and kinds, never facts.
import { adminSecret, apiBase, option } from "./lib/admin.mjs";
import { failingKinds } from "./lib/failing-kinds.mjs";

const TIMEOUT_MS = 180_000;

async function main(args) {
  const base = apiBase(args);
  const ask = async (kinds) => {
    const q = kinds ? `?kinds=${encodeURIComponent(kinds.join(","))}` : "";
    const res = await fetch(`${base}/admin/fact-candidates${q}`, {
      headers: { Authorization: `Bearer ${adminSecret(args)}` },
      signal: AbortSignal.timeout(Number(option(args, "timeout", TIMEOUT_MS))),
    });
    if (!res.ok) throw new Error(`fact-candidates: HTTP ${res.status}`);
    return res.json();
  };
  const { facts, errors } = await failingKinds(ask);
  const held = facts.filter((f) => f.hold).length;
  process.stdout.write(`${facts.length} facts, ${held} held, ${errors.length} kinds failing\n`);
  for (const e of errors) process.stderr.write(`${e.kind}: ${e.error}\n`);
  if (errors.length > 0) process.exit(1);
}

main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});
