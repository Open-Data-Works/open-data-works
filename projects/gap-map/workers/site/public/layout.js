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

const NAV = [
  ["/explore", "Explore"],
  ["/data", "Data"],
  ["/accuracy", "Accuracy"],
  ["/findings", "Findings"],
  ["/about", "About"],
  ["/contact", "Contact"],
];

const FOOTER_LINKS = [
  ["/explore", "Explore"],
  ["/about", "About"],
  ["/data", "Data"],
  ["/accuracy", "Accuracy"],
  ["/findings", "Findings"],
  ["/contact", "Contact"],
  ["/terms", "Terms"],
  ["/privacy", "Privacy"],
  ["/accessibility", "Accessibility"],
];

function here() {
  return location.pathname.replace(/\/$/, "") || "/";
}

/** Header (wordmark + nav) and footer for the current page. */
export function renderChrome() {
  startAnalytics();
  const top = document.getElementById("topbar");
  const foot = document.getElementById("foot");
  const path = here();
  if (top) {
    top.replaceChildren(
      el(
        "a",
        { href: "/", class: "word", "data-link": document.body.dataset.page === "app" },
        el("span", { class: "mark", "aria-hidden": "true" }),
        "Open Data Works",
      ),
      el(
        "nav",
        { "aria-label": "Main" },
        NAV.map(([href, text]) =>
          el("a", { href, "aria-current": path === href ? "page" : null }, text),
        ),
      ),
    );
  }
  if (foot) {
    foot.replaceChildren(
      el(
        "nav",
        { "aria-label": "Footer" },
        FOOTER_LINKS.map(([href, text]) =>
          el("a", { href, "aria-current": path === href ? "page" : null }, text),
        ),
        el("a", { href: REPO_URL, rel: "noopener noreferrer" }, "Code"),
      ),
      el(
        "p",
        {},
        "Code: Apache-2.0. Website list: CC0 1.0. Other data: CC BY 4.0. ",
        el("a", { href: "/data#license" }, "Licenses"),
        ".",
      ),
      el(
        "p",
        {},
        "Support: Open Data Works has one maintainer and no funding channel yet. ",
        el("a", { href: "/about#support" }, "Support this work"),
        ".",
      ),
    );
  }
}
