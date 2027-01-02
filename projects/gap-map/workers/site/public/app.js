// The public site: a search-first home and one page per government. Plain JavaScript, no build.
// Everything from the API is written with textContent (never innerHTML), and links are only made
// for http(s) addresses.
import { trackSearch, trackView } from "./analytics.js";
import { api, el, renderChrome, clockText } from "./layout.js";
import { numbersBlock, showHash } from "./numbers.js";
import { REPORT_KINDS, SECTION_LABELS, openReport, reportButton } from "./report.js";

const main = document.getElementById("main");
// The shell serves "/" and every /g/<id>, so the canonical address is set per page here.
function setCanonical(path) {
  let l = document.querySelector('link[rel="canonical"]');
  if (!l) {
    l = el("link", { rel: "canonical" });
    document.head.append(l);
  }
  l.setAttribute("href", `${location.origin}${path}`);
}
const MIN_CHARS = 3;
const DEBOUNCE_MS = 250;

const isWebUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u);
const link = (href, text, attrs) =>
  isWebUrl(href)
    ? el("a", { href, rel: "noopener noreferrer", ...attrs }, text)
    : document.createTextNode(text);

// ── Home ──────────────────────────────────────────────────────────────────────────────────────
const TYPE_WORD = { county: "County", municipal: "Municipality", township: "Township" };
const FACT_MS = 7000;
// The published topic pages (core/src/topics.ts); a site test fails when the two drift.
const HOME_TOPICS = [
  ["data-centers", "data centers"],
  ["tax-breaks", "tax breaks"],
  ["opioid-settlement-money", "opioid settlement money"],
  ["police-surveillance-technology", "police surveillance technology"],
];
const FADE_MS = 400;
let stopFacts = () => {};

function home() {
  document.title = "Open Data Works";
  setCanonical("/");
  trackView();
  const results = el("div", { id: "results", "aria-live": "polite" });
  const input = el("input", {
    id: "q",
    type: "search",
    name: "q",
    placeholder: "e.g. Rockport",
    autocomplete: "off",
    maxlength: "60",
  });
  const fact = el("div", { class: "fact", id: "fact", hidden: true });
  main.replaceChildren(
    el(
      "section",
      { class: "hero" },
      el("h1", { text: "Find any U.S. local government." }),
      el("p", {
        class: "sub",
        text: "Its official website, meetings, budget and laws, each with its source.",
      }),
      el(
        "form",
        { role: "search", action: "/", "aria-label": "Search for a government" },
        el("label", { for: "q", class: "sl" }, "Town, city, county or township"),
        el("div", { class: "search" }, input, el("button", { type: "submit" }, "Search")),
      ),
      results,
      fact,
      el(
        "p",
        { class: "htopics" },
        "Or see what is on their agendas, by topic: ",
        ...HOME_TOPICS.flatMap(([slug, text], i) => [
          i ? ", " : null,
          el("a", { href: `/topics/${slug}`, text }),
        ]),
        ".",
      ),
    ),
  );
  stopFacts();
  stopFacts = startFacts(fact, input);
  let timer = null;
  let seq = 0;
  const run = async (submitted) => {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.replace(/\s/g, "").length < MIN_CHARS) {
      results.replaceChildren(
        submitted && q
          ? el("p", { class: "hint", text: `Type at least ${MIN_CHARS} letters.` })
          : "",
      );
      return;
    }
    try {
      const data = await api(`/v1/search?q=${encodeURIComponent(q)}`);
      if (mine !== seq) return;
      renderResults(results, data.results);
      trackSearch(q, data.results.length);
    } catch (err) {
      if (mine !== seq) return;
      results.replaceChildren(
        el("div", {
          class: "none",
          text:
            err.status === 429
              ? "Too many searches. Wait a moment."
              : err.backup
                ? "The directory is making its daily backup. Try again in a few minutes."
                : "Search is briefly unavailable. Try again.",
        }),
      );
    }
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    if (!input.value.trim()) results.replaceChildren();
    timer = setTimeout(() => void run(false), DEBOUNCE_MS);
  });
  input.form.addEventListener("submit", (e) => {
    e.preventDefault();
    clearTimeout(timer);
    void run(true);
  });
}

/**
 * "From the data": one fact at a time under the search (GET /facts.json: findings from the
 * registry and live counts). A new fact every 7 seconds with a fade; paused while the search has
 * focus or text, and hidden while there is text (the results take its place). Under
 * prefers-reduced-motion it shows one random fact and stays still. Returns a stop function.
 */
function startFacts(box, input) {
  let facts = [];
  let i = 0;
  let timer = null;
  let stopped = false;
  const text = el("div", { class: "t" });
  box.replaceChildren(el("div", { class: "k", text: "From the data" }), text);
  const show = () => {
    const f = facts[i];
    text.replaceChildren(`${f.text} `, el("a", { href: f.href }, f.link));
  };
  // Also paused while the fact itself has focus or the pointer (so its link is never swapped
  // out from under a keyboard user or a click).
  const paused = () =>
    document.activeElement === input ||
    input.value.trim() !== "" ||
    box.contains(document.activeElement) ||
    box.matches(":hover");
  const tick = () => {
    if (stopped || paused() || facts.length < 2) return;
    text.classList.add("out");
    setTimeout(() => {
      if (stopped) return;
      i = (i + 1) % facts.length;
      show();
      text.classList.remove("out");
    }, FADE_MS);
  };
  const sync = () => {
    box.hidden = !facts.length || input.value.trim() !== "";
  };
  input.addEventListener("input", sync);
  void (async () => {
    try {
      const data = await api("/facts.json");
      facts = (data.facts || []).filter(
        (f) =>
          f && typeof f.text === "string" && typeof f.href === "string" && f.href.startsWith("/"),
      );
    } catch {
      facts = [];
    }
    if (stopped || !facts.length) return;
    i = Math.floor(Math.random() * facts.length);
    show();
    sync();
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      timer = setInterval(tick, FACT_MS);
  })();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

function resultMeta(r) {
  return [
    // The label is "<name>, <state name>" (core searchGovernments); the state name is its tail.
    r.label && r.name && r.label.startsWith(`${r.name}, `)
      ? r.label.slice(r.name.length + 2)
      : r.state,
    (TYPE_WORD[r.gov_type] || r.gov_type || "").toLowerCase(),
    typeof r.population === "number" ? `pop. ${r.population.toLocaleString("en-US")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function renderResults(box, items) {
  if (!items.length)
    return void box.replaceChildren(
      el("p", { class: "none", text: "No match. Try another spelling, or the county name." }),
    );
  box.replaceChildren(
    el(
      "ul",
      { class: "res" },
      items.map((r) =>
        el(
          "li",
          {},
          el(
            "a",
            { href: `/g/${encodeURIComponent(r.id)}`, "data-link": true },
            el("b", { text: r.name || r.label }),
            r.no_website ? el("span", { class: "tag t-none", text: "No website" }) : null,
            el("span", { class: "meta", text: resultMeta(r) }),
          ),
        ),
      ),
    ),
  );
}

// ── Government ────────────────────────────────────────────────────────────────────────────────
function srcLine(s) {
  if (s.own_site) return null; // the block names its page and the day it was read
  const when = s.source_date ? ` · ${s.source_date}` : "";
  return el("div", {
    class: "src",
    text: `${s.status === "none" ? "Source checked" : "Source"}: ${s.source}${when}`,
  });
}

/** Meetings listed on the government's own website, each with how it was checked. */
function ownSiteBody(o) {
  const opened = o.meetings.some((m) => m.reading === "document_read");
  const ahead = (m) => (m.upcoming ? "Upcoming · " : "");
  const unopened = o.meetings.some((m) => m.reading !== "document_read");
  // One column per kind any row has, so the links line up from row to row.
  const kinds = [
    ["agenda_url", "Agenda"],
    ["minutes_url", "Minutes"],
    ["video_url", "Video"],
  ].filter(([k]) => o.meetings.some((m) => m[k]));
  return el(
    "div",
    {},
    el(
      "p",
      { class: "how" },
      "The latest meetings we could check on ",
      o.pages.length > 1 ? "its own website: " : "",
      o.pages.flatMap((p, i) => [
        i ? ", " : "",
        link(p.url, o.pages.length > 1 ? `page ${i + 1}` : "its own website"),
        p.read_at ? ` (read ${dayText(p.read_at)})` : "",
      ]),
      ".",
    ),
    o.meetings.map((m) =>
      el(
        "div",
        { class: "mrow own" },
        el(
          "span",
          {},
          dayText(m.date),
          el("small", {
            text:
              m.reading === "document_read"
                ? `${ahead(m)}Document opened: it fits this date`
                : `${ahead(m)}Document not opened · links worked ${dayText(m.links_checked_on)}`,
          }),
        ),
        el(
          "span",
          { class: "docs" },
          kinds.map(([k, t]) => el("span", {}, m[k] ? link(m[k], t) : null)),
        ),
      ),
    ),
    unopened
      ? el("p", {
          class: "hint",
          text: `${opened ? "Where we did not open the document, the" : "The"} date was read from the website's own text. Check the document before you rely on it.`,
        })
      : null,
  );
}

function sectionBody(s, gov) {
  if (s.own_site) return ownSiteBody(s.own_site);
  if (s.status === "none")
    return el("div", { class: "none", text: s.checked || "Nothing recorded." });
  const rows = s.rows;
  switch (s.id) {
    case "website": {
      const r = rows[0];
      return el(
        "div",
        {},
        el("p", { style: "margin:0" }, link(r.url, r.url)),
        el("p", {
          class: "sm",
          style: "margin:4px 0 0",
          text: r.check || "",
        }),
      );
    }
    case "site_map":
      return el(
        "div",
        { class: "tw" },
        el(
          "table",
          {},
          el(
            "tbody",
            {},
            rows.map((r) =>
              el(
                "tr",
                {},
                el("td", {}, el("b", { text: r.category })),
                el(
                  "td",
                  {},
                  r.status === "found"
                    ? [
                        link(r.url, "Open"),
                        r.note || r.date
                          ? el("small", {
                              class: "sm",
                              text: r.note
                                ? ` ${r.note}${r.date ? ` · link seen ${r.date}` : ""}`
                                : ` Confirmed ${r.date}`,
                            })
                          : null,
                      ]
                    : r.category === "Meetings" && gov.meetings_platform
                      ? link(gov.meetings_platform.url, `On ${gov.meetings_platform.name}`)
                      : el("span", { class: "tag t-warn", text: "Not found yet" }),
                ),
              ),
            ),
          ),
        ),
      );
    case "meetings":
      return meetingsBody(s, gov);
    case "officials":
      return officialsBody(rows);
    default:
      return null;
  }
}

// The API's section titles, except where the page reads better in a resident's words (mockup).
const SECTION_TITLES = { site_map: "Where things are on its website" };
const sectionTitle = (s) => SECTION_TITLES[s.id] || s.title;
const sectionAnchor = (s) => `s-${s.id}`;

/** The words of each section's Report button (mockup), or a plain default. */
const REPORT_PROMPTS = {
  website: "Report a wrong website",
  site_map: "Report a wrong link, or a page that is somewhere else",
  meetings: "Report a missing or wrong meeting",
  officials: "Report a missing or wrong person or office",
};

const HOLDING_TAG = { read: ["Read", ""], linked: ["Linked only", "t-none"] };

function holdingTag(s) {
  if (s.own_site) return el("span", { class: "tag", text: "From its website" });
  if (s.status === "none") return el("span", { class: "tag t-none", text: "No data" });
  const t = HOLDING_TAG[s.holding];
  return t ? el("span", { class: `tag ${t[1]}`.trim(), text: t[0] }) : null;
}

function sectionBlock(s, gov) {
  return el(
    "section",
    { class: "gsec", id: sectionAnchor(s), "aria-labelledby": `${sectionAnchor(s)}-h` },
    el(
      "div",
      { class: "sec-h" },
      el("h2", { id: `${sectionAnchor(s)}-h`, text: sectionTitle(s) }),
      s.id === "meetings" && gov.meetings_platform
        ? el("span", { class: "tag t-none", text: "Linked only" })
        : holdingTag(s),
    ),
    s.not_from ? el("p", { class: "how", text: s.not_from }) : null,
    sectionBody(s, gov),
    s.id === "meetings" ? platformLine(gov.meetings_platform) : null,
    s.note ? el("p", { class: "hint", text: s.note }) : null,
    srcLine(s),
    reportButton(REPORT_PROMPTS[s.id] || "Report something in this section", {
      governmentId: gov.id,
      governmentName: gov.name,
      section: s.id,
    }),
  );
}

// ── "What we have, and from where" ──────────────────────────────────────────────────────────
const TOPIC_TAG = {
  read: ["Read", "t-read"],
  linked: ["Linked only", "t-none"],
  not_found: ["Not found yet", "t-warn"],
};

function topicsBlock(g) {
  if (!Array.isArray(g.topics) || !g.topics.length) return null;
  return el(
    "section",
    { class: "glance", "aria-labelledby": "glance-h" },
    el("h2", { id: "glance-h", text: "What we have, and from where" }),
    el(
      "ul",
      {},
      g.topics.map((t) => {
        const [word, cls] = TOPIC_TAG[t.status] || TOPIC_TAG.not_found;
        return el(
          "li",
          {},
          el("a", { href: `#s-${t.section}` }, t.label),
          el("span", { class: `tag ${cls}`, text: t.detail ? `${word} · ${t.detail}` : word }),
        );
      }),
    ),
    el(
      "p",
      { class: "sm" },
      el("b", { text: "Read" }),
      ": we copied the records and keep the source file. ",
      el("b", { text: "Linked only" }),
      ": we found the page and send you there; we have not read it.",
    ),
  );
}

// ── Officials ───────────────────────────────────────────────────────────────────────────────
/** Some sources write "no end" as a far date (2100-01-01, 9999-09-09). */
const NO_END_YEAR = 2050;
const statedEnd = (d) => (isDay(d) && Number(d.slice(0, 4)) < NO_END_YEAR ? d : null);

/** "Mar 2022 to Mar 2026", "since Mar 2022", or nothing when the source states no dates. */
function termText(r) {
  const from = isDay(r.start_date) ? monthText(r.start_date) : "";
  const end = statedEnd(r.end_date);
  if (r.term === "past") return from ? `${from} to ${dayText(end)}` : `until ${dayText(end)}`;
  if (r.term === "upcoming") return `starts ${dayText(r.start_date)}`;
  return [from && `since ${from}`, end && `term ends ${dayText(end)}`].filter(Boolean).join(", ");
}

/** One person in one office. `ids` holds the people already on the page: a link goes to the first. */
function officialRow(r, ids, withBody, newest) {
  const first = !ids.has(r.official_id);
  ids.add(r.official_id);
  const office = [r.office_title, withBody ? r.body : null].filter(Boolean).join(", ");
  // The section names its newest read; a row read earlier says so itself.
  const read = isDay(r.read) && r.read < newest ? `as of ${dayText(r.read)}` : null;
  const small = [office, termText(r), read].filter(Boolean).join(" · ");
  return el(
    "div",
    first ? { class: "mrow", id: `official-${r.official_id}` } : { class: "mrow" },
    el("span", {}, r.name, small ? el("small", { text: small }) : null),
    r.source_url ? link(r.source_url, "Source", { "aria-label": `Source for ${r.name}` }) : null,
  );
}

const OFFICIAL_BOARDS_SHOWN = 6;

function officialsBody(rows) {
  const ids = new Set();
  const newest = rows.reduce((d, r) => (r.read > d ? r.read : d), "");
  const boards = new Map();
  for (const r of rows.filter((x) => x.term === "current")) {
    const b = boards.get(r.body) || { name: r.body || "Office", main: false, rows: [] };
    b.main = b.main || r.governing_body === "yes";
    b.rows.push(r);
    boards.set(r.body, b);
  }
  // One board opens: the council. A source lists it once per kind of meeting too ("City Council -
  // Special Session"), so of the bodies marked governing the shortest name goes first.
  const list = [...boards.values()].sort(
    (a, b) => b.main - a.main || (a.main ? a.name.length - b.name.length : 0),
  );
  const fold = (title, group, withBody, open = false) =>
    group.length
      ? el(
          "details",
          open ? { class: "more-boards", open: true } : { class: "more-boards" },
          el("summary", {}, `${title} (${group.length.toLocaleString("en-US")})`),
          group.map((r) => officialRow(r, ids, withBody, newest)),
        )
      : null;
  const of = (term) => rows.filter((r) => r.term === term);
  const folded = list.map((b, i) => fold(b.name, b.rows, false, i === 0));
  const more = folded.slice(OFFICIAL_BOARDS_SHOWN);
  return el(
    "div",
    {},
    folded.slice(0, OFFICIAL_BOARDS_SHOWN),
    more.length
      ? el(
          "details",
          { class: "more-boards" },
          el("summary", {}, `${plural(more.length, "more board")}`),
          more,
        )
      : null,
    fold("Terms that have not started", of("upcoming"), true),
    fold("Past terms", of("past"), true),
    fold("Named in recorded votes, office not stated", of("not_stated"), false),
  );
}

// ── Meetings ────────────────────────────────────────────────────────────────────────────────
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const isDay = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d);
/** "Dec 8, 2026" */
export function dayText(d) {
  if (!isDay(d)) return "";
  return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;
}
/** "Oct 2024" */
export function monthText(d) {
  if (!isDay(d)) return "";
  return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
}
/** "Jan 2024 – Dec 8, 2026": a range of held meetings, the last one exact. */
function rangeText(first, last) {
  if (!isDay(first)) return "";
  if (!isDay(last) || first === last) return dayText(first);
  return `${monthText(first)} – ${dayText(last)}`;
}
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** Boards listed before the rest fold under "more boards". */
const BOARDS_SHOWN = 6;

function boardRow(b) {
  const range = rangeText(b.first, b.last);
  return el(
    "div",
    { class: "mrow" },
    el(
      "span",
      {},
      b.name,
      el("small", {
        text: range || (b.next ? `Next ${dayText(b.next)}` : ""),
      }),
    ),
    el("span", {
      class: "num",
      text: b.held ? b.held.toLocaleString("en-US") : b.upcoming ? `${b.upcoming} ahead` : "0",
    }),
  );
}

/** Boards named on a source line before the rest are counted. */
const STALE_SHOWN = 2;

function sourceLine(src) {
  const stale = src.stale_bodies.slice(0, STALE_SHOWN);
  const more = src.stale_bodies.length - stale.length;
  const bits = [
    `${src.platform_name}${src.host ? ` (${src.host})` : ""}: we hold ${plural(src.held, "meeting")}`,
    src.read_at ? `read ${dayText(src.read_at)}` : null,
    // A source another one has replaced (quiet while another is current) stays listed, marked.
    src.quiet_since ? `no longer updated since ${dayText(src.quiet_since)}` : null,
    ...stale.map((b) => `no ${b.name} meetings since ${monthText(b.last)}`),
    more > 0 ? `${plural(more, "other board")} also moved off it` : null,
  ].filter(Boolean);
  return el("li", { text: bits.join(" · ") });
}

/** Sites we have not read lately (core meetings-summary.ts lateNote), or null. */
function lateNotes(sources) {
  const late = sources.filter((x) => x.late_note);
  if (!late.length) return null;
  const text = (x) => (sources.length > 1 ? `${x.platform_name}: ${x.late_note}` : x.late_note);
  return el(
    "div",
    { class: "how" },
    late.map((x) => el("p", {}, el("b", { text: text(x) }))),
  );
}

function quietBox(quiet, sources) {
  if (!quiet.length) return null;
  const where = sources.length > 1 ? "on any site we read" : "on its meeting site";
  const governing = quiet.filter((q) => q.governing);
  const others = quiet.filter((q) => !q.governing);
  return el(
    "div",
    { class: "warnbox", role: "note" },
    governing.map((q) =>
      el("p", {
        text: `${q.name}: nothing since ${monthText(q.last)} ${where}, while other boards are current. The governing body may have moved its meetings to another site.`,
      }),
    ),
    others.length
      ? el(
          "p",
          {},
          el("b", { text: "Nothing in six months or more " }),
          `${where}: `,
          others.map((q) => `${q.name} (last ${monthText(q.last)})`).join(", "),
          ". They may have stopped meeting or post elsewhere.",
        )
      : null,
  );
}

/** Meetings on a platform we do not read: where, why (core meeting-platforms.ts), and the way there. */
function platformLine(p) {
  if (!p) return null;
  return el(
    "p",
    { class: "platform" },
    `${p.line} `,
    link(p.url, `Open its ${p.name} page`, { class: "nowrap" }),
  );
}

function meetingsBody(s, gov) {
  const bodies = s.bodies || [];
  const sources = s.sources || [];
  const shown = bodies.slice(0, BOARDS_SHOWN);
  const rest = bodies.slice(BOARDS_SHOWN);
  const up = s.upcoming || { count: 0 };
  const all = `/g/${encodeURIComponent(gov.id)}/meetings`;
  return el(
    "div",
    {},
    el("p", {
      class: "how",
      text: `Read from ${sources.length > 1 ? `${sources.length} meeting sites` : "its meeting site"}. We keep every meeting they list${sources.some((x) => x.late_note) ? "" : " and check them again regularly"}.`,
    }),
    lateNotes(sources),
    shown.map(boardRow),
    rest.length
      ? el(
          "details",
          { class: "more-boards" },
          el("summary", {}, `${plural(rest.length, "more board")}`),
          rest.map(boardRow),
        )
      : null,
    quietBox(s.quiet || [], sources),
    up.count || up.next_date
      ? el(
          "div",
          { class: "mrow" },
          el(
            "span",
            {},
            "Upcoming",
            up.next_date
              ? el("small", {
                  text: `Next: ${up.next_body ? `${up.next_body}, ` : ""}${dayText(up.next_date)}`,
                })
              : null,
          ),
          el(
            "a",
            { href: `${all}#upcoming`, "data-link": true, class: "nowrap" },
            `${up.count} in the next ${up.window_days} days`,
          ),
        )
      : null,
    el(
      "p",
      { class: "more" },
      el("a", { href: all, "data-link": true }, `See all ${plural(s.total, "meeting")}`),
      " (on this site)",
    ),
    sources.length
      ? el(
          "div",
          { class: "how" },
          el("b", { text: "Sources" }),
          el("ul", { class: "srcs" }, sources.map(sourceLine)),
        )
      : null,
  );
}

/**
 * "rockporttx.gov · verified 2026-10-08" under the name, from the Website section; a site that
 * blocks automated visits says so instead (core website-check.ts).
 */
function websiteLine(g) {
  const w = g.sections.find((s) => s.id === "website");
  const r = w && w.status !== "none" ? w.rows[0] : null;
  if (!r || !isWebUrl(r.url)) return null;
  let host = r.url;
  try {
    host = new URL(r.url).hostname.replace(/^www\./, "");
  } catch {
    /* keep the address as given */
  }
  return el(
    "p",
    { class: "lead" },
    link(r.url, host),
    w.source_date && r.check_short ? ` · ${r.check_short} ${w.source_date}` : "",
  );
}

async function government(id) {
  stopFacts();
  main.replaceChildren(el("p", { class: "lead", text: "Loading…" }));
  try {
    const g = await api(`/v1/governments/${encodeURIComponent(id)}`);
    document.title = `${g.name}, ${g.state_name} · Open Data Works`;
    trackView(g.state_name);
    setCanonical(`/g/${encodeURIComponent(g.id)}`);
    const typeWord = TYPE_WORD[g.gov_type] || g.gov_type;
    // The number datasets are drawn as one block, each at its section's old address.
    const inNumbers = new Set(
      [...(g.numbers?.cards ?? []), ...(g.numbers?.missing ?? [])].map((x) => x.section),
    );
    const sections = g.sections.filter((s) => !inNumbers.has(s.id));
    main.replaceChildren(
      el(
        "div",
        { class: "gov" },
        el(
          "p",
          { class: "crumb" },
          `${g.state_name} · ${typeWord}`,
          g.population !== null
            ? [
                ` · pop. ${g.population.toLocaleString("en-US")} `,
                el("small", {
                  text: `(${g.population_source}${g.population_source_date ? `, ${g.population_source_date}` : ""})`,
                }),
              ]
            : null,
        ),
        el("h1", { class: "page", text: g.name }),
        websiteLine(g),
        topicsBlock(g),
        reportButton("Report something on this page", {
          governmentId: g.id,
          governmentName: g.name,
          section: "page",
        }),
        el(
          "nav",
          { class: "jump", "aria-label": "Sections on this page" },
          el("a", { href: "#numbers" }, "The numbers"),
          sections.map((s) => el("a", { href: `#${sectionAnchor(s)}` }, sectionTitle(s))),
          el("a", { href: "#s-reports" }, "Reports"),
        ),
        numbersBlock(g),
        ...sections.map((s) => sectionBlock(s, g)),
        reportsBlock(g),
        el(
          "div",
          { class: "actions" },
          el(
            "a",
            {
              class: "btn sec",
              href: `/v1/governments/${encodeURIComponent(g.id)}/export`,
              download: true,
            },
            "Download this town's data",
          ),
          el("p", {
            class: "hint",
            text: "The download is one CSV per section plus a JSON file, in a zip.",
          }),
        ),
      ),
    );
    // A shared section address (/g/<id>#s-meetings): the sections exist only now.
    showHash();
  } catch (err) {
    notFound(err);
  }
}

// ── Reports filed for this government ───────────────────────────────────────────────────────
const KIND_WORDS = Object.fromEntries(REPORT_KINDS);
/** Tag colour by status: waiting (warn), fixed (read), the rest neutral. */
const STATUS_CLASS = { new: "t-warn", fixed: "t-read" };

/** Status words from the api (GET /v1/reports labels), so the page never hard-codes them. */
const statusWords = (labels) => Object.fromEntries(labels.statuses.map((x) => [x.key, x.label]));

function responseText(r) {
  const d = (n) => (n < 1 ? "under a day" : plural(Math.round(n), "day"));
  if (r.days_to_resolution !== null) return `Resolved in ${d(r.days_to_resolution)}`;
  if (r.days_to_first_response !== null) return `First response in ${d(r.days_to_first_response)}`;
  return "Waiting for a first response";
}

/** One report as the public sees it: never the reporter's note or link. */
function reportItem(r, withGovernment, words) {
  const word = words[r.status] || r.status;
  const cls = STATUS_CLASS[r.status] || "t-none";
  return el(
    "li",
    { class: "rpt" },
    el(
      "div",
      { class: "rpt-h" },
      el(
        "span",
        {},
        el("b", { text: KIND_WORDS[r.kind] || r.kind }),
        ` · ${SECTION_LABELS[r.section] || r.section}`,
      ),
      el("span", { class: `tag ${cls}`, text: word }),
    ),
    withGovernment && r.government_id
      ? el(
          "div",
          {},
          el(
            "a",
            { href: `/g/${encodeURIComponent(r.government_id)}`, "data-link": true },
            `${r.government_name || r.government_id}${r.state ? `, ${r.state}` : ""}`,
          ),
        )
      : null,
    el("div", { class: "sm", text: `Filed ${dayText(r.filed)} · ${responseText(r)}` }),
    r.public_note ? el("p", { class: "pnote", text: `Our note: ${r.public_note}` }) : null,
  );
}

function reportsBlock(g) {
  const box = el("div", {}, el("p", { class: "sm", text: "Loading reports…" }));
  void (async () => {
    try {
      const data = await api(`/v1/reports?government=${encodeURIComponent(g.id)}&limit=20`);
      box.replaceChildren(
        data.reports.length
          ? el(
              "ul",
              { class: "rpts" },
              data.reports.map((r) => reportItem(r, false, statusWords(data.labels))),
            )
          : el("p", { class: "none", text: "No reports filed for this page yet." }),
        el(
          "p",
          { class: "sm" },
          "What you write in a report stays private; we show its kind, its status and our answer. ",
          el("a", { href: "/reports", "data-link": true }, "All reports and response times"),
        ),
      );
    } catch {
      box.replaceChildren(el("p", { class: "sm", text: "Reports are briefly unavailable." }));
    }
  })();
  return el(
    "section",
    { class: "gsec", id: "s-reports", "aria-labelledby": "s-reports-h" },
    el("div", { class: "sec-h" }, el("h2", { id: "s-reports-h", text: "Reports" })),
    box,
  );
}

// ── All meetings (/g/<id>/meetings) ─────────────────────────────────────────────────────────
function docLinks(m) {
  return [
    ["Agenda", m.agenda_url],
    ["Minutes", m.minutes_url],
    ["Video", m.video_url],
  ]
    .filter(([, u]) => isWebUrl(u))
    .flatMap(([t, u], i) => [i === 0 ? null : " · ", link(u, t, { class: "sm" })]);
}

/** Rows of a platform's calendar that are no meetings (core meeting-notices.ts, CALENDAR_ENTRY_KINDS). */
const ENTRY_LABELS = {
  office_closed: "Offices closed, not a meeting",
  event: "Event, not a meeting",
};

function meetingTable(rows, withBody) {
  return el(
    "div",
    { class: "tw" },
    el(
      "table",
      {},
      el(
        "tbody",
        {},
        rows.map((m) =>
          el(
            "tr",
            {},
            el(
              "td",
              { class: "num", style: "white-space:nowrap" },
              dayText(m.date),
              // Two meetings of one board on one day differ by their time.
              clockText(m.time) ? el("div", { class: "sm", text: clockText(m.time) }) : null,
            ),
            el(
              "td",
              {},
              withBody ? el("div", { text: m.body || m.title || "Meeting" }) : null,
              // Also under a board's name: its committees can meet at the same time.
              m.body && m.title && m.title !== m.body
                ? el("div", { class: "sm", text: m.title })
                : null,
              ENTRY_LABELS[m.entry]
                ? el("div", { class: "sm", text: ENTRY_LABELS[m.entry] })
                : null,
              docLinks(m),
            ),
          ),
        ),
      ),
    ),
  );
}

const boardAnchor = (i) => `b-${i}`;

async function meetingsPage(id) {
  stopFacts();
  main.replaceChildren(el("p", { class: "lead", text: "Loading…" }));
  try {
    const p = await api(`/v1/governments/${encodeURIComponent(id)}/meetings`);
    document.title = `Meetings: ${p.name}, ${p.state_name} · Open Data Works`;
    trackView(p.state_name);
    setCanonical(`/g/${encodeURIComponent(p.id)}/meetings`);
    const back = `/g/${encodeURIComponent(p.id)}`;
    const sources = p.sources || [];
    main.replaceChildren(
      el(
        "div",
        { class: "gov" },
        el(
          "p",
          { class: "crumb" },
          el("a", { href: back, "data-link": true }, p.name),
          ` · ${p.state_name}`,
        ),
        el("h1", { class: "page", text: "All meetings" }),
        el("p", {
          class: "lead",
          text: `${plural(p.total, "meeting")} we hold for ${p.name}, by board, newest first.${p.truncated ? " The list stops at the newest; the download has the same limit." : ""}`,
        }),
        lateNotes(sources),
        sources.length
          ? el(
              "div",
              { class: "how" },
              el("b", { text: "Sources" }),
              el("ul", { class: "srcs" }, sources.map(sourceLine)),
            )
          : null,
        p.bodies.length > 1
          ? el(
              "nav",
              { class: "jump", "aria-label": "Boards" },
              p.upcoming.shown.length ? el("a", { href: "#upcoming" }, "Upcoming") : null,
              p.bodies.map((b, i) => el("a", { href: `#${boardAnchor(i)}` }, b.name)),
            )
          : null,
        p.upcoming.shown.length
          ? el(
              "section",
              { class: "gsec", id: "upcoming", "aria-labelledby": "upcoming-h" },
              el("h2", { id: "upcoming-h", text: "Upcoming" }),
              meetingTable(p.upcoming.shown, true),
              p.upcoming.more
                ? el("p", {
                    class: "hint",
                    text: `And ${plural(p.upcoming.more, "more meeting")} scheduled further ahead (often placeholders a platform posts a year in advance).`,
                  })
                : null,
            )
          : null,
        p.bodies.length
          ? p.bodies.map((b, i) =>
              el(
                "section",
                { class: "gsec", id: boardAnchor(i), "aria-labelledby": `${boardAnchor(i)}-h` },
                el(
                  "div",
                  { class: "sec-h" },
                  el("h2", { id: `${boardAnchor(i)}-h`, text: b.name }),
                  el("span", { class: "sm num", text: plural(b.count, "meeting") }),
                ),
                meetingTable(b.meetings, false),
              ),
            )
          : el("p", { class: "none", text: "No meetings held yet on a platform we read." }),
        el(
          "div",
          { class: "actions" },
          el("a", { class: "btn sec", href: back, "data-link": true }, "Back to the town page"),
          reportButton("Report a missing or wrong meeting", {
            governmentId: p.id,
            governmentName: p.name,
            section: "meetings_list",
          }),
        ),
      ),
    );
    if (location.hash)
      document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  } catch (err) {
    notFound(err);
  }
}

// ── Reports (/reports) ──────────────────────────────────────────────────────────────────────
const daysText = (n) => (n === null ? "–" : n < 1 ? "under 1" : String(n));

async function reportsPage() {
  stopFacts();
  document.title = "Reports · Open Data Works";
  setCanonical("/reports");
  trackView();
  main.replaceChildren(el("p", { class: "lead", text: "Loading…" }));
  try {
    const d = await api("/v1/reports?limit=100");
    const s = d.summary;
    const open = d.labels.statuses
      .filter((x) => x.open)
      .reduce((n, x) => n + s.by_status[x.key], 0);
    main.replaceChildren(
      el(
        "div",
        { class: "doc" },
        el("h1", { class: "page", text: "Reports" }),
        el("p", {
          class: "lead",
          text: "What people told us is missing, wrong or out of date, and what we did about it. What a reporter writes stays private; we show the kind of report, its status and our answer.",
        }),
        el(
          "div",
          { class: "stats" },
          stat(s.total.toLocaleString("en-US"), "reports in all"),
          stat(open.toLocaleString("en-US"), "still open"),
          stat(daysText(s.median_days_to_first_response), "median days to a first response"),
          stat(daysText(s.median_days_to_resolution), "median days to resolve"),
        ),
        el("p", {
          class: "sm",
          text: `Medians cover the ${s.filed_in_window.toLocaleString("en-US")} reports filed in the last ${s.window_days} days${s.waiting_in_window ? `; ${s.waiting_in_window} of them still wait for a first response` : ""}.`,
        }),
        el(
          "ul",
          { class: "bystatus" },
          d.labels.statuses.map((x) =>
            el(
              "li",
              {},
              el("span", { text: x.label }),
              el("b", { class: "num", text: String(s.by_status[x.key]) }),
            ),
          ),
        ),
        el("h2", { text: "Newest first" }),
        d.reports.length
          ? el(
              "ul",
              { class: "rpts" },
              d.reports.map((r) => reportItem(r, true, statusWords(d.labels))),
            )
          : el("p", { class: "none", text: "No reports yet." }),
        el(
          "p",
          { class: "sm" },
          "To report something, use the Report links on any town page. ",
          el("a", { href: "/privacy" }, "What we keep"),
        ),
      ),
    );
  } catch {
    main.replaceChildren(
      el("h1", { class: "page", text: "Reports" }),
      el("p", { class: "lead", text: "Briefly unavailable. Try again shortly." }),
    );
  }
}

function stat(value, label) {
  return el(
    "div",
    { class: "stat" },
    el("b", { class: "num", text: value }),
    el("span", { text: label }),
  );
}

function notFound(err) {
  document.title = "Not found · Open Data Works";
  trackView();
  main.replaceChildren(
    el("h1", {
      class: "page",
      text:
        err.status === 404
          ? "Government not found"
          : err.backup
            ? "Back in a few minutes"
            : "Briefly unavailable",
    }),
    el(
      "p",
      { class: "lead" },
      err.status === 404
        ? "Check the address, or "
        : err.backup
          ? "The directory is making its daily backup. Try again in a few minutes, or "
          : "Try again shortly, or ",
      el("a", { href: "/", "data-link": true }, "search by name"),
      ".",
    ),
  );
}

// ── Routing ───────────────────────────────────────────────────────────────────────────────────
// The path last rendered: a jump link (#s-meetings) fires popstate too, and must only scroll.
let routedPath = null;
function route() {
  if (location.pathname === routedPath) return;
  routedPath = location.pathname;
  window.scrollTo(0, 0);
  const m = /^\/g\/([A-Za-z0-9]{1,20})(\/meetings)?\/?$/.exec(location.pathname);
  if (m && m[2]) void meetingsPage(m[1]);
  else if (m) void government(m[1]);
  else if (/^\/reports\/?$/.test(location.pathname)) void reportsPage();
  else home();
}

document.addEventListener("click", (e) => {
  const a = e.target instanceof Element ? e.target.closest("a[data-link]") : null;
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  history.pushState({}, "", a.getAttribute("href"));
  routedPath = null;
  route();
});
window.addEventListener("popstate", route);
window.addEventListener("hashchange", showHash);
renderChrome();
route();
