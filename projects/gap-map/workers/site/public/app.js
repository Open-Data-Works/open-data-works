// The public site: a search-first home and one page per government. Plain JavaScript, no build.
// Everything from the API is written with textContent (never innerHTML), and links are only made
// for http(s) addresses.
import { trackSearch, trackView } from "./analytics.js";
import { api, el, mailtoHref, renderChrome } from "./layout.js";

const main = document.getElementById("main");
const topbar = document.getElementById("topbar");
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
function home() {
  document.title = "Open Data Works";
  setCanonical("/");
  topbar.classList.add("on-home");
  trackView();
  const results = el("div", { id: "results", "aria-live": "polite" });
  const input = el("input", {
    id: "q",
    type: "search",
    placeholder: "Search by name",
    autocomplete: "off",
    maxlength: "60",
  });
  main.replaceChildren(
    el(
      "section",
      {},
      el(
        "div",
        { class: "hero" },
        el(
          "span",
          { class: "word" },
          el("span", { class: "mark", "aria-hidden": "true" }),
          "Open Data Works",
        ),
        el("h1", { text: "Find any U.S. local government." }),
        el("p", {
          class: "sub",
          text: "38,736 counties, cities, towns and townships, with their sources.",
        }),
      ),
      el(
        "div",
        { class: "sbox" },
        el("label", { for: "q", class: "hidden" }, "Search by name"),
        input,
      ),
      results,
      el("div", { class: "stats", id: "stats" }),
    ),
  );
  void loadStats(document.getElementById("stats"));
  let timer = null;
  let seq = 0;
  const run = async () => {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.replace(/\s/g, "").length < MIN_CHARS) return void results.replaceChildren();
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
    timer = setTimeout(() => void run(), DEBOUNCE_MS);
  });
  input.focus();
}

// The small coverage line under the search (GET /v1/coverage, cached for 15 minutes). If the
// request fails the line is simply absent; nothing else on the page depends on it.
async function loadStats(box) {
  try {
    const c = await api("/v1/coverage");
    box.replaceChildren(
      ...c.items
        .filter((i) => i.count > 0)
        .map((i) =>
          el("span", {}, el("b", { text: i.count.toLocaleString("en-US") }), ` ${i.label}`),
        ),
    );
  } catch {
    box.replaceChildren();
  }
}

function renderResults(box, items) {
  if (!items.length)
    return void box.replaceChildren(
      el("div", { class: "none", text: "No match. Try another spelling." }),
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
            "div",
            { class: "t" },
            el(
              "a",
              { class: "name", href: `/g/${encodeURIComponent(r.id)}`, "data-link": true },
              r.label,
            ),
            r.no_website ? [" ", el("span", { class: "pill no", text: "No website" })] : null,
          ),
          el(
            "a",
            {
              class: "btn sec",
              href: `/v1/governments/${encodeURIComponent(r.id)}/export`,
              download: true,
            },
            "Export",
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
                    : el("span", { class: "pill no", text: "Not found yet" }),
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

function sectionCard(s) {
  return el(
    "div",
    { class: "card" },
    el(
      "div",
      { class: "sec-h" },
      el("h2", { text: s.title }),
      s.status === "none" ? el("span", { class: "pill no", text: "No data" }) : null,
    ),
    sectionBody(s),
    s.note ? el("p", { class: "hint", text: s.note }) : null,
    srcLine(s),
  );
}

async function government(id) {
  topbar.classList.remove("on-home");
  main.replaceChildren(el("p", { class: "lead", text: "Loading…" }));
  try {
    const g = await api(`/v1/governments/${encodeURIComponent(id)}`);
    document.title = `${g.name}, ${g.state_name} · Open Data Works`;
    trackView(g.state_name);
    setCanonical(`/g/${encodeURIComponent(g.id)}`);
    const typeWord =
      { county: "County", municipal: "Municipality", township: "Township" }[g.gov_type] ||
      g.gov_type;
    main.replaceChildren(
      el("h1", { class: "page", text: g.name }),
      el(
        "p",
        { class: "lead" },
        `${typeWord} · ${g.state_name}`,
        g.population !== null ? ` · population ${g.population.toLocaleString("en-US")} ` : " ",
        el("small", {
          text: `(${g.population_source}${g.population_source_date ? `, ${g.population_source_date}` : ""})`,
        }),
      ),
      el(
        "p",
        {},
        el(
          "a",
          {
            class: "btn",
            href: `/v1/governments/${encodeURIComponent(g.id)}/export`,
            download: true,
          },
          "Export",
        ),
      ),
      el("p", { class: "hint", text: "One CSV per section plus a JSON file, in a zip." }),
      ...g.sections.map(sectionCard),
      reportLink(g),
    );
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
    " for this government.",
  );
}

// ── Routing ───────────────────────────────────────────────────────────────────────────────────
function route() {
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
  route();
});
window.addEventListener("popstate", route);
renderChrome();
route();
