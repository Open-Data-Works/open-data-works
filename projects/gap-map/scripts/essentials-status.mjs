#!/usr/bin/env node
// Prints layer 2's progress from GET /admin/essentials/status: per category, how many of the
// governments with a found website have a confirmed location (by count and by population) and why
// the others do not yet; optionally per state. No D1 access needed, only the admin key.
//
//   node projects/gap-map/scripts/essentials-status.mjs [--by state] [--json] [--api URL] [--secret-file PATH]
import { adminClient, option } from "./lib/admin.mjs";
import "./lib/polite.mjs"; // re-runs this script with the egress proxy flag when one is configured
import { withRetry } from "./lib/retry.mjs";
import { STATUS_CLASSES } from "../core/dist/index.js";

const args = process.argv.slice(2);
const call = adminClient(args);
const s = await withRetry("status", () => call("GET", "/admin/essentials/status"));
if (args.includes("--json")) {
  process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
  process.exit(0);
}

/** Sums the cells matching `keep` into {class: {n, pop}}. */
function tally(keep) {
  const t = Object.fromEntries(STATUS_CLASSES.map((c) => [c, { n: 0, pop: 0 }]));
  for (const cell of s.cells)
    if (keep(cell)) ((t[cell.cls].n += cell.n), (t[cell.cls].pop += cell.pop));
  return t;
}
const total = (t, key) => STATUS_CLASSES.reduce((a, c) => a + t[c][key], 0);
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : "0.0").padStart(5);
const short = {
  found: "found",
  confirmed_none: "no-site",
  not_found: "not-found",
  not_crawled: "uncrawled",
  blocked: "blocked",
  pending: "pending",
  unreadable: "unread",
  rejected: "rejected",
  none_found: "none",
  unresolved: "unres",
};
const header = (first) =>
  `${first.padEnd(18)} ${"found".padStart(7)} ${"%cnt".padStart(5)} ${"%pop".padStart(5)}  ` +
  STATUS_CLASSES.filter((c) => c !== "found")
    .map((c) => short[c].padStart(10))
    .join("");
const row = (label, t) => {
  const n = total(t, "n");
  const pop = total(t, "pop");
  return (
    `${label.padEnd(18)} ${String(t.found.n).padStart(7)} ${pct(t.found.n, n)} ${pct(t.found.pop, pop)}  ` +
    STATUS_CLASSES.filter((c) => c !== "found")
      .map((c) => String(t[c].n).padStart(10))
      .join("")
  );
};

const out = [
  `layer 2 — civic essentials at ${s.at}`,
  `governments with a found website: ${s.sites.total}, crawled: ${s.sites.crawled} ` +
    `(${pct(s.sites.crawled, s.sites.total).trim()}%)`,
  `crawls by access: ${s.crawls.map((c) => `${c.site_access} ${c.n}`).join(", ") || "none"}`,
  `locations by verdict: ${s.locations.map((l) => `${l.verdict} ${l.n}`).join(", ") || "none"}`,
  "",
  "by category (found = a confirmed location; cells count governments; %cnt and %pop are found / all):",
  header("category"),
];
const categories = [...new Set(s.cells.map((c) => c.category))].sort();
for (const c of categories)
  out.push(
    row(
      c,
      tally((x) => x.category === c),
    ),
  );
out.push(
  row(
    "all categories",
    tally(() => true),
  ),
);
if (option(args, "by", undefined) === "state") {
  out.push("", "by state (all categories together):", header("state"));
  for (const st of [...new Set(s.cells.map((c) => c.state))].sort())
    out.push(
      row(
        st,
        tally((x) => x.state === st),
      ),
    );
}
process.stdout.write(`${out.join("\n")}\n`);
