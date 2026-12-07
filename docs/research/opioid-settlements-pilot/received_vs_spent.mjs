#!/usr/bin/env node
// Received vs spent, per government: opioid settlement money a government received (from the
// payment files loaded into src_opioid_payments, migration 0031) next to the settlement
// decisions its 2026 agendas show (this pilot's evidence.csv). Writes received_vs_spent.csv.
//
// The "received" side comes from one of:
//   --received-json PATH   rows exported from D1 with received.sql (the canonical source once
//                          the files are loaded), or
//   --from-files DIR       the raw payment files (as stored in R2), parsed with the same core
//                          functions the loader uses and matched offline against
//                          DIR/govs-<STATE>.json (active governments, from GET /admin/governments).
//                          Used before the live load; the D1 export must give the same rows.
// --agenda-governments PATH: JSON {state: [government ids]} of governments with agenda items
// loaded (the agenda-governments query in received.sql), so a government with a payment record
// and no decision can say whether ODW has its agendas at all.
//
//   node docs/research/opioid-settlements-pilot/received_vs_spent.mjs \
//       --from-files <dir> --agenda-governments <path>
//
// Needs the built core (pnpm turbo build --filter=@gap-map/core) for --from-files, plus `unzip`
// and `pdftotext`.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

/** The payment files --from-files reads, by source id (file names as stored in R2). */
const FILES = {
  opioid_mn_ag_payments: { state: "MN", file: "Opioids_Payments_202603.XLSX" },
  opioid_ny_ag_initial_payments: { state: "NY", file: "initial-payments.html" },
  opioid_oh_distributor_payment1: {
    state: "OH",
    file: "Payment-1-Breakdown-for-Distributor-Agreement-2022.06.23-FINAL-FOR-PAYMENT.pdf",
  },
};

/**
 * What each file's "received" amounts cover. NY and OH are one early round each, so their sums
 * are a floor on what the government has received, not its total.
 */
/** Sources whose received amounts are every round received so far, not one early round. */
const COMPLETE = new Set(["opioid_mn_ag_payments"]);

const COVERS = {
  opioid_mn_ag_payments:
    "MN AG: every round of 9 settlements the AG marks received, through March 2026",
  opioid_ny_ag_initial_payments: "NY AG: Distributors year 1 only (April 2022)",
  opioid_oh_distributor_payment1: "OH: Distributors payment 1 only (June 2022)",
};

async function receivedFromFiles(dir) {
  const core = await import("../../../projects/gap-map/core/dist/index.js");
  const out = [];
  for (const [source, { state, file }] of Object.entries(FILES)) {
    const path = join(dir, file);
    let rows;
    if (source === "opioid_mn_ag_payments") {
      const m = (member) =>
        execFileSync("unzip", ["-p", path, member], { maxBuffer: 1e9 }).toString();
      const shared = m(core.XLSX_MEMBERS.sharedStrings);
      const styles = m(core.XLSX_MEMBERS.styles);
      const sheets = core
        .xlsxSheetMembers(m(core.XLSX_MEMBERS.workbook), m(core.XLSX_MEMBERS.rels))
        .map((s) => core.readXlsxSheet(s.name, m(s.member), shared, styles));
      rows = core.parseMnPayments(sheets);
    } else if (source === "opioid_ny_ag_initial_payments") {
      rows = core.parseNyInitialPayments(readFileSync(path, "utf8"));
    } else {
      const text = execFileSync("pdftotext", ["-layout", path, "-"], { maxBuffer: 1e9 }).toString();
      rows = core.parseOhioPayment1(text).rows;
    }
    const govs = JSON.parse(readFileSync(join(dir, `govs-${state}.json`), "utf8"));
    const index = core.indexOpioidGovernments(govs);
    const types = new Map(govs.map((g) => [g.id, g.gov_type]));
    for (const r of rows) {
      const match = core.matchOpioidRecipient(r, index, types);
      out.push({
        ...r,
        source,
        government_id: match.status === "matched" ? match.governmentId : null,
      });
    }
  }
  return aggregate(out);
}

/** Same aggregation as received.sql: per government and source. */
function aggregate(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!r.government_id) continue;
    const k = `${r.government_id}|${r.source}`;
    const a = by.get(k) ?? {
      government_id: r.government_id,
      state: r.state,
      source: r.source,
      received_cents: 0,
      received_payments: 0,
      projected_cents: 0,
      last_received_round: null,
    };
    if (r.amount_kind === "projected") a.projected_cents += r.amount_cents;
    else {
      a.received_cents += r.amount_cents;
      a.received_payments += 1;
      if (r.round_date && (!a.last_received_round || r.round_date > a.last_received_round)) {
        a.last_received_round = r.round_date;
      }
    }
    by.set(k, a);
  }
  return [...by.values()];
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') ((field += '"'), i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") (row.push(field), (field = ""));
    else if (c === "\n") (row.push(field), rows.push(row), (row = []), (field = ""));
    else if (c !== "\r") field += c;
  }
  if (field || row.length) (row.push(field), rows.push(row));
  const [header, ...body] = rows;
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const dollars = (cents) => (cents === null ? "" : (cents / 100).toFixed(2));

const receivedJson = opt("received-json");
const fromFiles = opt("from-files");
if (!receivedJson && !fromFiles) {
  process.stderr.write("pass --received-json PATH or --from-files DIR\n");
  process.exit(2);
}
const received = receivedJson
  ? JSON.parse(readFileSync(receivedJson, "utf8"))
  : await receivedFromFiles(fromFiles);
const agendaPath = opt("agenda-governments");
const agendaGovs = agendaPath ? JSON.parse(readFileSync(agendaPath, "utf8")) : {};
const withAgendas = new Set(Object.values(agendaGovs).flat());
const statesWithPayments = new Set(Object.values(FILES).map((f) => f.state));

const evidence = parseCsv(readFileSync(join(HERE, "evidence.csv"), "utf8"));
const govs = new Map();
const gov = (id, state, name, population) => {
  if (!govs.has(id)) {
    govs.set(id, { id, state, name, population, received: [], decisions: [] });
  }
  const g = govs.get(id);
  g.name ||= name;
  g.population ||= population;
  return g;
};
for (const e of evidence) gov(e.gov_id, e.state, e.government, e.population).decisions.push(e);
for (const r of received) {
  gov(r.government_id, r.state, r.name ?? "", r.population ?? "").received.push(r);
}
// Names and populations for governments known only from a payment file.
if (fromFiles) {
  for (const st of statesWithPayments) {
    for (const g of JSON.parse(readFileSync(join(fromFiles, `govs-${st}.json`), "utf8"))) {
      if (!govs.has(g.id)) continue;
      govs.get(g.id).name ||= g.name;
      govs.get(g.id).population ||= g.population ?? "";
    }
  }
}

const out = [];
for (const g of govs.values()) {
  const rec = g.received;
  const spending = g.decisions.filter((d) => d.cls === "allocation");
  const withAmount = spending.filter((d) => d.amount_stated !== "");
  let limitedBy;
  if (rec.length > 0 && g.decisions.length > 0) {
    // NY and OH publish one 2022 round per government: the payment layer still limits the row.
    limitedBy = rec.every((r) => COMPLETE.has(r.source)) ? "none" : "partial_payment_record";
  } else if (rec.length === 0) {
    // In a state with a payment file, the government may still be listed under a name that does
    // not link (RECEIVED.md lists the two Ohio recipients left unlinked).
    limitedBy = statesWithPayments.has(g.state)
      ? "no_linked_payment_record"
      : "no_payment_file_for_state";
  } else limitedBy = withAgendas.has(g.id) ? "no_decision_in_agendas" : "no_agenda_data";
  const sum = (k) => (rec.length ? rec.reduce((n, r) => n + r[k], 0) : null);
  out.push({
    state: g.state,
    government: g.name,
    gov_id: g.id,
    population: g.population,
    received_in_loaded_files: dollars(sum("received_cents")),
    received_payments: rec.length ? sum("received_payments") : "",
    last_received_round:
      rec
        .map((r) => r.last_received_round)
        .filter(Boolean)
        .sort()
        .pop() ?? "",
    projected_not_received: dollars(sum("projected_cents")),
    payment_sources: rec
      .map((r) => r.source)
      .sort()
      .join(" "),
    received_covers: rec
      .map((r) => COVERS[r.source] ?? r.source)
      .sort()
      .join("; "),
    decisions_2026: g.decisions.length,
    spending_decisions_2026: spending.length,
    spending_decisions_with_amount: withAmount.length,
    spending_amount_stated_2026: withAmount.length
      ? withAmount.reduce((n, d) => n + Number(d.amount_stated), 0).toFixed(2)
      : "",
    decision_rows: g.decisions.map((d) => d.row_id).join(" "),
    limited_by: limitedBy,
  });
}
out.sort(
  (a, b) =>
    a.state.localeCompare(b.state) ||
    a.government.localeCompare(b.government) ||
    a.gov_id.localeCompare(b.gov_id),
);
const header = Object.keys(out[0]);
writeFileSync(
  join(HERE, "received_vs_spent.csv"),
  [header.join(","), ...out.map((r) => header.map((h) => csvCell(r[h])).join(","))].join("\n") +
    "\n",
);
const tally = {};
for (const r of out) tally[r.limited_by] = (tally[r.limited_by] ?? 0) + 1;
process.stdout.write(`${out.length} governments; limited_by ${JSON.stringify(tally)}\n`);
for (const r of out.filter((x) => x.limited_by === "none")) {
  process.stdout.write(
    `  ${r.state} ${r.government}: received $${r.received_in_loaded_files} (${r.payment_sources}); ` +
      `${r.decisions_2026} decisions, ${r.spending_decisions_2026} spending, $${r.spending_amount_stated_2026 || "0"} stated\n`,
  );
}
