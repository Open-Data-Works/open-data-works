// "The numbers" on a government's page: one card per dataset, drawn from the api's `numbers` block
// (core/src/numbers.ts is the registry: it writes every sentence, period, source and caution, so
// a new dataset needs no change here). A card keeps the address its old section had (#s-finance,
// #s-employment, ...), and so does the line that says why a dataset is missing.
// Plain JavaScript, no build; text is written with textContent only.
import { el } from "./layout.js";
import { reportButton } from "./report.js";

const SITE = "https://opendataworks.org";
const BASIS_CLASS = {
  partly_estimated: "t-warn",
  estimated: "t-warn",
  calculated: "t-none",
  census_record: "t-none",
};
const isWebUrl = (u) => typeof u === "string" && /^https?:\/\//i.test(u);
const outLink = (href, text) =>
  isWebUrl(href)
    ? el("a", { href, rel: "noopener noreferrer" }, text)
    : document.createTextNode(text);

function detailRow(d) {
  if (d.heading) return el("h4", {}, d.url ? outLink(d.url, d.label) : d.label);
  return el(
    "div",
    { class: "kv" },
    el("span", {}, d.url ? outLink(d.url, d.label) : d.label),
    el("span", {}, el("b", { text: d.value ?? "" })),
  );
}

function copyButton(c, gov, out) {
  const text = `${c.citation}, via Open Data Works, ${SITE}/g/${encodeURIComponent(gov.id)}`;
  const b = el("button", { type: "button", class: "rep" }, "Copy with source");
  b.setAttribute("aria-label", `Copy with source: ${c.label}`);
  b.addEventListener("click", () => {
    void (async () => {
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        /* No clipboard permission: the text is shown to select. */
      }
      out.textContent = `${ok ? "Copied: " : "Select and copy: "}${text}`;
    })();
  });
  return b;
}

function card(c, gov) {
  const id = `s-${c.section}`;
  const details = el(
    "div",
    { class: "nmore", id: `${id}-d`, hidden: true },
    c.details.map(detailRow),
    el("h4", { text: "Before you use it" }),
    el(
      "ul",
      {},
      c.cautions.map((x) => el("li", { text: x })),
    ),
    reportButton("Report a wrong figure", {
      governmentId: gov.id,
      governmentName: gov.name,
      section: c.section,
    }),
  );
  const more = el("button", { type: "button", class: "rep nshow" });
  const show = (open) => {
    details.hidden = !open;
    const words = open ? "Hide details" : "Show details";
    more.textContent = words;
    more.setAttribute("aria-label", `${words}: ${c.label}`);
    more.setAttribute("aria-expanded", String(open));
  };
  more.setAttribute("aria-controls", `${id}-d`);
  more.addEventListener("click", () => show(details.hidden));
  show(false);
  const copied = el("p", { class: "copied", role: "status" });
  return el(
    "li",
    { class: "nrow", id },
    el(
      "div",
      { class: "ntop" },
      el("h3", { text: c.label }),
      el("span", { class: `tag ${BASIS_CLASS[c.basis] || ""}`.trim(), text: c.basis_label }),
    ),
    el("p", { class: "nbig", text: c.headline }),
    el(
      "p",
      { class: "nmeta" },
      el("b", { text: c.period }),
      " · ",
      outLink(c.source.url, c.source.label),
    ),
    el("div", { class: "nact" }, more, copyButton(c, gov, copied)),
    copied,
    details,
  );
}

/** The block, or null when the api sent none. */
export function numbersBlock(gov) {
  const n = gov.numbers;
  if (!n) return null;
  return el(
    "section",
    { class: "numbers", id: "numbers", "aria-labelledby": "numbers-h" },
    el("h2", { id: "numbers-h", text: "The numbers" }),
    el("p", { class: "how", text: n.intro }),
    n.cards.length
      ? el(
          "ul",
          { class: "ngrid" },
          n.cards.map((c) => card(c, gov)),
        )
      : null,
    n.missing.length
      ? el(
          "div",
          { class: "gaps" },
          el("h3", { text: "Not here, and why" }),
          el(
            "dl",
            {},
            n.missing.flatMap((m) => [
              el("dt", { id: `s-${m.section}`, text: m.label }),
              el("dd", { text: m.why }),
            ]),
          ),
        )
      : null,
    n.source_cautions.length
      ? el(
          "details",
          { class: "caut" },
          el("summary", {}, "Census cautions, word for word"),
          n.source_cautions.flatMap((c) => [
            el("h3", { text: c.source }),
            ...c.statements.map((s) => el("p", { text: s })),
          ]),
        )
      : null,
  );
}

/** Goes to the address in the link (/g/<id>#s-finance) and opens that card's details, or the closed lists the target is in. */
export function showHash() {
  if (!location.hash) return;
  let id = "";
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch {
    return;
  }
  const target = document.getElementById(id);
  if (!target) return;
  const more = target.classList.contains("nrow") ? target.querySelector(".nshow") : null;
  if (more?.getAttribute("aria-expanded") === "false") more.click();
  for (let d = target.closest("details"); d; d = d.parentElement.closest("details")) d.open = true;
  target.scrollIntoView();
}
