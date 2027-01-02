// Redirects, one step at a time. `fetch` follows them on its own, so the next site is asked before
// its robots.txt was read. Every script therefore asks with `redirect: "manual"` and follows here
// (core/src/__tests__/scripts-robots.test.ts fails when one does not).

const MAX_REDIRECTS = 10;
/** RFC 9309 §2.3.1.2: a robots.txt redirected more often than this may be taken as missing. */
export const MAX_ROBOTS_REDIRECTS = 5;

/** The address a response redirects to, or null when it does not. Throws on one that is no address. */
export function redirectOf(res, from) {
  if (![301, 302, 303, 307, 308].includes(res.status)) return null;
  const location = res.headers.get("location");
  if (!location) return null;
  const next = new URL(location, from);
  if (next.protocol !== "http:" && next.protocol !== "https:")
    throw new TypeError(`redirect to ${next.protocol}`);
  next.hash = "";
  return next.toString();
}

/** http and https, www. and the bare name are one site: its requests are spaced together. */
export const siteOf = (url) => new URL(url).host.toLowerCase().replace(/^www\./, "");

/**
 * A robots.txt a vendor keeps for a client in a folder of its own host (core polite-get.ts
 * keptElsewhere): a refusal there is the vendor's, not the client's.
 */
export const keptElsewhere = (origin, at) =>
  siteOf(origin) !== siteOf(at) && new URL(at).pathname !== "/robots.txt";

/**
 * One page, its redirects followed. `ask(req)` makes one request by the rules of its own site
 * (robots.txt first, then the wait) and returns {page} with `page.redirect` (redirectOf), or
 * {failure}. Another site is asked only when `stays` accepts the address, else {failure: offSite}:
 * within the same site a wall must still show as one, so whether a page landed where it belongs is
 * the caller's to check (`page.finalUrl`).
 */
export async function followRedirects(req, ask, { stays, offSite }) {
  let at = req;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await ask(at);
    if (!r.page?.redirect) return r;
    if (siteOf(r.page.redirect) !== siteOf(req.url) && !stays(r.page.redirect))
      return { failure: offSite };
    // As fetch does: only a 307 or 308 repeats a POST.
    const again = [307, 308].includes(r.page.status) ? at : { method: "GET" };
    at = { ...again, url: r.page.redirect };
  }
  return { failure: "no_answer" };
}

/**
 * The answer for an origin's robots.txt, redirects to another robots.txt followed. A redirect to an
 * ordinary page is not: that answer is returned as it is, and holds no rules. `raw(url)` makes the
 * request (null: no answer), `turn(url)` waits for that site's turn. When it leads to a site that
 * `refuses(url)` names (one that refused us before), that is not asked: {leftAlone: its address}.
 * `at`: the address that answered.
 */
export async function askRobots(origin, raw, turn, refuses = () => false) {
  let url = `${origin}/robots.txt`;
  for (let hop = 0; ; hop++) {
    await turn(url);
    // It may have refused another site's file while this one waited.
    if (hop > 0 && refuses(url)) return { leftAlone: url };
    const r = await raw(url);
    if (!r) return r;
    if (!r.redirect || hop === MAX_ROBOTS_REDIRECTS) return { ...r, at: url };
    if (!new URL(r.redirect).pathname.endsWith("/robots.txt")) return { ...r, at: url };
    if (refuses(r.redirect)) return { leftAlone: r.redirect };
    url = r.redirect;
  }
}
