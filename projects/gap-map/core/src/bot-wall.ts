/**
 * Whether an answer is the site's, or a bot wall's. A wall is recorded, never worked around.
 * @module
 */

const CHALLENGE_RE =
  /<title>\s*(access denied|just a moment|one moment, please|attention required|request rejected|you are being redirected|your access to this site has been limited|verifying your browser)|errors\.edgesuite\.net|_incapsula_resource|cf-chl-|sgcaptcha|app\.ddosnull\.com|sucuri_cloudproxy_js|document\.cookie\s*=\s*["']humans_\d+=/i;
const SMALL_CHALLENGE_RE = /captcha/i;
const SMALL_PAGE_CHARS = 10_000;

export interface FetchedPage {
  status: number;
  finalUrl: string;
  contentType: string;
  body: string;
}

/** What makes an answer a wall: its status, or the words of the page that say so. Null: no wall. */
export function wallMarker(p: Pick<FetchedPage, "status" | "body">): string | null {
  if ([401, 403, 429, 451].includes(p.status)) return `status ${p.status}`;
  const found =
    CHALLENGE_RE.exec(p.body.slice(0, 5000)) ??
    (p.body.length < SMALL_PAGE_CHARS ? SMALL_CHALLENGE_RE.exec(p.body) : null);
  return found?.[0] ?? null;
}

/** A bot wall or challenge page (never worked around). */
export function isWall(p: Pick<FetchedPage, "status" | "body">): boolean {
  return wallMarker(p) !== null;
}

/** What a robots.txt fetch says (RFC 9309 §2.3.1): the file, a wall, or nothing to obey. */
export function robotsAnswer(p: FetchedPage): "file" | "wall" | "none" {
  if (p.status === 200 && !/<html|<!doctype/i.test(p.body.slice(0, 500))) return "file";
  if (p.status === 429 || CHALLENGE_RE.test(p.body.slice(0, 5000))) return "wall";
  if (p.status >= 400 && p.status < 500) return "none";
  return isWall(p) ? "wall" : "none";
}
