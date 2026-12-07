#!/usr/bin/env node
// Reads back the stored platform answers (source_snapshots rows of source agenda_items_<platform>)
// that the energy-siting candidates were shaped from, through the api's
// GET /admin/agenda-items/snapshot/:id. No request goes to Legistar, CivicClerk or eScribe.
// Writes OUT/<id>.json ({snapshot_id, source, source_url, fetched_at, body}) and prints the
// sha256 of each body (UTF-8), which must equal source_snapshots.sha256.
//
//   ADMIN_SECRET=proxy-injected node docs/research/energy-siting-pilot/platform_snapshots.mjs OUT ID [ID ...]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adminClient } from "../../../projects/gap-map/scripts/lib/admin.mjs";

const [out, ...ids] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!out || ids.length === 0) {
  process.stderr.write("usage: platform_snapshots.mjs OUT ID [ID ...]\n");
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const call = adminClient(process.argv.slice(2), { timeoutMs: 120_000 });
for (const id of ids) {
  const path = join(out, `${id}.json`);
  if (existsSync(path)) continue;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const snap = await call("GET", `/admin/agenda-items/snapshot/${id}`);
      writeFileSync(path, JSON.stringify(snap));
      const sha = createHash("sha256").update(snap.body, "utf8").digest("hex");
      process.stdout.write(`${id}\t${sha}\t${Buffer.byteLength(snap.body)}\t${snap.source_url}\n`);
      break;
    } catch (err) {
      process.stdout.write(`${id}\terror\t${String(err).slice(0, 200)}\n`);
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
}
