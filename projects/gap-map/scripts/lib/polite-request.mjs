// `fetch` for other people's servers. Used like fetch, but it reads the site's robots.txt first, on
// every redirect too, and leaves at least 2 seconds, or the site's Crawl-delay, between requests to
// one site (core PoliteGetter). A script that asks another server some other way fails
// core/src/__tests__/scripts-robots.test.ts.
import "./proxy-relaunch.mjs";
import {
  MAX_CRAWL_DELAY_MS,
  robotsAllows,
  PoliteGetter,
  isRefusalStatus,
  whyRefused,
} from "../../core/dist/index.js";

/** robots.txt keeps us out. Never worked around: the message names the rule, for a person. */
export class RobotsRefused extends Error {
  constructor(refused, url, message) {
    super(message);
    this.name = "RobotsRefused";
    this.refused = refused;
    this.url = url;
  }
}

let tell = null;
/** `fn(url, {status, body})` hears of every refusal met from now on (lib/refusing-sites.mjs). */
export function whenRefused(fn) {
  tell = fn;
}
/** `page`: what came with it, `{status, body}`. A page with a status 200 is proof we may need. */
export const metRefusal = (url, page = {}) => tell?.(url, page);

/** The site refused one of our readers before (lib/refusing-sites.mjs): not asked. */
export class SiteRefusedBefore extends Error {}

/**
 * A `politeFetch` under our one name. `getter` is shared by callers that pace requests too.
 * `refusedBefore(url)` true rejects with SiteRefusedBefore and sends nothing. `options`: the core
 * PoliteGetter's own (oneServerMs).
 */
export function politeFetcher({ refusedBefore = () => false, ...options } = {}) {
  const closed = (url) =>
    refusedBefore(url) ? { reader: "worker", at: new Date().toISOString(), until: null } : null;
  const getter = new PoliteGetter(fetch, { ...options, closed });

  /**
   * `init`: method, body, headers as for fetch; `timeoutMs` bounds each request, not the waits.
   * Rejects with RobotsRefused, or as fetch does when nothing answers.
   */
  async function politeFetch(url, { timeoutMs = 30_000, headers = {}, ...init } = {}) {
    if (refusedBefore(String(url)))
      throw new SiteRefusedBefore(`${url}: the site refused us before`);
    const { Accept = "*/*", ...more } = headers;
    const got = await getter.get(String(url), {
      accept: Accept,
      timeoutMs,
      headers: more,
      ...init,
    });
    if ("refusedNow" in got) metRefusal(got.refusedNow);
    if ("notAsked" in got) throw new SiteRefusedBefore(`${got.url}: the site refused us before`);
    if (!("refused" in got)) {
      // The getter answers for a walled site without a request: its response has no address.
      if (isRefusalStatus(got.res.status)) metRefusal(got.url, { status: got.res.status });
      if (!got.res.url) Object.defineProperty(got.res, "url", { value: got.url });
      return got.res;
    }
    throw new RobotsRefused(got.refused, got.blockedUrl, await whyRefused(getter, got));
  }

  /**
   * The wait robots.txt asks for between requests, for a caller that sends someone else (our api)
   * to the same address first. Rejects where politeFetch would: closed, or no usable robots.txt.
   */
  async function delayFor(url) {
    const robots = await getter.robotsFor(new URL(url).origin);
    if (robots.kind === "closed" && robots.now) metRefusal(robots.url);
    if (robots.kind === "closed")
      throw new SiteRefusedBefore(`${robots.url}: the site refused us before`);
    if (robots.kind === "site_answer")
      throw new Error(`robots.txt of ${new URL(url).host} answered HTTP ${robots.status}`);
    const refused =
      robots.kind === "unreachable"
        ? "robots_unreachable"
        : !robotsAllows(robots.policy, url)
          ? "disallowed"
          : robots.policy.delayMs > MAX_CRAWL_DELAY_MS
            ? "crawl_delay"
            : null;
    if (refused)
      throw new RobotsRefused(refused, url, await whyRefused(getter, { refused, blockedUrl: url }));
    return robots.policy.delayMs;
  }
  return { politeFetch, getter, delayFor };
}
