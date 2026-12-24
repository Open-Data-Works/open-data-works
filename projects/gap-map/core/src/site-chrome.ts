// The public site's header and footer as static HTML, the one copy every page uses before (or
// without) JavaScript. Generated pages (/accuracy, /findings) import it; the static .html files in
// workers/site/public carry the same text, and a site test fails when they drift. layout.js draws
// the same links with JavaScript (the Menu sheet on a phone); the site test checks its lists too.
// Design: docs/design/site-redesign-2026-12-20.html and docs/design/design-library.html
// (Desk ruling odw-site-design-2026-12-20).

export const SITE_REPO_URL = "https://github.com/Open-Data-Works/open-data-works";

/** The header's task links, with the short line the phone Menu shows under each. */
export const SITE_NAV: readonly { href: string; label: string; description: string }[] = [
  { href: "/explore", label: "Explore", description: "Filter all governments, export a list" },
  { href: "/data", label: "Data", description: "Free bulk files and API" },
  { href: "/topics", label: "Topics", description: "Data centers, tax breaks, opioid money, more" },
  { href: "/findings", label: "Findings", description: "Questions answered from the data" },
  { href: "/accuracy", label: "Accuracy", description: "How we check, misses included" },
  { href: "/about", label: "About", description: "" },
];

/** The footer's fine print. */
export const SITE_FOOTER_LINKS: readonly { href: string; label: string }[] = [
  { href: "/about", label: "About" },
  { href: "/accuracy", label: "Accuracy" },
  { href: "/contact", label: "Contact" },
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/accessibility", label: "Accessibility" },
  { href: SITE_REPO_URL, label: "Code" },
];

/** The footer's one line (ruling: actionable and positive), as [text, href] parts. */
export const SITE_FOOTER_LINE: readonly (readonly [string, string | null])[] = [
  ["Free to reuse (", null],
  ["licenses", "/data#license"],
  [") · ", null],
  ["Report an error", "/contact"],
  [" · ", null],
  ["Support this work", "/about#support"],
];

/** Self-hosted fonts preloaded on every page: the body regular and the heading bold (variable files). */
export const SITE_FONT_PRELOADS: readonly string[] = [
  "/fonts/atkinson-hyperlegible-next-latin-wght-normal.woff2",
  "/fonts/schibsted-grotesk-latin-wght-normal.woff2",
];

const attr = (href: string): string =>
  href.startsWith("http") ? `href="${href}" rel="noopener noreferrer"` : `href="${href}"`;

/** The <link rel="preload"> tags for the head, one per line, indented for a page head. */
export const SITE_HEAD_FONTS_HTML = SITE_FONT_PRELOADS.map(
  (f) => `<link rel="preload" href="${f}" as="font" type="font/woff2" crossorigin />`,
).join("\n    ");

/** The wordmark: the list mark (three bars, the last one stamp red) and the name. */
export const SITE_WORDMARK_HTML =
  '<a href="/" class="word"><span class="mark" aria-hidden="true"><i></i><i></i><i></i></span>Open Data Works</a>';

/** The header without JavaScript: the wordmark and the task links on one line (they wrap on a phone). */
export const SITE_HEADER_HTML = `<header class="top" id="topbar">
        ${SITE_WORDMARK_HTML}
        <nav class="dnav" aria-label="Main">${SITE_NAV.map((n) => `<a ${attr(n.href)}>${n.label}</a>`).join("")}</nav>
      </header>`;

/** The footer: small fine print and the one reuse / report / support line. */
export const SITE_FOOTER_HTML = `<footer class="foot" id="foot">
        <nav class="links" aria-label="Footer">${SITE_FOOTER_LINKS.map((l) => `<a ${attr(l.href)}>${l.label}</a>`).join("")}</nav>
        <p>${SITE_FOOTER_LINE.map(([t, h]) => (h ? `<a href="${h}">${t}</a>` : t)).join("")}</p>
      </footer>`;
