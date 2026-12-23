// Polite fetching shared by the lane-B scripts (essentials-crawl, essentials-verify): our real
// User-Agent, robots.txt (our token's group, else `*`; wildcards; Crawl-delay, at least 2 s per
// host), bot-wall detection. Never relaxed, never a spoofed User-Agent.

// First: runs the script again with NODE_USE_ENV_PROXY=1 when a proxy is configured, without
// which fetch gets the proxy's 503 for every site (see the module). Every lane B script imports
// this module before it does anything.
import "./proxy-relaunch.mjs";
import { withDeadline } from "./retry.mjs";
import { MAX_ROBOTS_REDIRECTS, redirectOf, siteOf } from "./redirects.mjs";
import { politeFetcher } from "./polite-request.mjs";
import { compactHtml, robotsAllowsPath } from "../../core/dist/index.js";

export const USER_AGENT = "CivicLedger/1.0 opendataworks.org";
const UA_TOKEN = "civicledger";
const { getter } = politeFetcher(USER_AGENT);
/** Crawl-delay by site, from the robots.txt files read here: kept across a redirect too. */
const delayBySite = new Map();
const TIMEOUT_MS = 20_000;
export const MIN_DELAY_MS = 2_000;
/**
 * A robots.txt Crawl-delay above this asks crawlers to go slower than any run can honour (a few
 * dozen requests would take hours): the site is not crawled, recorded as blocked_robots.
 */
export const MAX_CRAWL_DELAY_MS = 30_000;
const MAX_BODY_CHARS = 300_000;
const HTML_ACCEPT = "text/html,application/xhtml+xml,*/*;q=0.8";
/** Read at most this much of a page before compacting it to MAX_BODY_CHARS (memory bound). */
const MAX_READ_CHARS = 5_000_000;

/** The egress proxy's own error (not the site's): no answer, so nothing is reported. */
const PROXY_ERROR_RE = /^upstream connect error or disconnect\/reset before headers/;
/**
 * Bot walls seen in the pilot: Akamai, Cloudflare, Incapsula, SiteGround's 202 sgcaptcha. Since
 * Nov 2026 also Sucuri's JS redirect (a 307), Wordfence's "access limited" page (a 503), a
 * cookie-then-reload script and DDoSNull's "Verifying Your Browser" gate: before, these read as a
 * 5xx or 3xx home, so the crawl was `partial`, was retried, and stored the wall as the site's page.
 */
const CHALLENGE_RE =
  /<title>\s*(access denied|just a moment|one moment, please|attention required|request rejected|you are being redirected|your access to this site has been limited|verifying your browser)|errors\.edgesuite\.net|_incapsula_resource|cf-chl-|sgcaptcha|app\.ddosnull\.com|sucuri_cloudproxy_js|document\.cookie\s*=\s*["']humans_\d+=/i;
/**
 * The bare word "captcha" is a wall only on a page too small to be a site: a challenge page is a
 * few KB. On a real home it is a form's spam guard: Revize's `form_captcha` config, a reCAPTCHA
 * script tag, Tarrant County's `DrawCaptcha()`. Read as walls, these sent 1,600+ governments to
 * blocked_waf (2026-11-28; tasks/odw-wall-vendors).
 */
const SMALL_CHALLENGE_RE = /captcha/i;
const SMALL_PAGE_CHARS = 10_000;

/** A bot wall or challenge page (never worked around: the crawl records blocked_waf). */
export const isWall = (p) =>
  [401, 403, 429].includes(p.status) ||
  CHALLENGE_RE.test(p.body.slice(0, 5000)) ||
  (p.body.length < SMALL_PAGE_CHARS && SMALL_CHALLENGE_RE.test(p.body));

/** A robots.txt answer that is the file itself: plain text, not an HTML page served in its place. */
export const isRobotsText = (p) => !/<html|<!doctype/i.test(p.body.slice(0, 500));

/**
 * What a robots.txt fetch says about the site (RFC 9309 §2.3.1): `wall` when a bot wall answered
 * (a challenge page, or 429), `file` when the file came back, `none` when it is unavailable
 * (any other 4xx, including a plain 401/403 such as S3's AccessDenied for a missing key: the
 * site may be crawled; the home page still has to pass isWall).
 */
export function robotsAnswer(p) {
  if (p.status === 200 && isRobotsText(p)) return "file"; // a file naming /captcha paths is no wall
  if (p.status === 429 || CHALLENGE_RE.test(p.body.slice(0, 5000))) return "wall";
  if (p.status >= 400 && p.status < 500) return "none";
  return isWall(p) ? "wall" : "none";
}

/** Resolves after `ms`, or at once when `signal` aborts (the caller checks `signal.aborted`). */
export const sleep = (ms, signal) =>
  new Promise((r) => {
    if (signal?.aborted) return r();
    const t = setTimeout(r, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        r();
      },
      { once: true },
    );
  });

/**
 * One page; null when nothing answered. The caller has read the robots.txt of `url` and waited its
 * delay. Where it redirects to is read by the core getter, which asks that address's own robots.txt
 * first and keeps its delay. When robots.txt closes it: null, or with `refusals` {refused, status:
 * 0, finalUrl: the closed address}. A robots.txt is followed to another robots.txt only.
 */
export async function get(url, { timeoutMs = TIMEOUT_MS, signal, refusals = false } = {}) {
  // Two bounds: the abort signal stops the request (connect, headers and body), and a hard
  // deadline abandons it should the abort never take effect (see withDeadline: an unsettled fetch
  // must not end the process with exit 13). Neither can fire while the event loop is blocked by
  // synchronous work: keep CPU-heavy code (regexes over site-supplied input) linear.
  const read = async (res, at) => {
    // Links past a huge inline <head> survive: compactHtml empties scripts and styles first.
    const body = compactHtml((await res.text()).slice(0, MAX_READ_CHARS), MAX_BODY_CHARS);
    if (res.status >= 500 && PROXY_ERROR_RE.test(body)) return null;
    return {
      status: res.status,
      finalUrl: res.url || at,
      contentType: res.headers.get("content-type") ?? "",
      body,
    };
  };
  const once = (at) =>
    withDeadline(
      (async () => {
        const res = await fetch(at, {
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, Accept: HTML_ACCEPT },
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs),
        });
        const next = redirectOf(res, at);
        return { next, page: await read(res, at) };
      })(),
      timeoutMs + 5_000,
      "get",
    );
  const isRobots = (u) => new URL(u).pathname.endsWith("/robots.txt");
  try {
    let at = url;
    for (let hop = 0; ; hop++) {
      await getter.turn(at, delayBySite.get(siteOf(at)) ?? MIN_DELAY_MS);
      if (signal?.aborted) return null;
      const { next, page } = await once(at);
      if (!next) {
        if (isRobots(url) && page && robotsAnswer(page) === "file") {
          const { delayMs } = parseRobots(page.body);
          if (delayMs <= MAX_CRAWL_DELAY_MS)
            for (const u of [url, at])
              delayBySite.set(siteOf(u), Math.max(delayMs, delayBySite.get(siteOf(u)) ?? 0));
        }
        return page;
      }
      if (isRobots(url)) {
        if (!isRobots(next) || hop === MAX_ROBOTS_REDIRECTS) return page;
        at = next;
        continue;
      }
      return await withDeadline(
        (async () => {
          const got = await getter.get(next, { accept: HTML_ACCEPT, timeoutMs, signal });
          if (!("refused" in got)) return read(got.res, got.url);
          if (!refusals || got.refused === "robots_unreachable") return null;
          const closed = { refused: got.refused, finalUrl: got.blockedUrl };
          return { ...closed, status: 0, contentType: "", body: "" };
        })(),
        // Each hop: its robots.txt, the longest delay kept, the page.
        4 * (2 * timeoutMs + MAX_CRAWL_DELAY_MS),
        "redirect",
      );
    }
  } catch {
    return null;
  }
}

/** robots.txt → {rules (our group, else *), delayMs, sitemaps}. */
export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([^:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (key === "sitemap") {
      sitemaps.push(value);
      continue;
    }
    if (key === "user-agent") {
      if (!lastWasAgent) groups.push((cur = { agents: [], rules: [], delay: null }));
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if ((key === "allow" || key === "disallow") && value)
      cur.rules.push({ allow: key === "allow", path: value });
    if (key === "crawl-delay" && Number.isFinite(Number(value))) cur.delay = Number(value);
  }
  const mine =
    groups.find((g) => g.agents.some((a) => a !== "*" && UA_TOKEN.includes(a))) ??
    groups.find((g) => g.agents.includes("*"));
  return {
    rules: mine?.rules ?? [],
    delayMs: Math.max(MIN_DELAY_MS, (mine?.delay ?? 0) * 1000),
    sitemaps,
  };
}

/**
 * Longest matching rule wins; Allow wins a tie (RFC 9309). Matched without regexes (core
 * robots-match.ts): a rule of many `*` compiled to a RegExp froze the process for hours.
 */
export function allowed(robots, url) {
  const u = new URL(url);
  return robotsAllowsPath(robots.rules, u.pathname + u.search);
}

export function resolve(url, base) {
  try {
    return new URL(url, base).toString();
  } catch {
    return null;
  }
}
