// The site's analytics beacon. What it records, and what it does not, is written on /privacy and
// enforced by the server (core/src/site-events.ts, POST /v1/events): searches typed, filters used,
// exports, outbound clicks, Report forms opened, zero-result searches, errors, and signs of trouble.
// No cookies, no IP address, no user agent: only a random id for this tab (kept in sessionStorage
// when the browser allows, otherwise in memory) and a device size class chosen from the window
// width. Nothing is sent when the browser says Do Not Track or Global Privacy Control.
// Plain JavaScript, no build; every failure here is silent to the visitor by design.

const ENDPOINT = "/v1/events";
const FLUSH_MS = 2000;
const SEARCH_SETTLE_MS = 1200;
const MAX_BATCH = 10;
const MAX_ERRORS_PER_PAGE = 5;
const REPEAT_WINDOW_MS = 60_000;
const BACK_FORTH_COUNT = 3;
const BACK_FORTH_WINDOW_MS = 10_000;

export const optedOut = () =>
  navigator.doNotTrack === "1" ||
  window.doNotTrack === "1" ||
  navigator.globalPrivacyControl === true;

function newTabId() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let tabId = null;
function tab() {
  if (tabId) return tabId;
  try {
    tabId = sessionStorage.getItem("odw-tab");
    if (!tabId || !/^[a-f0-9]{32}$/.test(tabId)) {
      tabId = newTabId();
      sessionStorage.setItem("odw-tab", tabId);
    }
  } catch {
    tabId ||= newTabId();
  }
  return tabId;
}

const device = () =>
  window.innerWidth < 600 ? "phone" : window.innerWidth < 1024 ? "tablet" : "desktop";

/** The path the visitor is on; the server drops what it must not keep. */
const here = () => location.pathname;

let queue = [];
let timer = null;
let errorsThisPage = 0;

function send(events) {
  const body = JSON.stringify({ tab: tab(), device: device(), events });
  try {
    if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
  } catch {
    // fall through to fetch
  }
  void fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
}

/** Sends what is queued. A search still being typed is left alone (see flushAll). */
export function flush() {
  clearTimeout(timer);
  timer = null;
  while (queue.length) send(queue.splice(0, MAX_BATCH));
}

/** The page is going away: record a pending search too, then send everything. */
export function flushAll() {
  settleSearch();
  flush();
}

const cut = (v, n) => (typeof v === "string" ? v.slice(0, n) : v);

/** Queues one event: { type, page?, name?, value?, text?, n? }. */
export function track(type, fields = {}) {
  if (optedOut()) return;
  // Cut to the server's limits so one long value cannot make a whole batch exceed the size cap.
  queue.push({
    type,
    page: cut(here(), 80),
    ...fields,
    ...(fields.text === undefined ? {} : { text: cut(fields.text, 120) }),
    ...(fields.value === undefined ? {} : { value: cut(fields.value, 80) }),
  });
  if (queue.length >= MAX_BATCH) return flush();
  timer ||= setTimeout(flush, FLUSH_MS);
}

/** A page was opened; a government page passes its state name. */
export function trackView(state) {
  errorsThisPage = 0;
  track("view", state ? { value: state } : {});
}

export function trackFilter(name, value) {
  track("filter", { name, value });
}

export function trackError(name, text) {
  if (errorsThisPage >= MAX_ERRORS_PER_PAGE) return;
  errorsThisPage++;
  track("error", { name, text });
}

// ── Searches: recorded once the visitor stops typing, so "dap", "daph", "daphne" is one search ──
let pending = null;
let settleTimer = null;
const recent = []; // settled searches: { q, n, at }

const norm = (q) => q.toLowerCase().replace(/\s+/g, " ").trim();

function settleSearch() {
  clearTimeout(settleTimer);
  settleTimer = null;
  if (!pending) return;
  const { q, n } = pending;
  pending = null;
  const now = Date.now();
  const key = norm(q);
  const within = recent.filter((r) => now - r.at < REPEAT_WINDOW_MS);
  const last = within[within.length - 1];
  track("search", { text: q, n });
  // The same search again, or a different one right after a search that found nothing.
  if (within.some((r) => r.q === key)) track("frustration", { name: "repeat_search" });
  else if (last && last.n === 0) track("frustration", { name: "refined_search" });
  recent.push({ q: key, n, at: now });
  if (recent.length > 5) recent.shift();
}

/** A search finished with `n` results (the page calls it for every search it ran). */
export function trackSearch(q, n) {
  if (optedOut()) return;
  pending = { q, n };
  clearTimeout(settleTimer);
  settleTimer = setTimeout(settleSearch, SEARCH_SETTLE_MS);
}

// ── Rapid back-and-forth between pages ──────────────────────────────────────────────────────
const backs = [];
let lastBackForth = 0;
export function trackHistoryMove() {
  const now = Date.now();
  backs.push(now);
  while (backs.length && now - backs[0] > BACK_FORTH_WINDOW_MS) backs.shift();
  if (backs.length >= BACK_FORTH_COUNT && now - lastBackForth > BACK_FORTH_WINDOW_MS) {
    lastBackForth = now;
    track("frustration", { name: "rapid_back_forth" });
  }
}

// ── Clicks: exports, links to other websites (the Report sheet tracks itself: report.js) ─────
/**
 * What kind of download a link starts, or null for any other link: one government's zip, a list
 * (Explore), a topic's CSV, or a whole file from the Data page. Never which file, list or place:
 * the Privacy page says exports are counted, "not what the file holds". Kinds: EXPORT_KINDS in
 * core/src/site-events.ts.
 */
export function exportKind(href) {
  const path = href.split(/[?#]/, 1)[0];
  if (/^\/v1\/governments\/[^/]+\/export$/.test(path)) return "government";
  if (path === "/v1/explore/export") return "list";
  if (/^\/topics\/.+\.csv$/.test(path)) return "topic";
  if (/^\/data\/[^/]+\/[^/]+\.zip$/.test(path)) return "whole_file";
  return null;
}

function onClick(e) {
  const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
  if (!a) return;
  const href = a.getAttribute("href") || "";
  const kind = exportKind(href);
  if (kind) return track("export", { name: kind });
  if (/^https?:\/\//i.test(a.href)) {
    const u = new URL(a.href);
    if (u.origin !== location.origin) track("outbound", { value: u.hostname });
  }
}

// ── Start ───────────────────────────────────────────────────────────────────────────────────
let started = false;
export function startAnalytics() {
  if (started || optedOut()) return;
  started = true;
  document.addEventListener("click", onClick, true);
  window.addEventListener("popstate", trackHistoryMove);
  window.addEventListener("error", (e) => {
    const where = e.filename ? e.filename.split("/").pop() : "";
    trackError("js_error", `${e.message || "error"}${where ? ` (${where})` : ""}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    trackError("promise_rejection", String(e.reason?.message ?? e.reason ?? "rejected"));
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAll();
  });
  window.addEventListener("pagehide", flushAll);
}
