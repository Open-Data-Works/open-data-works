import {
  AGENDA_TITLES_MAX,
  BLANK_FACET,
  SCREEN_MODE,
  SITE_FOOTER_HTML,
  SITE_HEADER_HTML,
  SITE_HEAD_FONTS_HTML,
  topicRowNotes,
  facetCounts,
  fillNames,
  filterTopicRows,
  outcomeWords,
  parseTopicFilter,
  publishedTopics,
  stateName,
  statedAmounts,
  topicAccuracy,
  topicCsv,
  topicDetailKeys,
  topicFacets,
  topicFilterQuery,
  topicNumbers,
  type PublishedTopic,
  type TopicFacet,
  type TopicFilter,
  type TopicRow,
  type TopicsFile,
  type TopicData,
  type TrackerTopic,
} from "@gap-map/core";
import topicsJson from "./data/topics.json";
import { esc } from "./html.js";

/**
 * The topic trackers: /topics, /topics/<slug> and /topics/<slug>.csv, rendered from the registry
 * (core/src/topics.ts) and the generated data file. Filters are a plain form in the address, so
 * search, paging and download all work without JavaScript. A topic that has not passed its check
 * is not in publishedTopics(), and every address of it answers with the site's 404 page.
 */

export const TOPICS_PATH = "/topics";
const ORIGIN = "https://opendataworks.org";
export const PAGE_SIZE = 25;

export const TOPICS_FILE = topicsJson as unknown as TopicsFile;

const fmt = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${fmt(n)} ${n === 1 ? one : many}`;
/** "2026-10-06" as "Oct 6, 2026". */
const day = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });

function shell(o: { title: string; desc: string; path: string; body: string }): string {
  const title = `${o.title} · Open Data Works`;
  const url = `${ORIGIN}${o.path}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(o.desc)}" />
    <link rel="canonical" href="${esc(url)}" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Open Data Works" />
    <meta property="og:title" content="${esc(title)}" />
    <meta property="og:description" content="${esc(o.desc)}" />
    <meta property="og:url" content="${esc(url)}" />
    <meta property="og:image" content="${ORIGIN}/og.png" />
    <meta property="og:image:alt" content="Open Data Works: find any U.S. local government." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(title)}" />
    <meta name="twitter:description" content="${esc(o.desc)}" />
    <meta name="twitter:image" content="${ORIGIN}/og.png" />
    ${SITE_HEAD_FONTS_HTML}
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body data-page="topics">
    <a class="skip" href="#main">Skip to main content</a>
    <div class="wrap">
      ${SITE_HEADER_HTML}
      <main id="main" class="doc" tabindex="-1">
${o.body}
      </main>
      ${SITE_FOOTER_HTML}
    </div>
    <script type="module" src="/pages.js"></script>
  </body>
</html>
`;
}

// ── Index ────────────────────────────────────────────────────────────────────────────────────

/** The published topics as a list: the index page and the block on /findings share it. */
export function topicList(published: readonly PublishedTopic[]): string {
  return `<ul class="res">${published
    .map(({ topic, data }) => {
      const n = topicNumbers(data);
      return `<li><a href="${TOPICS_PATH}/${esc(topic.slug)}"><b>${esc(topic.title)}</b><span class="meta">${esc(
        `${plural(n.items, "item")} in ${plural(n.governments, "government")}, as of ${day(data.meta.as_of)}`,
      )}</span></a></li>`;
    })
    .join("")}</ul>`;
}

export function renderTopicsIndex(published: readonly PublishedTopic[]): string {
  return shell({
    title: "Topics",
    desc: "What local governments put on their agendas, by topic, with the record's own words and a link to each one.",
    path: TOPICS_PATH,
    body: `<h1 class="page">Topics</h1>
<p class="lead">What local governments put on their agendas, one subject at a time.</p>
<p>Each topic lists the items we found in the meetings we read, with the record's own words and a link to it. Every row was read against the record by AI readers, and a sample was checked again. We do not read every government's meetings, so no topic is a complete count.</p>
${topicList(published)}
<p class="more">For questions answered from the wider data, see <a href="/findings">Findings</a>.</p>`,
  });
}

// ── One topic ────────────────────────────────────────────────────────────────────────────────

const option = (value: string, label: string, selected: boolean): string =>
  `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;

function filterForm(p: PublishedTopic, f: TopicFilter): string {
  const { topic, data } = p;
  const path = `${TOPICS_PATH}/${topic.slug}`;
  const byState = new Map<string, number>();
  for (const r of data.rows) byState.set(r.state, (byState.get(r.state) ?? 0) + 1);
  if (f.state && !byState.has(f.state)) byState.set(f.state, 0);
  const states = [...byState]
    .map(([code, n]) => ({ code, n, name: stateName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const facets = topicFacets(topic, data.meta).map((facet, i) => {
    const chosen = f.facets[i] ?? null;
    return `<label class="fld"><span>${esc(facet.label)}</span><select name="${esc(facet.key)}">${option("", "Any", chosen === null)}${facetCounts(
      data,
      facet,
    )
      .map((c) =>
        option(
          c.value || BLANK_FACET,
          `${facet.words(c.value)} (${fmt(c.items)})`,
          c.value === chosen,
        ),
      )
      .join("")}</select></label>`;
  });
  return `<form class="tfilter" method="get" action="${esc(path)}#items" role="search" aria-label="Filter the items">
<div class="row">
<label class="fld"><span>State</span><select name="state">${option("", "All states", f.state === "")}${states
    .map((s) => option(s.code, `${s.name} (${fmt(s.n)})`, s.code === f.state))
    .join("")}</select></label>
<label class="fld"><span>City, town or county</span><input type="search" name="place" value="${esc(f.place)}" maxlength="80" autocomplete="off" /></label>
<label class="fld"><span>Words in the item</span><input type="search" name="q" value="${esc(f.q)}" maxlength="80" autocomplete="off" /></label>
${facets.join("\n")}
</div>
<div class="actions"><button class="btn" type="submit">Show items</button>${
    topicFilterQuery(p, f) ? `<a href="${esc(path)}#items">Clear filters</a>` : ""
  }</div>
</form>`;
}

function item(topic: TrackerTopic, data: TopicData, r: TopicRow): string {
  const { categories, detail_labels } = data.meta;
  const place = `${r.government}, ${stateName(r.state)}`;
  const link = `${TOPICS_PATH}/${topic.slug}?id=${encodeURIComponent(r.id)}`;
  const kind = categories[r.category] ?? r.category;
  const tags = [kind, ...(topic.facet && r.detail[topic.facet] ? [r.detail[topic.facet]!] : [])];
  // Many descriptions only repeat the kind; show one that says more.
  const title = r.title.toLowerCase().includes(kind.toLowerCase()) ? "" : r.title;
  const amounts = statedAmounts(r.amounts);
  // The record's page for people, then the file the words were read from, when that is another one.
  const source =
    r.source_url && r.source_url !== r.url
      ? `<a href="${esc(r.source_url)}" rel="noopener noreferrer" aria-label="Data source for ${esc(place)}, ${esc(day(r.date))}">Data source</a> `
      : "";
  const facts = [
    outcomeWords(r),
    // The record named no technology, or no kind of tax break: say so, never guess it from a company.
    topic.facet && !r.detail[topic.facet]
      ? `${detail_labels[topic.facet] ?? topic.facet}: not named in the record`
      : "",
    ...topicDetailKeys(data)
      .filter((k) => k !== topic.facet && r.detail[k])
      .map((k) => `${detail_labels[k]}: ${r.detail[k]}`),
    amounts ? `Amount stated: ${amounts}` : "",
    r.also.length
      ? `Also at the meeting${r.also.length > 1 ? "s" : ""} of ${r.also.map(day).join("; ")}`
      : "",
  ].filter(Boolean);
  return `<li class="rpt titem" id="${esc(r.id)}">
<h3><a href="/g/${esc(r.gov_id)}">${esc(place)}</a></h3>
<p class="sm"><time datetime="${esc(r.date)}">${esc(day(r.date))}</time>${r.body ? ` · ${esc(r.body)}` : ""}</p>
<p class="tkind">${tags.map((t) => `<span class="tag t-none">${esc(t)}</span>`).join(" ")}</p>
${title ? `<p>${esc(title)}</p>\n` : ""}<blockquote>${esc(r.quote)}</blockquote>
<p class="sm">${esc(facts.join(" · "))}</p>
${topicRowNotes(r)
  .map((n) => `<p class="sm tnote">${esc(n)}</p>\n`)
  .join(
    "",
  )}<p class="tlinks"><a href="${esc(r.url)}" rel="noopener noreferrer" aria-label="Official record for ${esc(place)}, ${esc(day(r.date))}">Official record</a> ${source}<a href="${esc(link)}" aria-label="Link to item ${esc(r.id)}"><code>${esc(r.id)}</code></a></p>
</li>`;
}

function pager(p: PublishedTopic, f: TopicFilter, page: number, pages: number): string {
  if (pages < 2) return "";
  const query = topicFilterQuery(p, f);
  const to = (n: number, label: string, rel: string) =>
    `<a class="btn sec" rel="${rel}" href="${esc(
      `${TOPICS_PATH}/${p.topic.slug}?${query ? `${query}&` : ""}page=${n}#items`,
    )}">${label}</a>`;
  return `<nav class="actions" aria-label="Pages of items">${page > 1 ? to(page - 1, "Newer items", "prev") : ""}<span>Page ${fmt(page)} of ${fmt(pages)}</span>${page < pages ? to(page + 1, "Older items", "next") : ""}</nav>`;
}

const bullets = (items: readonly string[]): string =>
  `<ul class="ol">${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`;

/** "Legistar, CivicClerk and eScribe". */
const list = (words: readonly string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

function countsTable(data: TopicData, facet: TopicFacet): string {
  return `<div class="tw"><table><caption class="sm">Items found in the meetings we read, by ${esc(facet.label.toLowerCase())}</caption><thead><tr><th scope="col">${esc(facet.label)}</th><th scope="col">Items</th><th scope="col">Governments</th></tr></thead><tbody>${facetCounts(
    data,
    facet,
  )
    .map(
      (c) =>
        `<tr><th scope="row">${esc(facet.words(c.value))}</th><td class="num">${fmt(c.items)}</td><td class="num">${fmt(c.governments)}</td></tr>`,
    )
    .join("")}</tbody></table></div>`;
}

export function renderTopicPage(p: PublishedTopic, params: URLSearchParams): string {
  const { topic, data, check } = p;
  const { meta } = data;
  const { searched } = meta;
  const path = `${TOPICS_PATH}/${topic.slug}`;
  const n = topicNumbers(data);
  const acc = topicAccuracy(check);
  const f = parseTopicFilter(p, params);
  const query = topicFilterQuery(p, f);
  const rows = filterTopicRows(p, f);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const asked = Number(params.get("page") ?? "1");
  const page = Number.isInteger(asked) ? Math.min(pages, Math.max(1, asked)) : 1;
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const facets = topicFacets(topic, meta);
  const report = f.id ? `${ORIGIN}${path}?id=${encodeURIComponent(f.id)}` : `${ORIGIN}${path}`;
  const stat = (value: string, label: string) =>
    `<div class="stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
  return shell({
    title: topic.title,
    desc: topic.summary,
    path,
    body: `<p class="crumb"><a href="${TOPICS_PATH}">Topics</a></p>
<h1 class="page">${esc(topic.title)}</h1>
<p>${esc(topic.summary)}</p>
<div class="stats">
${stat(fmt(n.items), "items found in the meetings we read")}
${stat(fmt(n.governments), "governments with an item")}
${stat(fmt(n.states), n.states === 1 ? "state" : "states")}
${stat(`${acc.pct}%`, `right in our check of ${fmt(check.n)}`)}
</div>
<p class="sm">As of ${esc(day(meta.as_of))}. Meetings from ${esc(day(n.first))} to ${esc(day(n.last))}.${
      n.upcoming
        ? ` ${plural(n.upcoming, "item is", "items are")} on the agenda of a meeting that was still to come.`
        : ""
    }${
      data.matters < n.items
        ? ` The items are about ${plural(data.matters, "matter")}: one matter can come up at several meetings.`
        : ""
    }</p>
<p>We read ${esc(list(searched.platforms))}, the meeting portals of ${fmt(searched.governments)} governments, mostly larger places. See <a href="#where">where we looked</a>.</p>
<nav class="toc" aria-label="On this page"><a href="#items">Items</a> · <a href="#kinds">Counts</a> · <a href="#where">Where we looked</a> · <a href="#accuracy">Accuracy</a> · <a href="#download">Download</a> · <a href="#cite">Cite</a></nav>

<h2 id="items">Items</h2>
${filterForm(p, f)}
<p class="tcount" role="status"><b>${fmt(rows.length)}</b> ${rows.length === 1 ? "item" : "items"}${
      query ? " match" + (rows.length === 1 ? "es" : "") : ""
    }${pages > 1 ? `, newest first, ${fmt(PAGE_SIZE)} to a page` : ""}. ${
      rows.length
        ? `<a href="${esc(`${path}.csv${query ? `?${query}` : ""}`)}">Download ${query ? "these" : "all"} as CSV</a>`
        : ""
    }</p>
${
  rows.length
    ? `<ul class="rpts">${shown.map((r) => item(topic, data, r)).join("\n")}</ul>
${pager(p, f, page, pages)}`
    : `<p class="none">Nothing we found matches. That does not mean nothing happened there: we may not read that government's meetings. See <a href="#where">where we looked</a>.</p>`
}

<h2 id="kinds">Counts</h2>
${facets.map((x) => countsTable(data, x)).join("\n")}
${facets.length > 1 ? `<p class="sm">An item that names more than one is counted under each.</p>\n` : ""}
<h2 id="where">Where we looked</h2>
<p>${esc(meta.definition)}</p>
<p>We searched ${fmt(searched.items)} agenda items from ${fmt(searched.governments)} governments in ${fmt(searched.states)} states, home to ${fmt(searched.population)} people. Their meetings are on ${esc(list(searched.platforms))}.</p>
<h3>Where we did not look</h3>
<p>Governments that publish their meetings anywhere else, such as on their own website. Most small towns are in this group.${meta.missed ? ` ${esc(meta.missed)}` : ""}</p>
<h3>Read this before you use it</h3>
${bullets(meta.limits)}
${SCREEN_MODE === "full" ? "" : `<p>If you see a private person's name that we missed, please <a href="/contact">tell us</a> which item.</p>\n`}
<h2 id="accuracy">Accuracy</h2>
<p>${fmt(check.right)} of ${fmt(check.n)} items we checked again were right in every part (${acc.pct}%). AI readers did the checking. The 95% interval is ${acc.low}% to ${acc.high}%.</p>
<p>For each one we compared these with the official record: ${esc(list(check.checks))}.</p>
<p class="sm">Checked ${esc(day(check.checked_at))}, seed ${check.seed}. ${esc(check.method)}</p>
<p class="sm">Data file sha256: <code>${esc(data.data_sha256)}</code></p>

<h2 id="download">Download</h2>
<p><a class="btn" href="${esc(`${path}.csv`)}">Download all ${fmt(n.items)} as CSV</a></p>
<p class="sm">Free to reuse under <a href="/data#license">CC BY 4.0</a>.</p>

<h2 id="cite">Cite</h2>
<p>Open Data Works, “${esc(topic.title)}”, data as of ${esc(day(meta.as_of))}, ${ORIGIN}${esc(path)}. CC BY 4.0.</p>
<p>To cite one item, use the link on its id, and cite the official record beside it.</p>

<h2 id="report">Report a problem</h2>
<p>Found a wrong item, or one we missed? Tell us its id and what the official record says.</p>
<p class="report"><a href="/contact" data-report-url="${esc(report)}">Report a problem</a></p>`,
  });
}

// ── Routes ───────────────────────────────────────────────────────────────────────────────────

const HEADERS = {
  "Cache-Control": "public, max-age=300",
  "X-Content-Type-Options": "nosniff",
};

/** Published titles by item id (GET /v1/agenda-items/titles); rejects when they cannot be read. */
export type TitlesOf = (ids: readonly number[]) => Promise<Record<string, string>>;
const TITLES_KEPT_MS = 5 * 60_000;
/** After an error, pages go out with the masks for this long before the api is asked again. */
const TITLES_RETRY_MS = 30_000;
const kept = new Map<string, { until: number; data: TopicData }>();
export const forgetTitles = (): void => kept.clear();

/**
 * The topic with the names its data file masks filled in from the published titles. The public
 * git repository may not hold them, so they are read when the page is; without them the mask stays.
 */
export async function withNames(
  data: TopicData,
  titlesOf: TitlesOf,
  now: number = Date.now(),
): Promise<TopicData> {
  const have = kept.get(data.id);
  if (have && have.data.data_sha256 === data.data_sha256 && now < have.until) return have.data;
  const ids = [...new Set(data.rows.flatMap((r) => r.items ?? []))];
  if (!ids.length) return data;
  try {
    const titles: Record<string, string> = {};
    for (let i = 0; i < ids.length; i += AGENDA_TITLES_MAX)
      Object.assign(titles, await titlesOf(ids.slice(i, i + AGENDA_TITLES_MAX)));
    const rows = data.rows.map((r) => {
      // One matter's items can name different people: then nothing says which one the quote means.
      const read = new Set(
        (r.items ?? [])
          .map((id) => fillNames(r.quote, titles[String(id)] ?? ""))
          .filter((q) => q !== r.quote),
      );
      return read.size === 1 ? { ...r, quote: [...read][0]! } : r;
    });
    const filled = { ...data, rows };
    kept.set(data.id, { until: now + TITLES_KEPT_MS, data: filled });
    return filled;
  } catch {
    // Logged where the call is made (index.ts).
    kept.set(data.id, { until: now + TITLES_RETRY_MS, data });
    return data;
  }
}

/**
 * Answers /topics and everything under it, or null when there is no such page: no topic is
 * published, or this one is not. The caller then serves the ordinary 404 page, so an unpublished
 * topic looks the same as an address that never existed.
 */
export async function serveTopics(
  request: Request,
  url: URL,
  {
    file = TOPICS_FILE,
    registry,
    titles,
  }: { file?: TopicsFile; registry?: readonly TrackerTopic[]; titles?: TitlesOf } = {},
): Promise<Response | null> {
  const published = publishedTopics(file, registry);
  const path = url.pathname.replace(/\/$/, "");
  const match = /^\/topics\/([a-z0-9-]+?)(\.csv)?$/.exec(path);
  const found = match ? published.find((t) => t.topic.slug === match[1]) : undefined;
  if (path === TOPICS_PATH ? published.length === 0 : !found) return null;
  if (request.method !== "GET" && request.method !== "HEAD")
    return Response.json(
      { error: "Method not allowed" },
      { status: 405, headers: { Allow: "GET, HEAD" } },
    );
  const p =
    found && titles && request.method === "GET"
      ? { ...found, data: await withNames(found.data, titles) }
      : found;
  const send = (body: string, headers: Record<string, string>) =>
    new Response(request.method === "HEAD" ? null : body, { headers: { ...HEADERS, ...headers } });
  if (!p) return send(renderTopicsIndex(published), { "Content-Type": "text/html; charset=utf-8" });
  if (match?.[2]) {
    const f = parseTopicFilter(p, url.searchParams);
    const part = topicFilterQuery(p, f) ? "-filtered" : "";
    return send(topicCsv(p.data, filterTopicRows(p, f)), {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="odw-${p.topic.slug}-${p.data.meta.as_of}${part}.csv"`,
      "Access-Control-Allow-Origin": "*",
    });
  }
  return send(renderTopicPage(p, url.searchParams), { "Content-Type": "text/html; charset=utf-8" });
}

/** sitemap.xml with the published topics added; the static file is unchanged when there are none. */
export function addTopicsToSitemap(xml: string, published: readonly PublishedTopic[]): string {
  if (!published.length) return xml;
  const urls = [TOPICS_PATH, ...published.map((p) => `${TOPICS_PATH}/${p.topic.slug}`)];
  return xml.replace(
    "</urlset>",
    `${urls.map((u) => `  <url><loc>${ORIGIN}${u}</loc></url>\n`).join("")}</urlset>`,
  );
}
