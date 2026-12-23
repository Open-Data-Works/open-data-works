// A budget page a guard would reject on its fetched HTML is opened once in a headless browser
// before the verdict (core needsRenderedCheck): Rome NY lists its budget books by script, so the
// HTML we fetch shows none. The rendered copy is posted beside the raw page; core counts the
// file links in it too (checkPage) and stores it in R2 beside the raw page.
//
// Etiquette (chief's ruling 2026-12-02, tasks/odw-budget-rendered-check): a render is ONE PAGE
// VIEW, the way a person's browser loads it.
// - our real User-Agent;
// - the page's host delay is waited before the render (the page was just fetched), and a host
//   has at most one render at a time;
// - robots.txt is checked for every request the browser makes (the page, each script, each data
//   call, on every origin); a disallowed, walled or unreachable one is not fetched;
// - the requests of that one page view are not spaced 2 s apart: under the fetcher's spacing,
//   Rome's 15 scripts at its Crawl-delay of 30 s took 8 minutes. Instead the view is capped:
//   at most MAX_RENDER_REQUESTS requests, no images, media, fonts, stylesheets, beacons or
//   websockets, no analytics or ad hosts, no navigation after the page itself, and a deadline;
// - a redirect is a request like any other: the next address is checked too, before it is asked.
//   Playwright's routes never see it, so the browser's own interception (CDP) does;
// - no workers and no prefetching ahead of a click: some of their requests pass by every check, and
//   a page's text and links do not depend on them;
// - a bot wall is never worked around: a wall, or a non-200 page, gives no rendered copy (the
//   fetched page is judged alone). A failure on our side (RenderFailed) is never a reject.
import { createRequire } from "node:module";
import { MAX_CRAWL_DELAY_MS, USER_AGENT, allowed, isWall, sleep } from "./polite.mjs";

/** Requests one render may make: the page, its scripts and its data calls. */
export const MAX_RENDER_REQUESTS = 60;
/** After the page's load event, how long its data calls get to settle. */
const SETTLE_MS = 5_000;
/** Kinds of request a page's text and links never depend on. */
const SKIPPED_TYPES = new Set([
  "image",
  "media",
  "font",
  "stylesheet",
  "websocket",
  "eventsource",
  "manifest",
  "texttrack",
  "ping",
  "beacon",
  "other",
]);
/** Analytics, tag and ad hosts: a render must not count as a visit, or load their scripts. */
export const TRACKER_HOST_RE =
  /(^|\.)(google-analytics\.com|googletagmanager\.com|googlesyndication\.com|doubleclick\.net|analytics\.google\.com|stats\.wp\.com|pixel\.wp\.com|connect\.facebook\.net|facebook\.com|hotjar\.com|clarity\.ms|segment\.(io|com)|newrelic\.com|nr-data\.net|quantserve\.com|scorecardresearch\.com|siteimproveanalytics\.(com|io)|matomo\.cloud|statcounter\.com|addthis\.com|sharethis\.com|cloudflareinsights\.com)$/i;

/** Thrown when no browser can be started: the caller holds the location (or stops the pass). */
export class RenderUnavailable extends Error {}
/**
 * Thrown when the render failed on our side, not the site's: the browser or tab crashed, a
 * protocol error, a script's robots.txt gave no answer, or the view ran out of time. Never a
 * reject: the caller reports no answer (an attempt; after MAX_VERIFY_TRIES the location is
 * unreadable), so a page that crashes the browser every time cannot loop.
 */
export class RenderFailed extends Error {}

/**
 * One headless Chromium for the whole pass, started on first use. Playwright is the container's
 * own (`require('playwright')` resolves through NODE_PATH), not a dependency of the repo.
 * `robotsFor(origin)` is the verify script's cached robots.txt reader.
 */
export function renderer({ robotsFor }) {
  let started = null;
  let closed = false;
  const start = () => {
    if (closed) return Promise.reject(new RenderUnavailable("renderer shut down"));
    started ??= (async () => {
      let chromium;
      try {
        ({ chromium } = createRequire(import.meta.url)("playwright"));
      } catch (err) {
        throw new RenderUnavailable(`playwright is not installed: ${firstLine(err)}`);
      }
      try {
        // Frames of other sites stay in the page's process, where its redirect check sees them.
        return await chromium.launch({
          args: ["--disable-site-isolation-trials"],
        });
      } catch (err) {
        throw new RenderUnavailable(`chromium did not start: ${firstLine(err)}`);
      }
    })();
    return started;
  };
  /** The browser died: start a new one next time (only if no other render already did). */
  const lost = (which, err) => {
    if (started === which) started = null;
    return new RenderFailed(`chromium died: ${firstLine(err)}`);
  };

  /** One render per host at a time: the tail of each host's chain of renders. */
  const hosts = new Map();
  function oneAtATime(host, fn) {
    const run = (hosts.get(host) ?? Promise.resolve()).then(fn);
    const tail = run.catch(() => {});
    hosts.set(host, tail);
    void tail.then(() => {
      if (hosts.get(host) === tail) hosts.delete(host);
    });
    return run;
  }

  /**
   * Whether robots.txt lets us ask for `url`: "yes", "no", or "unknown" when the page's own
   * site's robots.txt gave no answer (not fetched either, but then the view is incomplete, not
   * evidence). Another origin's silent robots.txt is a "no": in the 2026-12-02 dry run those were
   * analytics and widget hosts (Cloudflare Insights, TextMyGov), 181 of 1,066 renders.
   */
  async function mayAsk(url, pageHost) {
    let u;
    try {
      u = new URL(url);
    } catch {
      return "no";
    }
    if (!/^https?:$/.test(u.protocol)) return "no";
    const robots = await robotsFor(u.origin);
    if (robots.unreachable) return bareHost(u.host) === pageHost ? "unknown" : "no";
    if (robots.wall) return "no";
    return allowed(robots, url) && robots.delayMs <= MAX_CRAWL_DELAY_MS ? "yes" : "no";
  }

  /**
   * The rendered page's markup (scripts, styles and svg removed, inline styles dropped), or null
   * when the browser got no clean 200 page. `delayMs`: the host's delay, waited first;
   * `timeoutMs`: the whole page view; `signal` ends it early.
   */
  function render(url, { delayMs, timeoutMs, signal }) {
    return oneAtATime(new URL(url).hostname.toLowerCase(), () =>
      view(url, { delayMs, timeoutMs, signal }),
    );
  }

  async function view(url, { delayMs, timeoutMs, signal }) {
    if (signal?.aborted) throw new RenderFailed("render deadline");
    const which = start();
    const browser = await which;
    await sleep(delayMs, signal);
    if (signal?.aborted) throw new RenderFailed("render deadline");
    let context;
    try {
      context = await browser.newContext({
        userAgent: USER_AGENT,
        serviceWorkers: "block",
        acceptDownloads: false,
      });
    } catch (err) {
      if (!browser.isConnected()) throw lost(which, err);
      throw new RenderFailed(`no browser context: ${firstLine(err)}`);
    }
    const close = () => void context.close().catch(() => {});
    signal?.addEventListener("abort", close, { once: true });
    let asked = 0;
    let navigated = false;
    let incomplete = false;
    let left = false;
    const pageHost = bareHost(new URL(url).host);
    try {
      await context.routeWebSocket(/.*/, (ws) => ws.close());
      // Every route settles: an error in here aborts the request, never the pass.
      await context.route("**/*", (route) =>
        decide(route).catch(() => route.abort("failed").catch(() => {})),
      );
      /** Whether this view may ask for `target`: its cap, no tracker, and robots.txt allows it. */
      async function inView(target, isPage = false) {
        if (!URL.canParse(target)) return false;
        const host = new URL(target).hostname;
        if (TRACKER_HOST_RE.test(host) || ++asked > MAX_RENDER_REQUESTS) return false;
        const may = await mayAsk(target, isPage ? bareHost(new URL(target).host) : pageHost);
        if (may === "unknown") incomplete = true;
        return may === "yes";
      }
      async function decide(route) {
        const req = route.request();
        const target = req.url();
        if (/^(data|blob):/i.test(target)) return route.continue();
        // The page itself, once: a script that navigates the page (a challenge's reload, a
        // redirect to a sign-in) ends the view. A navigation issued before its frame exists (a
        // popup, a new window) has no frame: it is not this page and is not fetched.
        let mainNavigation = false;
        let frameless = false;
        if (req.isNavigationRequest()) {
          try {
            mainNavigation = req.frame().parentFrame() === null;
          } catch {
            frameless = true;
          }
        }
        if (mainNavigation && navigated) left = true; // the page tried to go elsewhere
        if (
          signal?.aborted ||
          frameless ||
          (mainNavigation && navigated) ||
          SKIPPED_TYPES.has(req.resourceType()) ||
          !(await inView(target))
        )
          return route.abort("blockedbyclient").catch(() => {});
        if (mainNavigation) navigated = true;
        return route.continue().catch(() => {});
      }
      await context.addInitScript(() => {
        delete globalThis.Worker;
        delete globalThis.SharedWorker;
        // Taken out as they are added, before the browser acts on them.
        new MutationObserver((changes) => {
          for (const { addedNodes } of changes)
            for (const n of addedNodes)
              for (const s of [n, ...(n.querySelectorAll?.("script") ?? [])])
                if (s.type === "speculationrules") s.remove();
        }).observe(document, { childList: true, subtree: true });
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      // Each request pauses here too. A first ask is decided by the route above; a redirect's next
      // address only here. On an error it is not asked.
      const { frameTree } = await cdp.send("Page.getFrameTree");
      cdp.on("Fetch.requestPaused", ({ requestId, redirectedRequestId, request, ...e }) => {
        const isPage = e.resourceType === "Document" && e.frameId === frameTree.frame.id;
        void (async () => {
          const go =
            !redirectedRequestId || (!signal?.aborted && (await inView(request.url, isPage)));
          if (go) return cdp.send("Fetch.continueRequest", { requestId });
          throw new Error("closed");
        })()
          .catch(() => cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }))
          .catch(() => {}); // the page is gone
      });
      await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
      // A popup or new window is not this page's view.
      context.on("page", (p) => {
        if (p !== page) void p.close().catch(() => {});
      });
      const t0 = Date.now();
      const response = await page
        .goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs })
        .catch((err) => {
          // The site's own refusal (a blocked or failed navigation) is its answer; anything else
          // (a crash, the deadline) is ours.
          if (/net::ERR_(BLOCKED_BY_CLIENT|NAME_NOT_RESOLVED|CONNECTION_REFUSED)/.test(String(err)))
            return null;
          throw err;
        });
      // Refused only because a robots.txt gave no answer: nothing is known about the page.
      if (!response && incomplete) throw new RenderFailed("a robots.txt gave no answer");
      if (!response || response.status() !== 200) return null;
      const remaining = () => Math.max(1, timeoutMs - (Date.now() - t0));
      await page.waitForLoadState("load", { timeout: remaining() }).catch(() => {});
      await page
        .waitForLoadState("networkidle", { timeout: Math.min(SETTLE_MS, remaining()) })
        .catch(() => {});
      if (signal?.aborted) throw new RenderFailed("render deadline");
      // A wall is judged on the page as served and as rendered, before its scripts are removed.
      if (isWall({ status: 200, body: await response.text().catch(() => "") })) return null;
      if (isWall({ status: 200, body: await page.content() })) return null;
      // It tried to leave (a challenge's reload, a redirect to sign in): not this page's view.
      if (left) return null;
      // A script whose robots.txt gave no answer was not loaded: what is missing is unknown.
      if (incomplete) throw new RenderFailed("a robots.txt gave no answer");
      return await page.evaluate(() => {
        for (const el of document.querySelectorAll(
          "script, style, svg, noscript, template, link[rel=stylesheet]",
        ))
          el.remove();
        for (const el of document.querySelectorAll("[style]")) el.removeAttribute("style");
        return document.documentElement.outerHTML;
      });
    } catch (err) {
      if (!browser.isConnected()) throw lost(which, err);
      if (err instanceof RenderFailed) throw err;
      throw new RenderFailed(signal?.aborted ? "render deadline" : firstLine(err));
    } finally {
      signal?.removeEventListener("abort", close);
      close();
    }
  }

  async function shutdown() {
    closed = true;
    const which = started;
    if (!which) return;
    try {
      await (await which).close();
    } catch {
      // never started, or already gone
    }
  }

  return { ready: start, render, shutdown };
}

const bareHost = (h) => h.toLowerCase().replace(/^www\./, "");
const firstLine = (err) => String(err?.message ?? err).split("\n")[0];
