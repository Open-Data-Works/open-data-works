// Which governments' accepted .gov address is the same site as the older address we show, and the
// switch itself (core/src/gov-switch.ts). From stored pages: no site is asked.
//
//   node projects/gap-map/scripts/gov-switches.mjs --out list.json     judge every pair, change nothing
//   node projects/gap-map/scripts/gov-switches.mjs --apply ids.txt     switch these candidate ids
//   node projects/gap-map/scripts/gov-switches.mjs --undo govs.txt     put these governments back
//
// ids.txt holds .gov candidate ids from a list a person has looked at, one per line. The api judges
// each again and leaves one the rule no longer says yes to.
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { adminClient } from "./lib/admin.mjs";

const PER_CALL = 25;
const { values } = parseArgs({
  options: { out: { type: "string" }, apply: { type: "string" }, undo: { type: "string" } },
});
if ([values.out, values.apply, values.undo].filter(Boolean).length !== 1) {
  process.stderr.write("give one of --out FILE, --apply IDS_FILE, --undo GOVERNMENTS_FILE\n");
  process.exit(1);
}
const call = adminClient([]);
const lines = (file) => {
  const ids = readFileSync(file, "utf8").split(/\s+/).filter(Boolean);
  const bad = ids.filter((id) => !/^\d{1,12}$/.test(id));
  if (bad.length > 0) throw new Error(`not ids: ${bad.slice(0, 5).join(", ")}`);
  return [...new Set(ids)];
};
const chunks = (list) =>
  Array.from({ length: Math.ceil(list.length / PER_CALL) }, (_, i) =>
    list.slice(i * PER_CALL, (i + 1) * PER_CALL),
  );
const post = (body) => call("POST", "/admin/websites/gov-switches", body);
const tally = (items, key) =>
  JSON.stringify(items.reduce((n, i) => ({ ...n, [i[key]]: (n[i[key]] ?? 0) + 1 }), {}));

if (values.undo) {
  const undone = [];
  for (const undo of chunks(lines(values.undo))) undone.push(...(await post({ undo })).undone);
  process.stdout.write(`undone: ${tally(undone, "undone")}\n`);
} else {
  let ids = values.apply ? lines(values.apply).map(Number) : [];
  for (let after = "0:0"; !values.apply && after !== null; ) {
    const page = await call("GET", `/admin/websites/gov-beside?after=${after}`);
    ids = ids.concat(page.items.map((i) => i.gov.candidate_id));
    after = page.next_after;
  }
  const items = [];
  for (const candidate_ids of chunks(ids))
    items.push(...(await post({ candidate_ids, apply: Boolean(values.apply) })).items);
  if (values.out) writeFileSync(values.out, `${JSON.stringify(items, null, 1)}\n`);
  process.stdout.write(`${tally(items, "reason")}\n`);
  if (values.apply)
    process.stdout.write(`switched: ${items.filter((i) => i.switched).length} of ${ids.length}\n`);
}
