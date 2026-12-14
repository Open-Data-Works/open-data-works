// Content pages (About, Data, Contact, Terms, Privacy, Accessibility): the text is in each HTML
// file and works without JavaScript; this adds the header, footer, contact link and live numbers.
import { trackView } from "./analytics.js";
import { api, el, fillContacts, renderChrome } from "./layout.js";

const page = document.body.dataset.page;
renderChrome();
fillContacts();
trackView();

const fmt = (n) => n.toLocaleString("en-US");
const unavailable = (box, what) =>
  box.replaceChildren(
    el("p", { class: "none", text: `${what} is briefly unavailable. Try again shortly.` }),
  );

// ── Live coverage (About) ────────────────────────────────────────────────────────────────────
async function coverage() {
  const box = document.getElementById("coverage");
  if (!box) return;
  try {
    const c = await api("/v1/coverage");
    const pct = (n) => `${((n / c.total) * 100).toFixed(1)}%`;
    box.replaceChildren(
      el("p", { class: "sm", text: `Of ${fmt(c.total)} active governments in the directory:` }),
      el(
        "ul",
        { class: "ol" },
        c.items.map((i) =>
          el("li", {}, el("b", { text: fmt(i.count) }), ` ${i.label} (${pct(i.count)})`),
        ),
      ),
      el("p", {
        class: "src",
        text: "Source: GET /v1/coverage, recomputed at most every 15 minutes.",
      }),
    );
  } catch {
    unavailable(box, "The live count");
  }
}

// ── Data page: everything below comes from GET /v1/dictionary ───────────────────────────────
function table(head, rows) {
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
          head.map((h) => el("th", { text: h })),
        ),
      ),
      el(
        "tbody",
        {},
        rows.map((r) =>
          el(
            "tr",
            {},
            r.map((c) => el("td", {}, c)),
          ),
        ),
      ),
    ),
  );
}
const code = (t) => el("code", { text: t });
const fieldRows = (fields) => fields.map((f) => [code(f.name), f.description]);

async function dictionary() {
  const box = document.getElementById("dictionary");
  const apiBox = document.getElementById("api-routes");
  if (!box || !apiBox) return;
  let d;
  try {
    d = await api("/v1/dictionary");
  } catch {
    unavailable(apiBox, "The route list");
    unavailable(box, "The field dictionary");
    return;
  }
  apiBox.replaceChildren(
    el(
      "p",
      {},
      `Limits are per client address, per route, per ${d.rate_limit.window_seconds} seconds. Past the limit the API answers ${d.rate_limit.exceeded}. ${d.rate_limit.note}`,
    ),
    table(
      ["Route", "What it does", "Limit"],
      d.routes.map((r) => [
        [
          code(`${r.method} ${r.path}`),
          r.params.length
            ? el(
                "div",
                { class: "sm" },
                r.params.map((p) => `${p.name}: ${p.description} `),
              )
            : null,
        ],
        [r.summary, el("div", { class: "sm", text: r.response })],
        `${r.per_minute} a minute`,
      ]),
    ),
  );
  box.replaceChildren(
    el("h3", { text: "A government" }),
    table(["Field", "Meaning"], fieldRows(d.government_fields)),
    el("h3", { text: "Every section" }),
    table(["Field", "Meaning"], fieldRows(d.section_fields)),
    el("h3", { text: "Columns by section" }),
    el("p", {
      class: "sm",
      text: "These are the keys of each row in a section's rows list, and the columns of its CSV in the export.",
    }),
    ...d.sections.map((s) =>
      el(
        "details",
        { class: "card" },
        el("summary", {}, el("b", { text: s.title }), " ", code(s.id)),
        table(["Column", "Meaning"], fieldRows(s.columns)),
      ),
    ),
  );
}

if (page === "about") void coverage();
if (page === "data") {
  void dictionary();
}
