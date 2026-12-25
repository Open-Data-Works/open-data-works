// The public /accuracy page: every measured accuracy claim on one page, generated from the
// benchmark files (docs/benchmarks/*.json, the same inputs as release/v1/TRUST.md) plus a small
// checked-in registry for results that exist only as a written benchmark (ACCURACY_EXTRAS).
// Nothing is typed into HTML by hand: scripts/release-v1-docs.mjs writes
// workers/site/public/accuracy.html from renderAccuracyPage, and a test fails when it is stale.

import { AGENDA_PDF_CHECK, AGENDA_PDF_FAULT_NOTE } from "./agenda-crosscheck.js";
import { SCREEN_MODE } from "./screen-mode.js";
import { ACCURACY_MIN_JUDGED, accuracyBenchmarksOf, type AccuracyBenchmark } from "./release-v1.js";
import { wilson } from "./trust.js";
import { SITE_FOOTER_HTML, SITE_HEAD_FONTS_HTML, SITE_HEADER_HTML } from "./site-chrome.js";

export const ACCURACY_REPO_BLOB = "https://github.com/Open-Data-Works/open-data-works/blob/main";

/**
 * How a result stands against its bar. `pass` only when the 95% interval's lower bound clears it,
 * on at least ACCURACY_MIN_JUDGED judged rows; `few` when fewer were judged and the point estimate
 * meets the bar.
 */
export type AccuracyStatus = "pass" | "beta" | "few" | "below" | "spot" | "unjudged";

/** Lower bound of the 95% Wilson interval in percent, unrounded (wilson() rounds to one decimal). */
function wilsonLow(k: number, n: number): number {
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return (100 * (centre - spread)) / d;
}

export function accuracyStatus(b: {
  correct: number;
  judged: number;
  bar: number | null;
}): AccuracyStatus {
  if (b.judged === 0) return "unjudged";
  if (b.bar === null) return "spot";
  if (b.correct > b.judged) return "below";
  if ((b.correct / b.judged) * 100 < b.bar * 100) return "below";
  if (b.judged < ACCURACY_MIN_JUDGED) return "few";
  return wilsonLow(b.correct, b.judged) >= b.bar * 100 ? "pass" : "beta";
}

const STATUS_TEXT: Record<AccuracyStatus, string> = {
  pass: "Passes",
  beta: "Beta: point estimate meets the bar, interval does not",
  few: `Too few judged (fewer than ${ACCURACY_MIN_JUDGED}): point estimate meets the bar, not yet gated`,
  below: "Below the bar",
  spot: "Spot check, not gated",
  unjudged: "Nothing could be judged",
};

/** A result that exists only as a written benchmark (markdown), registered with its counts. */
export interface AccuracyExtra {
  id: string;
  group: string;
  scope: string;
  measure: string;
  sample: string;
  checked_on: string;
  correct: number;
  judged: number;
  why: string;
  /** Path under docs/benchmarks. */
  file: string;
  /** Text that file must contain, so the counts here cannot drift from it. */
  quote: string;
}

/** The bar the registered results are measured against (the standing 95%). */
export const ACCURACY_EXTRA_BAR = 0.95;

export const ACCURACY_EXTRAS: readonly AccuracyExtra[] = [
  {
    id: "name-screen-rules-v2",
    group: "Private-name screen",
    scope: `Rule screen (names-v2, ${SCREEN_MODE === "full" ? "no longer used: titles show as published" : "an earlier version of the rules"}) masking private individuals' names in agenda item titles`,
    measure: "Share of the titles judged to hold a private name that the screen masked (recall)",
    sample:
      "Held-out titles from live agenda items; re-scored once after an independent review changed the rules, so no longer a pristine holdout",
    checked_on: "2026-12-15",
    correct: 70,
    judged: 118,
    why: "Below the 95% bar. Some private names can still appear and some public wording is masked; the judge was a model, not a human.",
    file: "agenda-name-screen-2026-12-15.md",
    quote: "70 of 118 private names masked",
  },
  {
    id: "name-screen-ai-pilot",
    group: "Private-name screen",
    scope:
      "AI reader (Workers AI) pilot for private names in agenda item titles; nothing applied to public titles",
    measure:
      "Share of the titles a model judged to hold a private name that the AI reader flagged (recall)",
    sample: "Fresh holdout of 1,214 judged titles, 71 private",
    checked_on: "2026-12-15",
    correct: 62,
    judged: 71,
    why: "A pilot. Recall is higher but precision is 41.6%, and no band clears the publishing gate (95% on at least 60 judged values), so none is published.",
    file: "name-screen-ai-pilot-2026-12-15.md",
    quote: "|  62 |  87 |   9 |",
  },
];

/** Earlier registered results, replaced by a later one above; listed so the change is visible. */
export const ACCURACY_EXTRAS_EARLIER: readonly {
  scope: string;
  checked_on: string;
  replaced_by: string;
  file: string;
}[] = [
  {
    scope: "Rule screen names-v1 (round 1) for private names in agenda item titles",
    checked_on: "2026-12-14",
    replaced_by: "agenda-name-screen-2026-12-15.md (rules names-v2)",
    file: "agenda-name-screen-2026-12-14.md",
  },
];

/** Fields the page says plainly have no measurement yet. */
export const ACCURACY_UNMEASURED: readonly { field: string; why: string; where: string }[] = [
  {
    field: "Agenda items read by an AI model (AgendaCenter agendas)",
    why: "No check has been run, so these values are not published.",
    where: ".claude/rules/ai-readers.md",
  },
];

const GROUP_ORDER = [
  "Official websites",
  "Civic essentials",
  "Meetings",
  "Agenda items",
  "Roll-call votes",
  "Town page numbers",
  "Private-name screen",
];

function groupOf(b: AccuracyBenchmark): string {
  if (b.dataset === "directory")
    return b.scope.startsWith("Civic essential:") ? "Civic essentials" : "Official websites";
  if (b.dataset === "meetings") return "Meetings";
  if (b.dataset === "agenda_items") return "Agenda items";
  if (b.dataset === "town_numbers") return "Town page numbers";
  return "Roll-call votes";
}

const esc = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pct1 = (k: number, n: number): string =>
  n === 0 ? "-" : `${(Math.round((k / n) * 1000) / 10).toFixed(1)}%`;
const bound = (x: number): string => (x === 0 || x === 100 ? String(x) : x.toFixed(1));
const fileUrl = (file: string): string =>
  esc(`${ACCURACY_REPO_BLOB}/docs/benchmarks/${encodeURIComponent(file)}`);

interface Row {
  group: string;
  file: string;
  scope: string;
  measure: string;
  sample: string;
  checked_on: string;
  correct: number;
  judged: number;
  drawn: number | null;
  bar: number | null;
  status: AccuracyStatus;
  note: string | undefined;
}

function rowHtml(r: Row): string {
  const ci = wilson(r.correct, r.judged);
  return (
    `<tr class="s-${r.status}"><th scope="row">${esc(r.scope)}<br><span class="sub">${esc(r.measure)}</span></th>` +
    `<td>${esc(r.sample)}<br><span class="sub">${esc(r.checked_on)}</span></td>` +
    `<td>${r.correct} / ${r.judged}${r.drawn !== null && r.drawn > r.judged ? `<br><span class="sub">${r.drawn - r.judged} of ${r.drawn} drawn not judged</span>` : ""}</td><td>${pct1(r.correct, r.judged)}</td>` +
    `<td>${ci ? `${bound(ci.low)}–${bound(ci.high)}%` : "-"}</td>` +
    `<td>${r.bar === null ? "-" : `${Math.round(r.bar * 100)}%`}</td>` +
    `<td><b>${esc(STATUS_TEXT[r.status])}</b>${r.note ? `<br><span class="sub">${esc(r.note)}</span>` : ""}</td>` +
    `<td><a href="${fileUrl(r.file)}" rel="noopener noreferrer">${esc(r.file)}</a></td></tr>`
  );
}

const THEAD =
  '<thead><tr><th scope="col">What was checked</th><th scope="col">Sample</th>' +
  '<th scope="col">Correct / judged</th><th scope="col">Accuracy</th>' +
  '<th scope="col">95% interval</th><th scope="col">Bar</th><th scope="col">Result</th>' +
  '<th scope="col">Benchmark file</th></tr></thead>';

/**
 * The /accuracy page. `benchmarks` are the files of docs/benchmarks (name and parsed JSON); files
 * that hold no accuracy result are skipped. A result with `superseded_by` is listed under "Earlier
 * results", never as the current one.
 */
export function renderAccuracyPage(benchmarks: readonly { file: string; json: unknown }[]): string {
  const all = benchmarks
    .flatMap((f) => accuracyBenchmarksOf(f.json).map((b) => ({ file: f.file, b })))
    .sort((x, y) => x.file.localeCompare(y.file));
  const toRow = ({ file, b }: { file: string; b: AccuracyBenchmark }): Row => ({
    group: groupOf(b),
    file,
    scope: b.scope,
    measure: b.measure,
    sample: b.sample,
    checked_on: b.checked_on,
    correct: b.correct,
    judged: b.judged,
    drawn: b.drawn,
    bar: b.bar,
    status: accuracyStatus(b),
    note: b.notes,
  });
  const current = all.filter(({ b }) => !b.superseded_by).map(toRow);
  const earlier = all.filter(({ b }) => b.superseded_by);
  const extras: Row[] = ACCURACY_EXTRAS.map((e) => ({
    group: e.group,
    file: e.file,
    scope: e.scope,
    measure: e.measure,
    sample: e.sample,
    checked_on: e.checked_on,
    correct: e.correct,
    judged: e.judged,
    drawn: null,
    bar: ACCURACY_EXTRA_BAR,
    status: accuracyStatus({ correct: e.correct, judged: e.judged, bar: ACCURACY_EXTRA_BAR }),
    note: e.why,
  }));
  const rows = [...current, ...extras];
  const body: string[] = [];
  for (const g of GROUP_ORDER) {
    const gr = rows.filter((r) => r.group === g);
    if (gr.length === 0) continue;
    body.push(
      `<h2 id="${g.toLowerCase().replace(/[^a-z]+/g, "-")}">${esc(g)}</h2>`,
      '<div class="tw"><table class="acc">',
      THEAD,
      `<tbody>${gr.map(rowHtml).join("")}</tbody></table></div>`,
    );
  }
  const earlierItems = [
    ...earlier.map(
      ({ file, b }) =>
        `<li>${esc(b.scope)}: ${b.correct} / ${b.judged} (${pct1(b.correct, b.judged)}, ${esc(b.checked_on)}), replaced by <code>${esc(b.superseded_by ?? "")}</code>. ` +
        `<a href="${fileUrl(file)}" rel="noopener noreferrer">${esc(file)}</a></li>`,
    ),
    ...ACCURACY_EXTRAS_EARLIER.map(
      (e) =>
        `<li>${esc(e.scope)} (${esc(e.checked_on)}), replaced by <code>${esc(e.replaced_by)}</code>. ` +
        `<a href="${fileUrl(e.file)}" rel="noopener noreferrer">${esc(e.file)}</a></li>`,
    ),
  ];
  const earlierHtml =
    earlierItems.length === 0
      ? ""
      : [
          '<h2 id="earlier">Earlier results, replaced</h2>',
          "<p>Where a later check measured the same thing, the page above shows the later one. These are kept so the change is visible.</p>",
          '<ul class="ol">',
          ...earlierItems,
          "</ul>",
        ].join("\n");
  const unmeasured = [
    '<h2 id="not-measured">Not measured yet</h2>',
    '<ul class="ol">',
    ...ACCURACY_UNMEASURED.map(
      (u) =>
        `<li><b>${esc(u.field)}.</b> ${esc(u.why)} <a href="${ACCURACY_REPO_BLOB}/${u.where}" rel="noopener noreferrer">${esc(u.where)}</a></li>`,
    ),
    `<li><b>What an agenda item's outcome means.</b> The outcome is the result of the recorded motion, not of the item: a motion to deny that passes is “passed”. Where the platform gives no clear result, we read the recorded action or the votes instead; the bulk file's <code>outcome_from</code> column says so. Our checks compare it with the platform's own flag. The bulk file's <code>outcome_reading</code> column marks such items from the action's wording. <a href="${ACCURACY_REPO_BLOB}/docs/audits/agenda-outcome-2026-12-23/README.md" rel="noopener noreferrer">What we found on 2026-12-23</a></li>`,
    "<li><b>CivicClerk agenda items whose meeting does not match its agenda as a whole.</b> The CivicClerk item and vote checks above were drawn from meetings that match. The files now hold the others too, each with an <code>agenda_check</code> label; a first check of 160 of them asked only whether they are on the printed agenda (156 are).</li>",
    `<li><b>AgendaCenter agenda items.</b> Read from agenda PDFs by our own rules (<code>agenda_check</code> is <code>read_from_pdf</code>). In a blind check of ${AGENDA_PDF_CHECK.checkedOn}, ${AGENDA_PDF_CHECK.itemsRight} of ${AGENDA_PDF_CHECK.items} items were right and ${AGENDA_PDF_CHECK.agendasComplete} of ${AGENDA_PDF_CHECK.agendas} agendas missed no item of business. ${AGENDA_PDF_FAULT_NOTE}. These are the items we could read; the agenda may list more. <a href="${ACCURACY_REPO_BLOB}/${AGENDA_PDF_CHECK.source}" rel="noopener noreferrer">The check</a></li>`,
    "<li><b>Other fields.</b> A check covers only the fields named in its row. Agenda item section headings on the vendor-platform check, CivicClerk item outcomes apart from the votes sample, eScribe agenda links (they answer 403 to our crawler), meeting titles and types, matter fields, item types and topics have no check yet.</li>",
    "</ul>",
  ].join("\n");
  const title = "Accuracy · Open Data Works";
  const desc =
    "Every measured accuracy claim for the Open Data Works directory: what was checked, the seeded sample, the result with its 95% interval, the bar, and a link to the benchmark file.";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <title>${title}</title>
    <meta name="description" content="${esc(desc)}" />
    <link rel="canonical" href="https://opendataworks.org/accuracy" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Open Data Works" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${esc(desc)}" />
    <meta property="og:url" content="https://opendataworks.org/accuracy" />
    <meta property="og:image" content="https://opendataworks.org/og.png" />
    <meta property="og:image:alt" content="Open Data Works: find any U.S. local government." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${esc(desc)}" />
    <meta name="twitter:image" content="https://opendataworks.org/og.png" />
    ${SITE_HEAD_FONTS_HTML}
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body data-page="accuracy">
    <!-- Generated by projects/gap-map/scripts/release-v1-docs.mjs from docs/benchmarks. Do not edit the numbers by hand; change the benchmark file and regenerate. -->
    <a class="skip" href="#main">Skip to main content</a>
    <div class="wrap wide">
      ${SITE_HEADER_HTML}
      <main id="main" class="doc" tabindex="-1">
        <h1 class="page">Accuracy</h1>
        <p class="lead">What we measured, how, and where it falls short. Failures are listed with the passes.</p>
        <p>Questions answered from this data, with their own checks, are on the <a href="/findings">Findings page</a>.</p>
        <h2 id="how">How to read this</h2>
        <ul class="ol">
          <li>Each result is a seeded random sample of stored rows, each compared with an official source or the platform record, by a person or, where a row says so, by a script or a model. Accuracy is correct / judged; rows that could not be judged are left out.</li>
          <li>The interval is the 95% Wilson score interval. A result <b>passes</b> only when the whole interval is at or above the bar (95%; 97% for websites). A point estimate above the bar with a lower bound below it is <b>beta</b>: promising, not proven. A result needs at least ${ACCURACY_MIN_JUDGED} judged rows to pass or be beta; with fewer it is <b>too few judged</b>, unless its point estimate is already below the bar.</li>
          <li>Where two checks measured the same thing, the latest is shown and the earlier one is listed at the end.</li>
          <li>Numbers are generated from the benchmark file linked beside them. The two name-screen results exist only as written reports, so their counts are registered in the code and a test checks each against its report.</li>
        </ul>
        ${body.join("\n        ")}
        ${earlierHtml}
        ${unmeasured}
      </main>
      ${SITE_FOOTER_HTML}
    </div>
    <script type="module" src="/pages.js"></script>
  </body>
</html>
`;
}
