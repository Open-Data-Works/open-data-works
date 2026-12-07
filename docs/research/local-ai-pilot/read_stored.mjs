// Reads each item's stored agenda-items answer back from R2 (GET /admin/agenda-items/snapshot/:id,
// no request to any meeting platform) and checks its sha256 against source_snapshots.
//   ADMIN_SECRET=proxy-injected node read_stored.mjs items.json OUT_DIR
// items.json: the D1 export (one row per agenda item with snapshot_id and snap_sha).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { adminClient } from "../../../projects/gap-map/scripts/lib/admin.mjs";

const [itemsFile, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
mkdirSync(outDir, { recursive: true });
const rows = JSON.parse(readFileSync(itemsFile, "utf8"))[0].results;
const want = new Map(rows.map((r) => [String(r.snapshot_id), r.snap_sha]));
const call = adminClient(process.argv.slice(2), { timeoutMs: 120_000 });
const out = [];
for (const [id, sha] of want) {
  const file = join(outDir, `${id}.body`);
  let body;
  if (existsSync(file)) body = readFileSync(file);
  else {
    try {
      const j = await call("GET", `/admin/agenda-items/snapshot/${id}`);
      body = Buffer.from(j.body, "utf8");
      writeFileSync(file, body);
    } catch (e) {
      out.push({ snapshot_id: id, outcome: "error", error: String(e).slice(0, 200) });
      continue;
    }
  }
  const got = createHash("sha256").update(body).digest("hex");
  out.push({
    snapshot_id: id,
    outcome: got === sha ? "sha_match" : "sha_differs",
    sha256: got,
    bytes: body.length,
  });
}
writeFileSync(join(outDir, "stored.json"), JSON.stringify(out, null, 1));
const n = (k) => out.filter((o) => o.outcome === k).length;
process.stdout.write(
  `snapshots ${out.length}: match ${n("sha_match")}, differs ${n("sha_differs")}, error ${n("error")}\n`,
);
