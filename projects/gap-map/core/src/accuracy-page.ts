// The public /accuracy page: every measured accuracy claim on one page, generated from the
// benchmark files (docs/benchmarks/*.json, the same inputs as release/v1/TRUST.md) plus a small
// checked-in registry for results that exist only as a written benchmark (ACCURACY_EXTRAS).
// Nothing is typed into HTML by hand: scripts/release-v1-docs.mjs writes
// workers/site/public/accuracy.html from renderAccuracyPage, and a test fails when it is stale.

import { accuracyBenchmarksOf, type AccuracyBenchmark } from "./release-v1.js";
import { wilson } from "./trust.js";

export const ACCURACY_REPO_BLOB = "https://github.com/Open-Data-Works/open-data-works/blob/main";

/** How a result stands against its bar. `pass` only when the 95% interval's lower bound clears it. */
export type AccuracyStatus = "pass" | "beta" | "below" | "spot";

export function accuracyStatus(b: {
  correct: number;
  judged: number;
  bar: number | null;
}): AccuracyStatus {
  if (b.bar === null) return "spot";
  const ci = wilson(b.correct, b.judged);
  if (!ci) return "below";
  if (ci.low >= b.bar * 100) return "pass";
  return (b.correct / b.judged) * 100 >= b.bar * 100 ? "beta" : "below";
}

const STATUS_TEXT: Record<AccuracyStatus, string> = {
  pass: "Passes",
  beta: "Beta: point estimate meets the bar, interval does not",
  below: "Below the bar",
  spot: "Spot check, not gated",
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
    scope: "Rule screen (names-v2) masking private individuals' names in agenda item titles",
    measure: "Share of the titles judged to hold a private name that the screen masked (recall)",
    sample: "Held-out titles from live agenda items, scored after the rules were frozen",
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
      "Share of the titles judged to hold a private name that the AI reader flagged (recall)",
    sample: "Fresh holdout of 1,214 judged titles, 71 private",
    checked_on: "2026-12-15",
    correct: 62,
    judged: 71,
    why: "A pilot. Recall is higher but precision is 41.6%, and no band clears the publishing gate (95% on at least 60 judged values), so none is published.",
    file: "name-screen-ai-pilot-2026-12-15.md",
    quote: "87.3% (77.6-93.2)",
  },
];

/** Fields the page says plainly have no measurement yet. */
export const ACCURACY_UNMEASURED: readonly { field: string; why: string; where: string }[] = [
  {
    field: "Agenda items read by an AI model (AgendaCenter agendas)",
    why: "No hand check has been run, so these values are not published.",
    where: ".claude/rules/ai-readers.md",
  },
];

const GROUP_ORDER = [
  "Official websites",
  "Civic essentials",
  "Meetings",
  "Agenda items",
  "Roll-call votes",
  "Private-name screen",
];

function groupOf(b: AccuracyBenchmark): string {
  if (b.dataset === "directory")
    return b.scope.startsWith("Civic essential:") ? "Civic essentials" : "Official websites";
  if (b.dataset === "meetings") return "Meetings";
  if (b.dataset === "agenda_items") return "Agenda items";
  return "Roll-call votes";
}

const esc = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pct1 = (k: number, n: number): string =>
  n === 0 ? "-" : `${(Math.round((k / n) * 1000) / 10).toFixed(1)}%`;
const bound = (x: number): string => (x === 0 || x === 100 ? String(x) : x.toFixed(1));
const fileUrl = (file: string): string => `${ACCURACY_REPO_BLOB}/docs/benchmarks/${file}`;

interface Row {
  group: string;
  file: string;
  scope: string;
  measure: string;
  sample: string;
  checked_on: string;
  correct: number;
  judged: number;
  bar: number | null;
  status: AccuracyStatus;
  note: string | undefined;
}

function rowHtml(r: Row): string {
  const ci = wilson(r.correct, r.judged);
  return (
    `<tr class="s-${r.status}"><th scope="row">${esc(r.scope)}<br><span class="sub">${esc(r.measure)}</span></th>` +
    `<td>${esc(r.sample)}<br><span class="sub">${esc(r.checked_on)}</span></td>` +
    `<td>${r.correct} / ${r.judged}</td><td>${pct1(r.correct, r.judged)}</td>` +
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
  const earlierHtml =
    earlier.length === 0
      ? ""
      : [
          '<h2 id="earlier">Earlier results, replaced</h2>',
          "<p>Where a later check measured the same thing, the page above shows the later one. These are kept so the change is visible.</p>",
          '<ul class="ol">',
          ...earlier.map(
            ({ file, b }) =>
              `<li>${esc(b.scope)}: ${b.correct} / ${b.judged} (${pct1(b.correct, b.judged)}, ${esc(b.checked_on)}), replaced by <code>${esc(b.superseded_by ?? "")}</code>. ` +
              `<a href="${fileUrl(file)}" rel="noopener noreferrer">${esc(file)}</a></li>`,
          ),
          "</ul>",
        ].join("\n");
  const unmeasured = [
    '<h2 id="not-measured">Not measured yet</h2>',
    '<ul class="ol">',
    ...ACCURACY_UNMEASURED.map(
      (u) =>
        `<li><b>${esc(u.field)}.</b> ${esc(u.why)} <a href="${ACCURACY_REPO_BLOB}/${u.where}" rel="noopener noreferrer">${esc(u.where)}</a></li>`,
    ),
    "<li><b>Other fields.</b> A check covers only the fields named in its row. Meeting titles and types, matter fields and item topics have no hand check yet.</li>",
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
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body data-page="accuracy">
    <!-- Generated by projects/gap-map/scripts/release-v1-docs.mjs from docs/benchmarks. Do not edit the numbers by hand; change the benchmark file and regenerate. -->
    <a class="skip" href="#main">Skip to main content</a>
    <div class="wrap wide">
      <header class="top" id="topbar">
        <a href="/" class="word"><span class="mark" aria-hidden="true"></span>Open Data Works</a>
      </header>
      <main id="main" class="doc" tabindex="-1">
        <h1 class="page">Accuracy</h1>
        <p class="lead">What we measured, how, and where it falls short. Failures are listed with the passes.</p>
        <h2 id="how">How to read this</h2>
        <ul class="ol">
          <li>Each result is a seeded random sample of stored rows, each compared by hand with an official source. Accuracy is correct / judged; rows that could not be judged are left out.</li>
          <li>The interval is the 95% Wilson score interval. A result <b>passes</b> only when the whole interval is at or above the bar (95%; 97% for websites). A point estimate above the bar with a lower bound below it is <b>beta</b>: promising, not proven.</li>
          <li>Where two checks measured the same thing, the latest is shown and the earlier one is listed at the end.</li>
          <li>Every number here is generated from the benchmark file linked beside it.</li>
        </ul>
        ${body.join("\n        ")}
        ${earlierHtml}
        ${unmeasured}
      </main>
      <footer class="foot" id="foot">
        <p>
          <a href="/">Home</a> · <a href="/about">About</a> · <a href="/data">Data</a> ·
          <a href="/accuracy">Accuracy</a> · <a href="/contact">Contact</a> · <a href="/terms">Terms</a> ·
          <a href="/privacy">Privacy</a> · <a href="/accessibility">Accessibility</a> ·
          <a href="https://github.com/Open-Data-Works/open-data-works">Code</a>
        </p>
        <p>
          Code: Apache-2.0. Website list: CC0 1.0. Other data: CC BY 4.0.
          <a href="/data#license">Licenses</a>.
        </p>
        <p>
          Support: Open Data Works has one maintainer and no funding channel yet.
          <a href="/about#support">Support this work</a>.
        </p>
      </footer>
    </div>
    <script type="module" src="/pages.js"></script>
  </body>
</html>
`;
}
