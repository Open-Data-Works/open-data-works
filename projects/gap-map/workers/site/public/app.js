// The public site: a search-first home and one page per government. Plain JavaScript, no build.
// Everything from the API is written with textContent (never innerHTML), and links are only made
// for http(s) addresses.
import { trackSearch, trackView } from "./analytics.js";
import { api, el, mailtoHref, renderChrome } from "./layout.js";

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

const LABELS = {
  pwsid: "EPA system ID",
  violations_5y: "Violations, last 5 years",
  health_based_violations_5y: "Health-based violations, last 5 years",
  full_time_employees: "Full-time employees",
  part_time_employees: "Part-time employees",
  full_time_march_payroll_usd: "Full-time payroll, March",
  part_time_march_payroll_usd: "Part-time payroll, March",
  imputed_by_census: "Estimated by Census",
  data_year: "Data year",
  permitted_units: "Permitted housing units",
  permit_value_usd: "Permit value",
  population_served: "Population served",
};

function humanKey(k) {
  if (LABELS[k]) return LABELS[k];
  const s = k.replace(/_usd$/, "").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function money(n) {
  const abs = Math.abs(n);
  const f = (v, s) =>
    `${n < 0 ? "-" : ""}$${(Math.round(v * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}${s}`;
  if (abs >= 1e9) return f(abs / 1e9, "B");
  if (abs >= 1e6) return f(abs / 1e6, "M");
  if (abs >= 1e4) return f(abs / 1e3, "K");
  return `${n < 0 ? "-" : ""}$${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function fmt(key, v) {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "number" && (key === "period" || key.endsWith("_year"))) return String(v);
  if (typeof v === "number") return key.endsWith("_usd") ? money(v) : v.toLocaleString("en-US");
  return String(v);
}

// ── Home ──────────────────────────────────────────────────────────────────────────────────────
const TYPE_WORD = { county: "County", municipal: "Municipality", township: "Township" };
const FACT_MS = 7000;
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
  const when = s.source_date ? ` · ${s.source_date}` : "";
  return el("div", {
    class: "src",
    text: `${s.status === "none" ? "Source checked" : "Source"}: ${s.source}${when}`,
  });
}

function kvRows(row) {
  return Object.entries(row).map(([k, v]) =>
    el(
      "div",
      { class: "kv" },
      el("span", { text: humanKey(k) }),
      el("span", {}, el("b", { text: fmt(k, v) })),
    ),
  );
}

function plainTable(rows) {
  const cols = Object.keys(rows[0]);
  return el(
    "div",
    { class: "tw" },
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          cols.map((c) => el("th", { text: humanKey(c) })),
        ),
      ),
      el(
        "tbody",
        {},
        rows.map((r) =>
          el(
            "tr",
            {},
            cols.map((c) => el("td", { text: fmt(c, r[c]) })),
          ),
        ),
      ),
    ),
  );
}

function sectionBody(s) {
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
          text: `Accepted after a live check${r.http_status ? ` (HTTP ${r.http_status})` : ""}.`,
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
                        r.date ? el("small", { class: "sm", text: ` Confirmed ${r.date}` }) : null,
                      ]
                    : el("span", { class: "tag t-warn", text: "Not found yet" }),
                ),
              ),
            ),
          ),
        ),
      );
    case "meetings": {
      const table = el(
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
                el("td", { style: "white-space:nowrap", text: m.date }),
                el(
                  "td",
                  {},
                  m.body || m.title || "Meeting",
                  [
                    ["Agenda", m.agenda_url],
                    ["Minutes", m.minutes_url],
                    ["Video", m.video_url],
                  ]
                    .filter(([, u]) => isWebUrl(u))
                    .flatMap(([t, u], i) => [
                      i === 0 ? el("br") : " · ",
                      link(u, t, { class: "sm" }),
                    ]),
                ),
              ),
            ),
          ),
        ),
      );
      const more = s.all_url
        ? el("p", { style: "margin:8px 0 0" }, link(s.all_url, `All ${s.total} meetings`))
        : s.total > rows.length
          ? el("p", { class: "sm", text: `${s.total} meetings in all.` })
          : null;
      return el("div", {}, table, more);
    }
    case "officials":
      return el(
        "ul",
        { class: "ol" },
        rows.map((r) => el("li", { text: r.office_title })),
      );
    default:
      return rows.length === 1 ? el("div", {}, kvRows(rows[0])) : plainTable(rows);
  }
}

// The API's section titles, except where the page reads better in a resident's words (mockup).
const SECTION_TITLES = { site_map: "Where things are on its website" };
const sectionTitle = (s) => SECTION_TITLES[s.id] || s.title;
const sectionAnchor = (s) => `s-${s.id}`;

function sectionBlock(s) {
  return el(
    "section",
    { class: "gsec", id: sectionAnchor(s), "aria-labelledby": `${sectionAnchor(s)}-h` },
    el(
      "div",
      { class: "sec-h" },
      el("h2", { id: `${sectionAnchor(s)}-h`, text: sectionTitle(s) }),
      s.status === "none" ? el("span", { class: "tag t-none", text: "No data" }) : null,
    ),
    sectionBody(s),
    s.note ? el("p", { class: "hint", text: s.note }) : null,
    srcLine(s),
  );
}

/** "rockporttx.gov · verified 2026-10-08" under the name, from the Website section. */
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
    w.source_date ? ` · verified ${w.source_date}` : "",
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
        el(
          "nav",
          { class: "jump", "aria-label": "Sections on this page" },
          g.sections.map((s) => el("a", { href: `#${sectionAnchor(s)}` }, sectionTitle(s))),
        ),
        ...g.sections.map(sectionBlock),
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
          reportLink(g),
          el("p", {
            class: "hint",
            text: "The download is one CSV per section plus a JSON file, in a zip.",
          }),
        ),
      ),
    );
    // A shared section address (/g/<id>#s-meetings): the sections exist only now.
    if (location.hash)
      document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  } catch (err) {
    document.title = "Not found · Open Data Works";
    trackView();
    main.replaceChildren(
      el("h1", {
        class: "page",
        text: err.status === 404 ? "Government not found" : "Briefly unavailable",
      }),
      el(
        "p",
        { class: "lead" },
        err.status === 404 ? "Check the address, or " : "Try again shortly, or ",
        el("a", { href: "/", "data-link": true }, "search by name"),
        ".",
      ),
    );
  }
}

// "Report a wrong website": opens the visitor's own email program with the subject filled in.
// Nothing is sent by the site; the click is counted anonymously (see /privacy).
function reportLink(g) {
  const subject = `Wrong website: ${g.name}, ${g.state_name} (id ${g.id})`;
  return el(
    "p",
    { class: "report" },
    el("a", { href: mailtoHref(subject) }, "Report a wrong website"),
  );
}

// ── Routing ───────────────────────────────────────────────────────────────────────────────────
// The path last rendered: a jump link (#s-meetings) fires popstate too, and must only scroll.
let routedPath = null;
function route() {
  if (location.pathname === routedPath) return;
  routedPath = location.pathname;
  window.scrollTo(0, 0);
  const m = /^\/g\/([A-Za-z0-9]{1,20})\/?$/.exec(location.pathname);
  if (m) void government(m[1]);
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
renderChrome();
route();
