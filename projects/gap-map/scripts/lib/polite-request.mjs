// `fetch` for other people's servers. Used like fetch, but it reads the site's robots.txt first, on
// every redirect too, and leaves at least 2 seconds, or the site's Crawl-delay, between requests to
// one site (core PoliteGetter). A script that asks another server some other way fails
// core/src/__tests__/scripts-robots.test.ts.
import "./proxy-relaunch.mjs";
import { PoliteGetter, robotsRulesAgainst } from "../../core/dist/index.js";

/** robots.txt keeps us out. Never worked around: the message names the rule, for a person. */
export class RobotsRefused extends Error {
  constructor(refused, url, detail) {
    super(`robots.txt keeps us out of ${url}: ${detail}`);
    this.name = "RobotsRefused";
    this.refused = refused;
    this.url = url;
  }
}

/** A `politeFetch` under one User-Agent. `getter` is shared by callers that pace requests too. */
export function politeFetcher(userAgent) {
  const getter = new PoliteGetter(fetch, { userAgent });

  /**
   * `init`: method, body, headers as for fetch; `timeoutMs` bounds each request, not the waits.
   * Rejects with RobotsRefused, or as fetch does when nothing answers.
   */
  async function politeFetch(url, { timeoutMs = 30_000, headers = {}, ...init } = {}) {
    const { Accept = "*/*", ...more } = headers;
    const got = await getter.get(String(url), {
      accept: Accept,
      timeoutMs,
      headers: more,
      ...init,
    });
    if (!("refused" in got)) {
      // The getter answers for a walled site without a request: its response has no address.
      if (!got.res.url) Object.defineProperty(got.res, "url", { value: got.url });
      return got.res;
    }
    const robots = await getter.robotsFor(new URL(got.blockedUrl).origin);
    const detail =
      got.refused === "disallowed"
        ? robotsRulesAgainst(robots.policy, got.blockedUrl)
            .map((r) => `Disallow: ${r.path}`)
            .join(", ")
        : got.refused === "crawl_delay"
          ? `Crawl-delay: ${robots.policy.delayMs / 1000}`
          : `it answered ${got.status}`;
    throw new RobotsRefused(got.refused, got.blockedUrl, detail);
  }
  return { politeFetch, getter };
}
