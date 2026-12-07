/**
 * Addresses no civic essential may point at, whatever the link says (lane B, layer 2).
 *
 * - `login`: a sign-in or single-sign-on page (Munis employee self-service login, Cloudpermit's
 *   shared `/gov/login`, CivicPlus's `cpauthentication` host, Accela `Login.aspx`). It serves staff
 *   or account holders, not the public, and the category's page is behind it at best: 43 were
 *   confirmed by 2026-11-26 because their vendor address or a login form's chrome named the category.
 * - `email`: the address carries an email address (an ecode360 login link with the person's
 *   address in its path, an Outlook safelink's `data=` naming the recipient, a scan's filename).
 *   Publishing it would publish a person's address.
 * - `secret`: the query carries a one-time value or a credential (a nonce, a token, a signature):
 *   it was valid for one visitor once and may grant access to whoever holds it.
 *
 * Detection never proposes such a URL, verification rejects it (`login_page`, `private_url`), and
 * research does not record it. Pure; no regex is built from site text, and every test is linear in
 * the URL's length (they run on every crawled link).
 * @module
 */

export const REFUSED_URL_KINDS = ["login", "email", "secret"] as const;
export type RefusedUrlKind = (typeof REFUSED_URL_KINDS)[number];

/**
 * "login"/"logon" as a word or glued to the few prefixes vendors use (`viplogin.aspx`,
 * `portalLogin`, `ApplicantLogin.aspx`, `PublicLogin.cls`, `Action=showLogin`), never inside
 * another word ("catalogInfo", "blogindex").
 */
const LOGIN_WORD_RE =
  /(?:^|[^a-z]|vip|portal|applicant|public|user|member|citizen|admin|account|employee|secure|staff|customer|show)log[-_]?(?:in|on)(?![a-z])/;
/**
 * Sign in as a word ("signin", "sign-in"), or "signon" written as one ("SignOn.aspx"; "sign-on" is a
 * sign permit's "Sign-on-Premise"), not "design-in", "signing" or a hearing's "Sign-In Sheet". Not "sign up": a newsletter or alert sign-up is a public notices
 * page (15 confirmed ones were).
 */
const SIGN_WORD_RE = /(?:^|[^a-z])sign(?:[-_]?in|on)(?![a-z])(?![-_ ]?sheets?)/;
/** A path segment that is an authentication endpoint. */
const AUTH_SEGMENTS: ReadonlySet<string> = new Set([
  "auth",
  "authenticate",
  "authentication",
  "authorize",
  "oauth",
  "oauth2",
  "saml",
  "saml2",
  "sso",
  "adfs",
  "wp-admin",
  "wp-login.php",
]);
/** A host that only signs people in: `login.citizenserve.com`, `cpauthentication.civicplus.com`. */
const AUTH_HOST_RE = /^(?:login|logon|signin|auth|sso|idp|identity)\.|authentication\./;
/** OAuth/OIDC round trips: `/connect/authorize/callback?client_id=…`, `/identity/account/…`. */
const AUTH_FLOW_RE = /\/connect\/authorize|\/identity\/account\/|[?&#](?:client_id|redirect_uri)=/;
/**
 * Laserfiche WebLink's public repository enters through `Login.aspx` and signs the visitor in
 * anonymously: a common public home for records, ordinances and minutes.
 */
const PUBLIC_LOGIN_RE = /\/weblink\d*\/login\.aspx/;

/** The local part and domain of an email address around one "@" (bounded: see emailAt). */
const EMAIL_LOCAL_RE = /[a-z0-9._%+-]$/;
const EMAIL_DOMAIN_RE = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}/;
/**
 * Whether an email address sits anywhere in the text. Checks a bounded window at each "@" rather
 * than one unanchored regex, which is quadratic on a long link (this runs on every crawled link).
 */
function hasEmail(text: string): boolean {
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if (
      EMAIL_LOCAL_RE.test(text.slice(Math.max(0, at - 1), at)) &&
      EMAIL_DOMAIN_RE.test(text.slice(at + 1, at + 256))
    )
      return true;
  }
  return false;
}
/**
 * Query or fragment keys whose value is a credential or a one-visitor value (`-` read as `_`). Not
 * a session id: an anonymous session is nobody's secret, and GovQA puts one in the path of every
 * records portal link (`/WEBAPP/_rs/(S(…))/supporthome.aspx`; 73 confirmed on 2026-11-26).
 */
const SECRET_KEY_RE =
  /^(?:[a-z_]*nonce|(?!page_?token$|next_?token$|continuation_?token$)[a-z_]*token|access_?key|api_?key|authkey|password|passwd|pwd|otp|saml(?:request|response)|x_amz_(?:signature|credential)|x_goog_(?:signature|credential))$/;

/**
 * Lowercased and percent-decoded, tolerant of a stray "%" (one bad escape must not hide an
 * address): "%40" in any depth of encoding becomes "@" first, then up to three full decodes.
 */
function decode(s: string): string {
  s = s.replace(/%(?:25)*40/g, "@");
  for (let i = 0; i < 3; i++) {
    let next: string;
    try {
      next = decodeURIComponent(s);
    } catch {
      next = s.replace(/%([0-9a-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
    }
    if (next === s) break;
    s = next;
  }
  return s;
}

/** Why no essential may point at this URL, or null when nothing about the address refuses it. */
export function refusedUrl(url: string): RefusedUrlKind | null {
  let u: URL;
  try {
    u = new URL(url.replace(/&#0*38;|&#x0*26;|&amp;/gi, "&"));
  } catch {
    return null;
  }
  const raw = (u.pathname + u.search + u.hash).toLowerCase();
  const all = decode(raw);
  if (hasEmail(all) || u.username !== "") return "email";
  const keys = [...u.searchParams.keys(), ...new URLSearchParams(u.hash.replace(/^#/, "")).keys()];
  const norm = keys.map((k) => k.toLowerCase().replace(/-/g, "_"));
  if (norm.some((k) => SECRET_KEY_RE.test(k))) return "secret";
  // Signed links: CloudFront (Signature + Key-Pair-Id), Azure SAS (sig + sv). A bare `sig` is a
  // site's own signed exit link (`/leaving-this-site/?u=…&sig=`): not refused.
  if (norm.includes("key_pair_id") || (norm.includes("sig") && norm.includes("sv")))
    return "secret";
  const host = u.hostname.toLowerCase();
  if (AUTH_HOST_RE.test(host)) return "login";
  if (PUBLIC_LOGIN_RE.test(all)) return null;
  if (LOGIN_WORD_RE.test(all) || SIGN_WORD_RE.test(all) || AUTH_FLOW_RE.test(all)) return "login";
  if (u.pathname.split("/").some((s) => AUTH_SEGMENTS.has(s.toLowerCase()))) return "login";
  return null;
}

/** Whether no copy of anything fetched from this address may be kept (an email or a token in it). */
export function isPrivateUrl(url: string | null | undefined): boolean {
  const kind = url ? refusedUrl(url) : null;
  return kind === "email" || kind === "secret";
}

/** Text in a sign-in form's title or first headings. */
const LOGIN_LEAD_RE =
  /\b(?:log ?in|log ?on|sign ?in|sign ?on|single sign[- ]on|employee self[- ]service|forgot (?:your )?password)\b/i;
/** A password field: the page asks for credentials. */
const PASSWORD_INPUT_RE = /<input\b[^>]*\btype\s*=\s*["']?password\b/i;

/**
 * Whether a fetched page is a sign-in form: it asks for a password and its title or first headings
 * say so (a header "Member login" widget on a content page leaves the title alone). `lead` is the
 * page's title plus its first headings, chrome stripped.
 */
export function isLoginPage(html: string, lead: string): boolean {
  return PASSWORD_INPUT_RE.test(html) && LOGIN_LEAD_RE.test(lead);
}
