/**
 * Whether an answer is the site's, or a bot wall's. A wall is recorded, never worked around.
 * @module
 */

/**
 * Bot walls seen in the pilot: Akamai, Cloudflare, Incapsula, SiteGround's 202 sgcaptcha. Since
 * Nov 2026 also Sucuri's JS redirect (a 307), Wordfence's "access limited" page (a 503), a
 * cookie-then-reload script and DDoSNull's "Verifying Your Browser" gate: before, these read as a
 * 5xx or 3xx home, so the crawl was `partial`, was retried, and stored the wall as the site's page.
 * And a firewall's 200 "This page can't be displayed" with an incident ID.
 */
const CHALLENGE_RE =
  /<title>\s*(access denied|just a moment|one moment, please|attention required|request rejected|you are being redirected|your access to this site has been limited|verifying your browser|checking your browser|pardon our interruption|access to this page has been denied|vercel security checkpoint|ddos-guard)|errors\.edgesuite\.net|_incapsula_resource|cf-chl-|sgcaptcha|app\.ddosnull\.com|sucuri_cloudproxy_js|document\.cookie\s*=\s*["']humans_\d+=/i;
/**
 * The bare word "captcha" is a wall only on a page too small to be a site: a challenge page is a
 * few KB. On a real home it is a form's spam guard: Revize's `form_captcha` config, a reCAPTCHA
 * script tag, Tarrant County's `DrawCaptcha()`. Read as walls, these sent 1,600+ governments to
 * blocked_waf (2026-11-28; tasks/odw-wall-vendors). The tag that only loads Google's script says
 * nothing on a small page either: Accela's 6 KB log-in page has it, and was read as a wall for all
 * of Accela's clients (2026-12-24). A challenge also shows its captcha.
 */
const SMALL_CHALLENGE_RE = /captcha/i;
/**
 * Marks of a challenge's own script (AWS WAF's 202, Akamai, Cloudflare), looked for on a small page
 * only. Left out, for ordinary pages carry them too: awsWafCookieDomainList, perfdrive.com and
 * /cdn-cgi/challenge-platform/ (challengePage knows them).
 */
const SMALL_MARK_RE = /\bgokuprops\b|\bbm-verify\b|sec-if-cpt|_cf_chl_opt/i;
/** An empty script element, then what it loads: in two steps, so a hostile page costs no time. */
const EMPTY_SCRIPT_RE = /<script\b[^<>]*>\s*<\/script>/gi;
const RECAPTCHA_SRC_RE =
  /\ssrc\s*=\s*["']?(?:https?:)?\/\/www\.(?:google|recaptcha)\.(?:com|net)\/recaptcha\/api\.js/i;
export const withoutRecaptchaLoader = (html: string): string =>
  html.replace(EMPTY_SCRIPT_RE, (tag) => (RECAPTCHA_SRC_RE.test(tag) ? "" : tag));
const SMALL_PAGE_CHARS = 10_000;

/** A firewall's page for a blocked request, with any status: website-assess.ts knows it too. */
export const FIREWALL_PAGE_RE =
  /page can't be displayed\. contact support for additional information\.(?:<br\s*\/?>)?\s*the incident id is/i;
const challenge = (body: string): string | null => {
  const start = body.slice(0, 5000);
  return (CHALLENGE_RE.exec(start) ?? FIREWALL_PAGE_RE.exec(start))?.[0] ?? null;
};

/** What names a page a challenge by itself: not the bare word "captcha". */
export const challengeMark = (body: string): string | null =>
  challenge(body) ??
  (body.length < SMALL_PAGE_CHARS ? (SMALL_MARK_RE.exec(body)?.[0] ?? null) : null);

export interface FetchedPage {
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
}

/** What makes an answer a wall: its status, or the words of the page that say so. Null: no wall. */
export function wallMarker(p: Pick<FetchedPage, "status" | "body">): string | null {
  if ([401, 403, 429, 451].includes(p.status)) return `status ${p.status}`;
  const mark = challengeMark(p.body);
  if (mark !== null || p.body.length >= SMALL_PAGE_CHARS) return mark;
  return SMALL_CHALLENGE_RE.exec(withoutRecaptchaLoader(p.body))?.[0] ?? null;
}

/**
 * Whether an answer of any kind is a refusal that may close its site to all our readers: narrower than
 * isWall, which is for pages. The word "captcha" in a robots.txt, a JSON answer or a small "not found"
 * page with a form is no refusal.
 */
export function isSiteRefusal(p: {
  status: number;
  contentType: string | null;
  body: string;
}): boolean {
  if ([401, 403, 429, 451].includes(p.status)) return true;
  const isPage = p.contentType ? /html/i.test(p.contentType) : /^\s*</.test(p.body);
  return isPage && p.status !== 404 && p.status !== 410 && isWall(p);
}

/** A bot wall or challenge page (never worked around). */
export function isWall(p: Pick<FetchedPage, "status" | "body">): boolean {
  return wallMarker(p) !== null;
}

/**
 * Bot-challenge interstitials served in place of the document, often with a 200 (tasks/odw-
 * meetings-selfhosted-v10): Cloudflare (a challenge's own script, not the `scripts/jsd` beacon
 * real pages carry), Imperva/Incapsula and Distil, Akamai Bot Manager, AWS WAF, DataDome,
 * PerimeterX, Vercel, DDoS-Guard, Radware, Sucuri, SiteGround, Wordfence, DDoSNull. A challenge
 * is a wall: recorded unknown/blocked_waf, never live, never worked around.
 */
const CHALLENGE_PAGE_RE =
  /<title>\s*(?:just a moment|attention required|checking your browser|pardon our interruption|access to this page has been denied|vercel security checkpoint|ddos-guard|you are being redirected|your access to this site has been limited|verifying your browser)|_cf_chl_opt|cf-chl-|\/cdn-cgi\/challenge-platform\/h\/|_incapsula_resource|sec-if-cpt|\bbm-verify\b|\bgokuprops\b|awswafcookiedomainlist|captcha-delivery\.com|\bpx-captcha\b|perfdrive\.com|sucuri_cloudproxy_js|sgcaptcha|app\.ddosnull\.com|errors\.edgesuite\.net/i;
/**
 * Words that are a wall only on a page too small to be a document: a challenge page is a few KB,
 * while a real agenda page may carry a contact form's reCAPTCHA.
 */
const SMALL_INTERSTITIAL_RE =
  /captcha|verify (?:that )?you are (?:a )?human|are you a robot|enable javascript and cookies to continue/i;

/** The words that make a page a challenge to the meeting link check, which knows more of them. */
export function challengePage(html: string): string | null {
  const body = html.slice(0, 32_000);
  const found =
    CHALLENGE_PAGE_RE.exec(body) ??
    (body.length < SMALL_PAGE_CHARS
      ? SMALL_INTERSTITIAL_RE.exec(withoutRecaptchaLoader(body))
      : null);
  return found?.[0] ?? null;
}

/**
 * What a robots.txt fetch says about the site (RFC 9309 §2.3.1): `wall` when a bot wall answered
 * (a challenge page, or 429), `file` when the file came back, `none` when it is unavailable
 * (any other 4xx, including a plain 401/403 such as S3's AccessDenied for a missing key: the
 * site may be crawled; the home page still has to pass isWall).
 */
export function robotsAnswer(p: FetchedPage): "file" | "wall" | "none" {
  // A file naming /captcha paths is no wall.
  if (p.status === 200 && !/<html|<!doctype/i.test(p.body.slice(0, 500))) return "file";
  if (p.status === 429 || challenge(p.body) !== null) return "wall";
  if (p.status >= 400 && p.status < 500) return "none";
  return isWall(p) ? "wall" : "none";
}
