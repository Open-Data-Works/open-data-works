// One-time import of the four pilots' evidence files into the trackers' format (README.md).
//   node docs/research/trackers/import-pilots.mjs EXPORT_DIR AS_OF [topic]
// EXPORT_DIR: a folder filled by `trackers.mjs fetch`. Run once per topic; later runs of
// trackers.mjs append to the rows this wrote.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCsv, screenTitle } from "../../../projects/gap-map/core/dist/index.js";
import { countRows, dollarAmounts, facetsOf, matterKey, metaFile, contentHash, judgementsFile, matchSearch, compileSearch, oneLine, rowsFile } from "../../../projects/gap-map/scripts/lib/trackers.mjs"; // prettier-ignore
import { readExport } from "../../../projects/gap-map/scripts/lib/trackers-export.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const [dir, asOf, only] = process.argv.slice(2);
const topics = JSON.parse(readFileSync(join(HERE, "topics.json"), "utf8")).topics;
const table = (f) => {
  const [h, ...rows] = parseCsv(readFileSync(join(HERE, "..", f), "utf8"));
  return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
};
const DC = { approved: "project_approved", rejected: "project_rejected", withdrawn: "project_withdrawn", in_progress: "project_in_progress", secrecy: "closed_or_code_name", rule_nda: "nda_rule", asked_only: "discussed", public_comment: "discussed" }; // prettier-ignore
const DC_EVIDENCE = { exact: "document", civicclerk_text: "document", exact_snapshot: "record" };
const PASSED = /^(passed|adopted|approved|enacted)$/i;
const FAILED = /^(failed|defeated)$/i;
const PILOTS = {
  "data-centers": { file: "datacenter-pilot/datacenter_evidence.csv", ids: () => [], category: (r) => DC[r.cls] ?? r.cls, evidence: (r) => DC_EVIDENCE[r.quote_check] ?? "partial", sha: "snapshot_sha256", source: "snapshot_url", stored: () => null }, // prettier-ignore
  "tax-incentives": { file: "tax-incentives-pilot/evidence.csv", ids: (r) => [r.agenda_item_id], category: (r) => ({ secrecy: "closed_or_code_name", secrecy_terminated: "terminated", policy_nda: "nda_rule" })[r.cls] ?? r.cls, evidence: (r) => (/agenda_pdf_exact/.test(r.quote_check) ? "document" : "record"), sha: "item_snapshot_sha256", source: "source_document", stored: (r) => r.item_snapshot_row }, // prettier-ignore
  "opioid-settlements": { file: "opioid-settlements-pilot/evidence.csv", ids: (r) => r.agenda_item_ids.split(" "), category: (r) => r.cls, evidence: () => "record", sha: "snapshot_sha256", source: "source_file", stored: (r) => r.snapshot_row }, // prettier-ignore
  "surveillance-technology": { file: "surveillance-tech-pilot/evidence.csv", ids: (r) => [r.agenda_item_id], category: (r) => r.cls, evidence: () => "record", sha: "snapshot_sha256", source: "source_file", stored: (r) => r.snapshot_row }, // prettier-ignore
};

const cited = new Set(
  Object.values(PILOTS).flatMap((p) => table(p.file).flatMap((r) => p.ids(r).map(String))),
);
// Every hit of the pilots' terms was read by the pilots up to this item id and time. A kept item
// keeps its class; any other hit was read and left out. Later or changed items are read again.
const PILOT_LAST_ITEM = 922422;
const PILOT_TIME = "2026-12-04";
const searches = new Map(topics.map((t) => [t.id, compileSearch(t.search)]));
const { items, searched } = await readExport(
  dir,
  (i) => cited.has(i.item_id) || [...searches.values()].some((s) => matchSearch(s, i) !== null),
);
const live = new Map(items.map((i) => [i.item_id, i]));

/** A search snippet cut mid-word loses its first and last piece; what is left is still exact. */
const whole = (q) => (q.length < 195 ? q : oneLine(q).split(" ").slice(1, -1).join(" "));

for (const topic of topics.filter((t) => !only || t.id === only)) {
  const p = PILOTS[topic.id];
  const rows = table(p.file).map((r) => {
    const ids = p.ids(r).map(Number);
    const now = ids.map((i) => live.get(String(i))).filter(Boolean);
    // The newest meeting with a recorded outcome, else the newest: what the row reports.
    const main = [...now].sort((a, b) => (a.outcome ? 1 : 0) - (b.outcome ? 1 : 0) || (a.meeting.meeting_date < b.meeting.meeting_date ? -1 : 1)).at(-1); // prettier-ignore
    const quote = screenTitle(topic.id === "data-centers" ? whole(oneLine(r.quote)) : oneLine(r.quote)).masked; // prettier-ignore
    const status = r.record_status ?? "";
    const outcome = topic.id === "data-centers" ? (PASSED.test(status) ? "passed" : FAILED.test(status) ? "failed" : null) : (main?.outcome || r.outcome || null); // prettier-ignore
    const category = p.category(r);
    const evidence = p.evidence(r);
    const hold = evidence === "partial" ? "not_word_for_word" : ids.length && !now.length ? "not_in_public_data" : null; // prettier-ignore
    const amounts = dollarAmounts(quote);
    const detail = facetsOf(topic.facets, quote);
    if (r.recipient_stated || r.recipient) detail.recipient = screenTitle(r.recipient_stated || r.recipient).masked; // prettier-ignore
    if (r.settlement_share_stated) detail.settlement_share = `${r.settlement_share_stated}%`;
    if (r.term_stated) detail.term = r.term_stated;
    if (r.jobs_stated) detail.jobs = r.jobs_stated;
    const label = topic.categories[category];
    return {
      id: r.row_id, topic: topic.id, gov_id: r.gov_id, government: r.government, state: r.state,
      population: Number(r.population) || null, date: r.date, body: oneLine(main?.meeting.body ?? r.body) || null, platform: r.platform,
      category, title: topic.id === "data-centers" ? screenTitle(oneLine(r.item)).masked : detail.technology ? `${detail.technology}: ${label.toLowerCase()}` : label,
      detail, outcome, outcome_text: oneLine(topic.id === "data-centers" ? status : main?.action || r.action) || null,
      outcome_basis: outcome ? "platform" : null,
      amount_usd: amounts.length ? Math.max(...amounts) : null, amounts, quote,
      record_url: r.evidence, source_url: r[p.source] || null, sha256: r[p.sha] || null,
      stored_copy: Number(p.stored(r)) || null, item_ids: ids,
      dates: [...new Set((r.meeting_dates ?? r.date).split(" "))].sort(),
      matter_key: main ? matterKey(main) : `${r.gov_id}:row:${r.row_id}`,
      evidence, status: hold ? "held" : "shown", hold_reason: hold, added_on: "2026-12-03",
    }; // prettier-ignore
  });
  const out = join(HERE, topic.id);
  if (!existsSync(out)) mkdirSync(out);
  writeFileSync(join(out, "rows.json"), rowsFile(topic, asOf, rows, rows.length));
  writeFileSync(join(out, "meta.json"), metaFile(topic, { asOf, rows, searched, checks: null }));
  const judgements = new Map();
  if (topic.id !== "data-centers")
    for (const r of rows)
      for (const id of r.item_ids)
        judgements.set(id, { item_id: id, hash: "", decision: "keep", category: r.category, by: "pilot", reason: "" }); // prettier-ignore
  // The tax pilot listed one item per merged matter; its other kept items keep that class.
  if (topic.id === "tax-incentives") {
    const cls = new Map(rows.flatMap((r) => r.item_ids.map((i) => [i, r.category])));
    const rowCategory = new Map(rows.map((r) => [r.id, r.category]));
    const add = (id, category) => {
      if (category && !judgements.has(id)) judgements.set(id, { item_id: id, hash: "", decision: "keep", category, by: "pilot", reason: "" }); // prettier-ignore
    };
    for (const c of table("tax-incentives-pilot/candidates.csv"))
      for (const id of c.all_item_ids.split(/\D+/).filter(Boolean)) add(Number(id), cls.get(Number(c.agenda_item_id))); // prettier-ignore
    for (const t of table("tax-incentives-pilot/rerun_triage.csv")) {
      const old = /first-pass row (ti-\d+)/.exec(t.note ?? "")?.[1];
      add(Number(t.agenda_item_id), old ? rowCategory.get(old) : t.decision === "keep" ? cls.get(Number(t.candidate_item_id)) : null); // prettier-ignore
    }
  }
  // The data-center pilot kept one row per government and class, so every item it did not drop is
  // read again: the tracker has one row per matter.
  const dcDrop = new Set(table("datacenter-pilot/rerun_reading.csv").filter((r) => r.reading === "drop").map((r) => r.agenda_item_id)); // prettier-ignore
  for (const i of items) {
    if (Number(i.item_id) > PILOT_LAST_ITEM || i.updated_at > PILOT_TIME) continue;
    if (matchSearch(searches.get(topic.id), i) === null) continue;
    const id = Number(i.item_id);
    const j = judgements.get(id);
    if (j) j.hash = contentHash(i);
    else if (topic.id !== "data-centers" || dcDrop.has(i.item_id))
      judgements.set(id, { item_id: id, hash: contentHash(i), decision: "drop", category: "", by: "pilot", reason: "read and left out by the pilot" }); // prettier-ignore
  }
  writeFileSync(join(out, "judgements.csv"), judgementsFile(judgements));
  const c = countRows(rows);
  process.stdout.write(`${topic.id}: ${c.rows} shown, ${c.held_rows} held, ${c.governments} governments\n`); // prettier-ignore
}
