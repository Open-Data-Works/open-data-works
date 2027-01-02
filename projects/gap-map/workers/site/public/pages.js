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
        text: `Source: GET /v1/coverage, counted once a day${c.as_of ? `, last on ${c.as_of.slice(0, 10)}` : ""}.`,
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

/** "Meeting platforms": each platform, whether we read it, and why, with the day we looked. */
function meetingPlatforms(list) {
  const box = document.getElementById("meeting-platforms-table");
  if (!box || !Array.isArray(list)) return;
  box.replaceChildren(
    table(
      ["Platform", "Do we read it?", "Why"],
      list.map((p) => [el("b", { text: p.name }), p.read, p.reason ?? "We have a reader for it."]),
    ),
  );
}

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
    const platforms = document.getElementById("meeting-platforms-table");
    if (platforms) unavailable(platforms, "The platform list");
    return;
  }
  meetingPlatforms(d.meeting_platforms);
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

// ── Bulk download (Data): sizes, rows and "Last changed" from /data/latest/manifest.json ────
const mb = (bytes) =>
  bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`;

async function bulk() {
  const status = document.getElementById("bulk-status");
  if (!status) return;
  let m;
  try {
    const res = await fetch("/data/latest/manifest.json");
    if (!res.ok) throw new Error(String(res.status));
    m = await res.json();
  } catch {
    status.replaceChildren(
      "No file is published yet, or the manifest is briefly unavailable. ",
      "The links below work once the first build is published.",
    );
    return;
  }
  status.replaceChildren(
    el("b", { text: "Last changed: " }),
    `${m.build_date}. Schema version ${m.schema_version}. `,
    el("a", { href: "/data/latest/manifest.json", text: "manifest.json" }),
    " lists each file's rows, bytes and sha256.",
  );
  for (const f of m.files) {
    const link = document.querySelector(`#bulk-table a[href="/data/latest/${f.name}"]`);
    if (!link) continue;
    link.after(el("div", { class: "sm", text: `${mb(f.bytes)}, ${fmt(f.rows)} rows` }));
  }
}

// The Zenodo concept DOI, once the first deposit exists (the page says "to be assigned" until then).
async function concept() {
  const box = document.getElementById("concept-doi");
  if (!box) return;
  try {
    const res = await fetch("/data/zenodo.json");
    if (!res.ok) return;
    const z = await res.json();
    if (typeof z.concept_doi !== "string" || !/^10\.\d{4,9}\/\S+$/.test(z.concept_doi)) return;
    box.replaceChildren(el("a", { href: `https://doi.org/${z.concept_doi}`, text: z.concept_doi }));
  } catch {
    // The placeholder text stays.
  }
}

if (page === "about") void coverage();
if (page === "data") {
  void dictionary();
  void bulk();
  void concept();
}

// "Report a problem" on a topic page: a link to Contact without JavaScript, the Report sheet with
// it. The page's address goes in the link field, so we know which topic or item is meant.
async function reportLinks() {
  const links = [...document.querySelectorAll("a[data-report-url]")];
  if (!links.length) return;
  const { reportButton } = await import("./report.js");
  for (const a of links)
    a.replaceWith(
      reportButton(a.textContent, {
        governmentId: null,
        section: "site",
        url: a.dataset.reportUrl,
      }),
    );
}
void reportLinks();
