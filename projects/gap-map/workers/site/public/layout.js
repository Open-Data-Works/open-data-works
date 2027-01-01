// Shared by every page: the DOM helper, the API helper, the header, the footer and the contact
// address. Plain JavaScript, no build. Everything from the API is written with textContent.

import { startAnalytics, trackError } from "./analytics.js";

export function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

export async function api(path) {
  let res;
  try {
    res = await fetch(path, { headers: { Accept: "application/json" } });
  } catch (err) {
    trackError("api_network", path.split("?")[0]);
    throw err;
  }
  if (!res.ok) {
    // The route and status only: a search's text is never put in an error report.
    trackError(
      `api_${res.status}`,
      path.split("?")[0].replace(/^\/v1\/governments\/[^/]+/, "/v1/governments/:id"),
    );
    const err = new Error(String(res.status));
    err.status = res.status;
    // The daily backup: the database answers nobody for a few minutes.
    err.backup = (await res.json().catch(() => null))?.error_kind === "db_exporting";
    throw err;
  }
  return res.json();
}

// The contact address is joined here, at render time, so it is not written out in the page source
// (a small shield against address harvesters, nothing more). It forwards to the project's inbox.
const CONTACT_PARTS = ["contact", "opendataworks.org"];
export const contactAddress = () => CONTACT_PARTS.join("@");

/** A mailto: link; `subject` is optional and percent-encoded. Nothing is sent or stored by the site. */
export function mailtoHref(subject) {
  return `mailto:${contactAddress()}${subject ? `?subject=${encodeURIComponent(subject)}` : ""}`;
}

/** Fill every element marked data-contact with a tappable mailto link showing the address. */
export function fillContacts(root = document) {
  for (const node of root.querySelectorAll("[data-contact]")) {
    node.replaceChildren(el("a", { href: mailtoHref(), text: contactAddress() }));
  }
}

export const REPO_URL = "https://github.com/Open-Data-Works/open-data-works";

// The header's task links and the line the phone Menu shows under each. The same list is
// SITE_NAV in core/src/site-chrome.ts (the static header every page carries); a site test fails
// when the two drift.
const NAV = [
  ["/explore", "Explore", "Filter all governments, export a list"],
  ["/data", "Data", "Free bulk files and API"],
  ["/topics", "Topics", "Data centers, tax breaks, opioid money, more"],
  ["/findings", "Findings", "Questions answered from the data"],
  ["/accuracy", "Accuracy", "How we check, misses included"],
  ["/about", "About", ""],
];

/** The phone layout ends here: from this width the links sit on one line in the header. */
const WIDE = "(min-width: 760px)";

function here() {
  return location.pathname.replace(/\/$/, "") || "/";
}

const wordmark = (attrs) =>
  el(
    "a",
    { href: "/", class: "word", ...attrs },
    el("span", { class: "mark", "aria-hidden": "true" }, el("i"), el("i"), el("i")),
    "Open Data Works",
  );

const navLinks = (path, withNotes) =>
  NAV.map(([href, text, note]) =>
    el(
      "a",
      { href, "aria-current": path === href ? "page" : null },
      text,
      withNotes && note ? el("small", { text: note }) : null,
    ),
  );

/**
 * The phone Menu: a sheet over a scrim. Opens from the Menu button; closes with Close, a tap on
 * the scrim or Escape. Focus moves into the sheet, Tab stays inside it, and focus returns to the
 * Menu button on close.
 */
function menu(top, path) {
  const button = el(
    "button",
    { type: "button", class: "menubtn", "aria-expanded": "false", "aria-controls": "menu" },
    "Menu",
  );
  const close = el("button", { type: "button", class: "menubtn" }, "Close");
  const panel = el(
    "div",
    { class: "panel", role: "dialog", "aria-modal": "true", "aria-label": "Menu" },
    el("div", { class: "x" }, wordmark({ tabindex: "-1" }), close),
    el("nav", { "aria-label": "Menu" }, navLinks(path, true)),
  );
  const sheet = el("div", { class: "sheet", id: "menu", hidden: true }, panel);
  const focusable = () => [...panel.querySelectorAll("a[href]:not([tabindex='-1']), button")];
  const isOpen = () => !sheet.hidden;
  function setOpen(open, restoreFocus = true) {
    if (open === isOpen()) return;
    sheet.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    document.documentElement.classList.toggle("menu-open", open);
    if (open) close.focus();
    else if (restoreFocus) button.focus();
  }
  button.addEventListener("click", () => setOpen(true));
  close.addEventListener("click", () => setOpen(false));
  sheet.addEventListener("click", (e) => {
    if (e.target === sheet) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (!isOpen()) return;
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Tab") {
      const items = focusable();
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      } else if (!panel.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  // Following a link inside the app (data-link) or growing past the phone width closes it.
  panel.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest("a[href]")) setOpen(false, false);
  });
  const wide = window.matchMedia(WIDE);
  wide.addEventListener("change", () => {
    if (wide.matches) setOpen(false, false);
  });
  top.classList.add("has-menu");
  return [button, sheet];
}

/**
 * The header for the current page: the wordmark, the task links (one line from 760px) and, on a
 * phone, the Menu button. The footer is static HTML in every page (core/src/site-chrome.ts); this
 * only marks the current page in it.
 */
export function renderChrome() {
  startAnalytics();
  const top = document.getElementById("topbar");
  const foot = document.getElementById("foot");
  const path = here();
  if (top) {
    top.replaceChildren(
      wordmark({ "data-link": document.body.dataset.page === "app" }),
      el("nav", { class: "dnav", "aria-label": "Main" }, navLinks(path, false)),
      ...menu(top, path),
    );
  }
  if (foot)
    for (const a of foot.querySelectorAll("a[href]"))
      if (a.getAttribute("href") === path) a.setAttribute("aria-current", "page");
}

/**
 * "17:30" as "5:30 PM"; "" when there is none. Midnight and 23:59 are what a meeting site stores when
 * nobody typed a time (core/src/meeting-time.ts), so they are not shown as start times.
 */
export function clockText(t) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t || "");
  if (!m || t === "00:00" || t === "23:59") return "";
  return `${Number(m[1]) % 12 || 12}:${m[2]} ${Number(m[1]) < 12 ? "AM" : "PM"}`;
}
