// The Report sheet (Desk ruling odw-reports-and-sources-2026-12-20; design:
// docs/design/town-page-sources-2026-12-20.html). Four choices, an optional note and link, no
// name or email. Posts to /v1/reports (core/src/reports.ts holds the rules). Closes with Cancel,
// Escape or a tap on the scrim; focus moves into the sheet, stays inside it, and returns to the
// button that opened it. Plain JavaScript, no build; text is written with textContent only.
import { track } from "./analytics.js";
import { el } from "./layout.js";

/**
 * The four choices, in the sheet's order. The same keys and words as REPORT_KINDS and
 * REPORT_KIND_LABELS in core/src/reports.ts; a site test fails when they drift.
 */
export const REPORT_KINDS = [
  ["missing", "Something is missing"],
  ["wrong", "Something is wrong"],
  ["outdated", "It's out of date"],
  ["more_data", "There's more data here we could read"],
];

/** The hidden field people never see (core REPORT_HONEYPOT_FIELD). */
export const HONEYPOT = "homepage";
/** Core's limits (REPORT_NOTE_MAX, REPORT_URL_MAX); the server checks them again. */
export const NOTE_MAX = 1000;
export const URL_MAX = 500;

/** Words for every place a report can point at (core REPORT_SECTIONS). */
export const SECTION_LABELS = {
  website: "Website",
  site_map: "Where things are on its website",
  meetings: "Meetings",
  officials: "Officials",
  finance: "Finance",
  employment: "Employment",
  building_permits: "Building permits",
  bridges: "Bridges",
  federal_grants: "Federal grants",
  drinking_water: "Drinking water",
  sewage_plants: "Sewage plants",
  voter_turnout: "Voters and turnout",
  public_libraries: "Public libraries",
  electric_utility: "Electric utility",
  public_transit: "Public transit",
  property_tax: "Property tax",
  pensions: "Local pensions",
  pension_investments: "Pension investments",
  opioid_payments: "Opioid settlement payments",
  page: "The whole page",
  sources: "What we have, and from where",
  meetings_list: "All meetings",
  site: "The site",
};

let sheet = null;
let opener = null;
let target = null;

function build() {
  const title = el("h2", { id: "rs-title", text: "Report something" });
  const ctx = el("p", { class: "ctx", id: "rs-ctx" });
  const choices = el(
    "fieldset",
    { class: "choices" },
    el("legend", { class: "fl", text: "What did you find?" }),
    REPORT_KINDS.map(([key, label], i) =>
      el(
        "label",
        {},
        el("input", { type: "radio", name: "kind", value: key, checked: i === 0 }),
        ` ${label}`,
      ),
    ),
  );
  const note = el("textarea", {
    id: "rs-note",
    name: "note",
    rows: "3",
    maxlength: String(NOTE_MAX),
    placeholder: "e.g. Council agendas are on CivicClerk now",
  });
  const url = el("input", {
    id: "rs-url",
    name: "url",
    type: "url",
    inputmode: "url",
    maxlength: String(URL_MAX),
    placeholder: "https://",
    autocomplete: "off",
  });
  // A field for bots: hidden from people and from screen readers, never focused.
  const trap = el(
    "div",
    { class: "hp", "aria-hidden": "true" },
    el("label", { for: "rs-hp", text: "Leave this empty" }),
    el("input", { id: "rs-hp", name: HONEYPOT, tabindex: "-1", autocomplete: "off" }),
  );
  const error = el("p", { class: "err", role: "alert", id: "rs-err", hidden: true });
  const send = el("button", { type: "submit", class: "btn" }, "Send report");
  const cancel = el("button", { type: "button", class: "btn sec", "data-close": true }, "Cancel");
  const form = el(
    "form",
    { id: "rs-form", novalidate: true },
    choices,
    el("label", { class: "fl", for: "rs-note", text: "What did you see? (optional)" }),
    note,
    el("label", { class: "fl", for: "rs-url", text: "A link that shows it (optional)" }),
    url,
    trap,
    error,
    el("div", { class: "act" }, send, cancel),
    el("p", {
      class: "sm",
      text: "No name or email needed. What you write stays private; reports are reviewed, and fixes go through the same checks as everything else. Each report and our answer are listed on the Reports page.",
    }),
  );
  const thanks = el(
    "div",
    { class: "thanks", id: "rs-thanks", hidden: true },
    el("h2", { text: "Thank you", tabindex: "-1" }),
    el(
      "p",
      {},
      "We got it. Fixes show up here after they pass our checks. You can follow it on the ",
      el("a", { href: "/reports" }, "Reports page"),
      ".",
    ),
    el("button", { type: "button", class: "btn sec", "data-close": true }, "Close"),
  );
  const panel = el(
    "div",
    { class: "panel", role: "dialog", "aria-modal": "true", "aria-labelledby": "rs-title" },
    title,
    ctx,
    form,
    thanks,
  );
  const root = el("div", { class: "rsheet", id: "report-sheet", hidden: true }, panel);

  root.addEventListener("click", (e) => {
    if (e.target === root) close();
    else if (e.target instanceof Element && e.target.closest("[data-close]")) close();
  });
  document.addEventListener("keydown", (e) => {
    if (root.hidden) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      const items = [...panel.querySelectorAll("input, textarea, button, a[href]")].filter(
        (n) =>
          !n.closest("[hidden]") &&
          !n.closest(".hp") &&
          !n.disabled &&
          (n.type !== "radio" || n.checked),
      );
      const first = items[0];
      const last = items[items.length - 1];
      if (!panel.contains(document.activeElement)) {
        e.preventDefault();
        first?.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void submit();
  });

  async function submit() {
    error.hidden = true;
    const link = url.value.trim();
    if (link && !/^https?:\/\/\S+$/i.test(link)) {
      error.textContent = "The link must start with http:// or https://.";
      error.hidden = false;
      url.focus();
      return;
    }
    const kind = form.querySelector('input[name="kind"]:checked')?.value || REPORT_KINDS[0][0];
    send.disabled = true;
    send.textContent = "Sending…";
    try {
      const res = await fetch("/v1/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          government_id: target.governmentId,
          section: target.section,
          kind,
          note: note.value,
          url: link,
          [HONEYPOT]: form.querySelector(`[name="${HONEYPOT}"]`).value,
        }),
      });
      if (!res.ok) {
        let msg = "Could not send. Try again in a moment.";
        try {
          const body = await res.json();
          if (res.status === 400 && typeof body.error === "string") msg = body.error;
        } catch {
          /* keep the plain message */
        }
        if (res.status === 429) msg = "Too many reports from here. Wait a minute and try again.";
        throw new Error(msg);
      }
      form.hidden = true;
      thanks.hidden = false;
      thanks.querySelector("h2").focus();
    } catch (err) {
      error.textContent =
        err instanceof Error && err.message !== "Failed to fetch"
          ? err.message
          : "Could not send. Try again in a moment.";
      error.hidden = false;
    } finally {
      send.disabled = false;
      send.textContent = "Send report";
    }
  }

  document.body.append(root);
  return { root, form, thanks, ctx, note, url, error };
}

function close() {
  if (!sheet || sheet.root.hidden) return;
  sheet.root.hidden = true;
  document.documentElement.classList.remove("menu-open");
  opener?.focus();
  opener = null;
}

/**
 * Opens the sheet for one place on the page. `t`: { governmentId (null for the site itself),
 * governmentName, section (a core REPORT_SECTIONS value), url (optional: fills the link field) }.
 * `from` is the button that opened it.
 */
export function openReport(t, from) {
  sheet ||= build();
  target = t;
  opener = from || null;
  sheet.ctx.textContent = [t.governmentName, SECTION_LABELS[t.section] || t.section]
    .filter(Boolean)
    .join(" · ");
  sheet.form.reset();
  sheet.url.value = t.url || "";
  sheet.form.hidden = false;
  sheet.thanks.hidden = true;
  sheet.error.hidden = true;
  sheet.root.hidden = false;
  document.documentElement.classList.add("menu-open");
  sheet.form.querySelector('input[name="kind"]').focus();
  track("report", { name: t.section });
}

/** A "Report" button for one place on the page. */
export function reportButton(text, t) {
  const b = el("button", { type: "button", class: "rep" }, text);
  b.addEventListener("click", () => openReport(t, b));
  return b;
}
