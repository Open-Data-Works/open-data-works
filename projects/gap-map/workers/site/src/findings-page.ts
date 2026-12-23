import {
  FINDINGS,
  SITE_FOOTER_HTML,
  SITE_HEAD_FONTS_HTML,
  SITE_HEADER_HTML,
  type Finding,
  type FindingSample,
  type FindingTable,
  type PublishedTopic,
  publishedTopics,
} from "@gap-map/core";
import { esc } from "./html.js";
import { TOPICS_FILE, TOPICS_PATH, topicList } from "./topics-page.js";

/**
 * The /findings page, rendered from the checked-in registry (core/src/findings.ts). A later round
 * adds a registry entry, not HTML. Every string from the registry is escaped; the page works
 * without JavaScript (pages.js only adds the header, footer and the usual page-view beacon).
 */

export const FINDINGS_PATH = "/findings";

function table(t: FindingTable): string {
  return `<div class="tw"><table><caption class="sm">${esc(t.caption)}</caption><thead><tr>${t.columns
    .map((c) => `<th scope="col">${esc(c)}</th>`)
    .join("")}</tr></thead><tbody>${t.rows
    .map(
      (r) =>
        `<tr>${r.map((c, i) => (i === 0 ? `<th scope="row">${esc(c)}</th>` : `<td>${esc(c)}</td>`)).join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;
}

function sampleLine(s: FindingSample): string {
  const pct = ((s.agree / s.n) * 100).toFixed(1);
  return `${s.agree} of ${s.n} agreed with the source (${pct}%); Wilson 95% interval ${s.wilson95[0]}% to ${s.wilson95[1]}%; seed ${s.seed}.`;
}

function finding(f: Finding): string {
  return `<section class="finding" id="${esc(f.id)}" aria-labelledby="${esc(f.id)}-q">
<h2 id="${esc(f.id)}-q">${esc(f.question)}</h2>
<p class="lead">${esc(f.answer)}</p>
<p class="sm">Data read ${esc(f.readAt)}.${f.period ? ` ${esc(f.period)}` : ""}</p>
<h3>Key numbers</h3>
<ul class="ol">${f.keyNumbers.map((k) => `<li><b>${esc(k.label)}:</b> ${esc(k.value)}</li>`).join("")}</ul>
${(f.tables ?? []).map(table).join("")}
<h3>Who is in this number</h3>
<p>${esc(f.coverage)}</p>
<h3>Caveats</h3>
<ul class="ol">${f.caveats.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
<h3>Hand check</h3>
<p>${esc(sampleLine(f.sample))}</p>
<p class="sm">${esc(f.sample.method)}</p>
${
  f.secondSample
    ? `<p><b>${esc(f.secondSample.what)}:</b> ${esc(sampleLine(f.secondSample))}</p><p class="sm">${esc(f.secondSample.method)}</p>`
    : ""
}
<details class="card"><summary>The exact SQL</summary>
<p class="sm">Run read-only on our database; the table names are internal, not the public files' columns.</p>
<pre class="code"><code>${esc(f.sql)}</code></pre></details>
<h3>Reproduce it</h3>
<p>${esc(f.reproduce.summary)}</p>
<ol class="ol">${f.reproduce.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
</section>`;
}

/** The way in to the topic trackers; nothing while none is published. */
function topicsBlock(published: readonly PublishedTopic[]): string {
  if (!published.length) return "";
  return `<h2 id="topics">Topics</h2>
        <p>Lists you can search and download, one subject at a time. See <a href="${TOPICS_PATH}">all topics</a>.</p>
        ${topicList(published)}
        <h2>Questions</h2>`;
}

export function renderFindingsPage(
  findings: readonly Finding[] = FINDINGS,
  topics: readonly PublishedTopic[] = publishedTopics(TOPICS_FILE),
): string {
  const title = "Findings · Open Data Works";
  const desc =
    "Questions answered from the Open Data Works data, each with its coverage, caveats, hand check and the exact SQL.";
  const toc = findings
    .map((f) => `<li><a href="#${esc(f.id)}">${esc(f.question)}</a></li>`)
    .join("");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(desc)}" />
    <link rel="canonical" href="https://opendataworks.org${FINDINGS_PATH}" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Open Data Works" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(desc)}" />
    <meta property="og:url" content="https://opendataworks.org${FINDINGS_PATH}" />
    <meta property="og:image" content="https://opendataworks.org/og.png" />
    <meta property="og:image:alt" content="Open Data Works: find any U.S. local government." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(title)}" />
    <meta name="twitter:description" content="${esc(desc)}" />
    <meta name="twitter:image" content="https://opendataworks.org/og.png" />
    ${SITE_HEAD_FONTS_HTML}
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body data-page="findings">
    <a class="skip" href="#main">Skip to main content</a>
    <div class="wrap">
      ${SITE_HEADER_HTML}
      <main id="main" class="doc" tabindex="-1">
        <h1 class="page">Findings</h1>
        <p class="lead">Answers from the data we hold, with the limits stated and the work shown.</p>
        <p>
          Every finding says who is in the number, what it cannot tell you, how a seeded sample was
          checked against the original source, and the exact query. The meeting findings describe
          only the governments whose agendas we index, which are not a random sample of U.S.
          governments. See <a href="/about">About and methods</a> and <a href="/data">Data</a> for the
          files to check them against, and the <a href="/accuracy">Accuracy page</a> for how well
          each field of the directory itself was measured.
        </p>
        ${topicsBlock(topics)}
        <nav class="toc" aria-label="On this page"><ol class="ol">${toc}</ol></nav>
${findings.map(finding).join("\n")}
      </main>
      ${SITE_FOOTER_HTML}
    </div>
    <script type="module" src="/pages.js"></script>
  </body>
</html>
`;
}
