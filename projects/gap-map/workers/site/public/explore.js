// Explore: filters in the address, a live match count, an instant download for small results and a
// request for a link by email for big ones. The form is built from GET /v1/explore/options, so the
// lists of states, types, essentials and platforms are never written out here. Everything from the
// API is written with textContent (el() in layout.js).
import { api, el, renderChrome } from "./layout.js";

renderChrome();

const fmt = (n) => n.toLocaleString("en-US");
const form = document.getElementById("explore");
const result = document.getElementById("result");
const countEl = document.getElementById("count");
const actions = document.getElementById("actions");
const bar = document.getElementById("bar");
const barCount = document.getElementById("barcount");

let options = null;
const params = new URLSearchParams(location.search);
const listOf = (name) =>
  (params.get(name) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** A group of checkboxes for one list parameter; `open` keeps long lists collapsed. */
function checks(name, legend, items, { collapse = false } = {}) {
  const selected = new Set(listOf(name).map((s) => s.toLowerCase()));
  const boxes = items.map((i) =>
    el(
      "label",
      { class: "chk" },
      el("input", {
        type: "checkbox",
        name,
        value: i.value,
        checked: selected.has(i.value.toLowerCase()),
      }),
      el("span", { text: i.label }),
    ),
  );
  const body = el("div", { class: "chks" }, boxes);
  if (!collapse) {
    return el("fieldset", { class: "fs" }, el("legend", { text: legend }), body);
  }
  return el(
    "details",
    { class: "fs", open: selected.size > 0 },
    el("summary", { text: legend }),
    body,
  );
}

function radios(name, legend, items, current) {
  return el(
    "fieldset",
    { class: "fs" },
    el("legend", { text: legend }),
    el(
      "div",
      { class: "chks" },
      items.map((i) =>
        el(
          "label",
          { class: "chk" },
          el("input", { type: "radio", name, value: i.value, checked: i.value === current }),
          el("span", { text: i.label }),
        ),
      ),
    ),
  );
}

function field(label, input, hint) {
  return el(
    "label",
    { class: "fld" },
    el("span", { text: label }),
    input,
    hint ? el("small", { text: hint }) : null,
  );
}

function build() {
  const o = options;
  const sectionsOn = listOf("sections");
  const sectionDefaults = sectionsOn.length ? sectionsOn : o.default_sections;
  form.replaceChildren(
    el("h2", { text: "Filters" }),
    checks(
      "state",
      "State",
      o.states.map((s) => ({ value: s.code, label: s.name })),
      { collapse: true },
    ),
    el(
      "div",
      { class: "row" },
      field(
        "County",
        el("input", {
          type: "text",
          name: "county",
          value: listOf("county").join(","),
          inputmode: "text",
        }),
        "Name, with or without “County”. Separate several with commas.",
      ),
    ),
    checks(
      "type",
      "Kind of government",
      o.types.map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) })),
    ),
    el(
      "div",
      { class: "row" },
      field(
        "Population at least",
        el("input", {
          type: "number",
          name: "pop_min",
          min: "0",
          step: "1",
          inputmode: "numeric",
          value: params.get("pop_min") || "",
        }),
      ),
      field(
        "Population at most",
        el("input", {
          type: "number",
          name: "pop_max",
          min: "0",
          step: "1",
          inputmode: "numeric",
          value: params.get("pop_max") || "",
        }),
      ),
    ),
    checks(
      "website",
      "Website",
      o.website.map((w) => ({ value: w.key, label: w.label })),
    ),
    radios(
      "gov",
      "Web address",
      [
        { value: "", label: "Any" },
        { value: "yes", label: "Ends in .gov" },
        { value: "no", label: "Does not end in .gov" },
      ],
      params.get("gov") || "",
    ),
    checks(
      "essentials",
      "Where it publishes (all you tick)",
      o.essentials.map((e) => ({ value: e.key, label: e.label })),
    ),
    checks(
      "platform",
      "Platform used",
      o.platforms.map((p) => ({ value: p, label: p })),
      { collapse: true },
    ),
    el(
      "div",
      { class: "row" },
      field(
        "Last checked",
        el(
          "select",
          { name: "checked" },
          el("option", { value: "", text: "Any time" }),
          o.checked.map((c) =>
            el("option", {
              value: c.key,
              text: c.label,
              selected: params.get("checked") === c.key,
            }),
          ),
        ),
      ),
    ),
    el("h2", { class: "gap", text: "Download" }),
    el(
      "fieldset",
      { class: "fs" },
      el("legend", { text: "Columns to include" }),
      el(
        "div",
        { class: "chks" },
        o.sections.map((s) =>
          el(
            "label",
            { class: "chk" },
            el("input", {
              type: "checkbox",
              name: "sections",
              value: s.key,
              checked: sectionDefaults.includes(s.key),
            }),
            el("span", { text: s.label }),
          ),
        ),
      ),
      el("p", {
        class: "hint",
        text: "Id, name, kind, state, county and population are always included.",
      }),
    ),
    radios(
      "format",
      "File type",
      o.formats.map((f) => ({ value: f, label: f.toUpperCase() })),
      params.get("format") || "csv",
    ),
    el(
      "p",
      { class: "hint" },
      el("button", { type: "button", class: "btn sec", id: "reset", text: "Clear filters" }),
    ),
  );
}

/** The form's current values as a query string (empty values left out). */
function query() {
  const p = new URLSearchParams();
  const group = (name) =>
    [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((i) => i.value);
  for (const name of ["state", "type", "website", "essentials", "platform"]) {
    if (group(name).length) p.set(name, group(name).join(","));
  }
  const county = form.elements.county.value.trim();
  if (county) p.set("county", county);
  for (const name of ["pop_min", "pop_max"]) {
    const v = form.elements[name].value.trim();
    if (v !== "") p.set(name, v);
  }
  const gov = form.querySelector('input[name="gov"]:checked');
  if (gov && gov.value) p.set("gov", gov.value);
  if (form.elements.checked.value) p.set("checked", form.elements.checked.value);
  const sections = group("sections");
  const isDefault =
    sections.length === options.default_sections.length &&
    sections.every((s) => options.default_sections.includes(s));
  if (sections.length && !isDefault) p.set("sections", sections.join(","));
  const fmtv = form.querySelector('input[name="format"]:checked');
  if (fmtv && fmtv.value !== "csv") p.set("format", fmtv.value);
  return p.toString();
}

let seq = 0;
let timer = 0;

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(update, 250);
  countEl.textContent = "Counting…";
}

async function update() {
  const q = query();
  history.replaceState(null, "", q ? `/explore?${q}` : "/explore");
  const mine = ++seq;
  // What the file holds does not change the count: left out, so the answer comes from the cache.
  const counted = new URLSearchParams(q);
  counted.delete("sections");
  counted.delete("format");
  const cq = counted.toString();
  let data;
  try {
    data = await api(`/v1/explore/count${cq ? `?${cq}` : ""}`);
  } catch (err) {
    if (mine !== seq) return;
    countEl.textContent =
      err.status === 429
        ? "Too many requests for a moment. Wait a few seconds and change a filter."
        : err.status === 400
          ? "Those filters cannot be combined. Clear one and try again."
          : "The count is briefly unavailable. Try again shortly.";
    actions.replaceChildren();
    return;
  }
  if (mine !== seq) return; // a newer change already asked
  barCount.textContent = `${fmt(data.count)} match`;
  countEl.replaceChildren(
    el("b", { text: fmt(data.count) }),
    data.count === 1 ? " government matches." : " governments match.",
  );
  showActions(q, data);
}

function showActions(q, data) {
  if (data.count === 0) {
    actions.replaceChildren(el("p", { class: "none", text: "Nothing matches. Loosen a filter." }));
    return;
  }
  const label =
    form.querySelector('input[name="format"]:checked')?.value === "json" ? "JSON" : "CSV";
  if (data.instant) {
    actions.replaceChildren(
      el(
        "a",
        { class: "btn", href: `/v1/explore/export${q ? `?${q}` : ""}`, download: "" },
        `Download ${label}`,
      ),
      el("p", { class: "hint", text: `Up to ${fmt(data.instant_max)} rows download at once.` }),
    );
    return;
  }
  actions.replaceChildren(
    el("p", {
      class: "hint",
      text: `More than ${fmt(data.instant_max)} rows is too many to download at once. Narrow the filters, or get a link by email.`,
    }),
    emailForm(q, data.count),
  );
}

function emailForm(q, count) {
  if (!options.emailed_exports) {
    return el("p", {
      class: "none",
      text: "Emailed exports are unavailable right now. Narrow the filters to download at once.",
    });
  }
  const status = el("p", { class: "hint", role: "status", "aria-live": "polite" });
  const input = el("input", {
    type: "email",
    name: "email",
    required: true,
    autocomplete: "email",
    maxlength: "254",
  });
  const btn = el("button", { class: "btn", type: "submit", text: "Email me the link" });
  const f = el(
    "form",
    { class: "mail" },
    field("Your email address", input),
    btn,
    el("p", {
      class: "hint",
      text: "We use your address only to send this one link, then delete it. No newsletters. The link works for 7 days.",
    }),
    status,
  );
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    btn.disabled = true;
    status.textContent = "Sending the request…";
    try {
      const res = await fetch("/v1/explore/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ email: input.value, query: q }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        input.value = "";
        status.textContent = `Requested ${fmt(count)} rows. Watch your inbox: the link arrives in a few minutes (check spam).`;
        return;
      }
      status.textContent = body.error || "The request failed. Try again shortly.";
    } catch {
      status.textContent = "The request failed. Check your connection and try again.";
    } finally {
      btn.disabled = false;
    }
  });
  return f;
}

(async function init() {
  try {
    options = await api("/v1/explore/options");
  } catch {
    form.classList.remove("hidden");
    form.replaceChildren(
      el("p", { class: "none", text: "The filters are briefly unavailable. Try again shortly." }),
    );
    return;
  }
  build();
  form.classList.remove("hidden");
  result.classList.remove("hidden");
  bar.classList.remove("hidden");
  form.addEventListener("input", schedule);
  form.addEventListener("change", schedule);
  form.addEventListener("submit", (ev) => ev.preventDefault());
  document.getElementById("reset").addEventListener("click", () => location.assign("/explore"));
  await update();
})();
